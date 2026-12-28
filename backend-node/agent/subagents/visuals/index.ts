import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const VISUALS_APP_TOOL_NAMES = ['create_chart', 'create_infographic'];

export const CALL_VISUALS_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_visuals_agent',
    description:
      'Delegates a chart or infographic FILE task to a dedicated Visuals agent. ' +
      'This sub-agent has its OWN full toolset to save chart/infographic PNG files. ' +
      'It starts with NO memory of this conversation -- `task` is the ONLY context it gets, ' +
      'so include every relevant detail (data, labels, title, target filename) explicitly, and if the task ' +
      'references a file already produced earlier in this conversation, include its exact path. ' +
      'Batch a multi-step request into one call rather than calling this repeatedly. ' +
      'Do NOT use this just to show a chart inline in the chat -- write a ```chart fenced code block yourself ' +
      'instead; only delegate here when an actual saved PNG file is needed.',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'The complete, self-contained task description.'
        }
      },
      required: ['task']
    }
  }
};

export async function runVisualsSubagent(
  task: string,
  parentOpts: RunTurnOptions,
  parentOnEvent: (event: EmittedEvent) => void
): Promise<string> {
  let finalText = '';
  let lastTodoTitles: { content: string; status: string }[] = [];
  let lastObservationText = '';
  // 2026-08-19: same "a refusal immediately fixed on retry shouldn't
  // still trigger a distrust-inducing final warning" fix as office/
  // index.ts -- see its own doc comment for the real transcript this
  // closes (a redundant, wasted full retry of an already-successful
  // sub-agent task).
  const refusals: { tool: string; text: string }[] = [];
  let lastActionToolName: string | undefined;
  let awaitingHumanInput = false;
  let suppressNextTodoObservation = false;

  const subOpts: RunTurnOptions = {
    ...parentOpts,
    history: [
      {
        role: 'system',
        content:
          'Tu es un assistant expert en création de graphiques et infographies. ' +
          "RÈGLES STRICTES : (1) Chaque appel d'outil doit TOUJOURS inclure un `path` réel et non vide. " +
          '(2) Pour une infographie, `label` doit être court (un titre de quelques mots, ex: "Analyse") -- ' +
          "toute explication plus longue va dans `description`, jamais les deux mélangés dans `label`."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    visualsSubagentMode: true,
    onEvent: (event: EmittedEvent) => {
      if (event.kind === 'ConversationStateUpdateEvent' && event.key === 'execution_status') {
        if (event.value === 'waiting_for_answer' || event.value === 'waiting_for_confirmation') {
          awaitingHumanInput = true;
          parentOnEvent(event);
        } else if (event.value === 'running' && awaitingHumanInput) {
          awaitingHumanInput = false;
          parentOnEvent(event);
        }
        return;
      }
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'visuals_subagent';

      if (event.kind === 'ActionEvent') {
        lastActionToolName = event.tool_name as string | undefined;
      }

      if (event.kind === 'ActionEvent' && event.tool_name === 'update_todo_list') {
        const action = event.action as { todos?: unknown } | undefined;
        const todos = Array.isArray(action?.todos) ? action.todos : [];
        if (todos.length === 0) {
          suppressNextTodoObservation = true;
          return;
        }
        lastTodoTitles = todos
          .filter((t): t is { content: unknown; status: unknown } => Boolean(t) && typeof t === 'object')
          .map((t) => ({ content: String(t.content ?? ''), status: String(t.status ?? '') }));
      }
      if (event.kind === 'ObservationEvent') {
        const observation = event.observation as { content?: unknown } | undefined;
        const obsContent = observation?.content;
        const obsText = Array.isArray(obsContent)
          ? obsContent
              .filter((c): c is { type: string; text: string } => Boolean(c) && typeof c === 'object' && c.type === 'text')
              .map((c) => c.text)
              .join('\n')
          : '';
        if (obsText) lastObservationText = obsText;
        // 2026-08-19, mirrored fix -- see office/index.ts's own doc comment
        // on this exact block for the real transcript (write_excel failed
        // twice with a JSON-parse error, invisible to this refusal-
        // tracking net, parent reported a fabricated success). A parse-
        // error observation doesn't start with "Refused:" or "Error:", so
        // it used to fall into the ELSE branch below and get treated as a
        // success signal that clears pending refusals -- backwards.
        if (obsText.startsWith('Refused:') && lastActionToolName) {
          refusals.push({ tool: lastActionToolName, text: obsText.split('\n')[0] });
        } else if (obsText.startsWith("Cet appel d'outil n'a pas pu être traité") && lastActionToolName) {
          refusals.push({ tool: lastActionToolName, text: `Échec (JSON invalide) sur ${lastActionToolName}` });
        } else if (lastActionToolName && !obsText.startsWith('Error:')) {
          for (let i = refusals.length - 1; i >= 0; i--) {
            if (refusals[i].tool === lastActionToolName) refusals.splice(i, 1);
          }
        }
        if (suppressNextTodoObservation) {
          suppressNextTodoObservation = false;
          return;
        }
      }
      if (event.kind === 'MessageEvent' && event.source === 'agent') {
        const llmMessage = event.llm_message as { content?: unknown } | undefined;
        const content = llmMessage?.content;
        const text = Array.isArray(content)
          ? content
              .filter((c): c is { type: string; text: string } => Boolean(c) && typeof c === 'object' && c.type === 'text')
              .map((c) => c.text)
              .join('\n')
          : '';
        if (text) finalText = text;
        return;
      }
      parentOnEvent(event);
    }
  };

  await runAgentTurn(subOpts);

  if (finalText) {
    if (refusals.length === 0) return finalText;
    const uniqueRefusals = [...new Set(refusals.map((r) => r.text))];
    return (
      `${finalText}\n\n---\n⚠️ Bilan automatique (généré par le système, pas par le modèle) -- ${uniqueRefusals.length} ` +
      `action(s) ont été refusées pendant ce travail et n'ont PAS eu lieu, quoi que le texte ci-dessus affirme :\n` +
      uniqueRefusals.map((r) => `- ${r}`).join('\n')
    );
  }
  const todoSummary =
    lastTodoTitles.length > 0
      ? lastTodoTitles.map((t) => `  [${t.status}] ${t.content}`).join('\n')
      : '(aucune todo list construite)';
  return (
    "Le sous-agent Visuels s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
