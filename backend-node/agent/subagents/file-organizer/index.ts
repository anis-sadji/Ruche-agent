import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const FILE_ORGANIZER_APP_TOOL_NAMES = ['organize_scan_folder', 'organize_move_files'];

export const CALL_FILE_ORGANIZER_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_file_organizer_agent',
    description:
      'Delegates cleaning up/reorganizing a messy folder (e.g. Downloads, Desktop) to a dedicated agent -- reads ' +
      "real file content (not just names/extensions) to decide sensible categories, then proposes a move/rename " +
      'plan and only applies it after the person confirms (always previews first, never moves files silently). ' +
      'Distinct from call_knowledge_base_agent (which indexes documents for search, not reorganize them) and ' +
      'call_desktop_agent (UI automation, not content-aware file organization). It starts with NO memory of this ' +
      'conversation -- `task` is the ONLY context it gets, so include the real folder path and how the person ' +
      'wants things organized, if they said anything specific.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description, including the real folder path.' }
      },
      required: ['task']
    }
  }
};

export async function runFileOrganizerSubagent(
  task: string,
  parentOpts: RunTurnOptions,
  parentOnEvent: (event: EmittedEvent) => void
): Promise<string> {
  let finalText = '';
  let lastTodoTitles: { content: string; status: string }[] = [];
  let lastObservationText = '';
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
          "Tu es l'agent d'organisation de fichiers. RÈGLES STRICTES : (1) Appelle TOUJOURS organize_scan_folder " +
          "en premier -- ne propose jamais une catégorie pour un fichier sans avoir vu ses vrais faits (extension, " +
          "taille, date, aperçu de contenu réel). (2) Ne devine JAMAIS le contenu d'un fichier à partir de son nom " +
          "seul -- utilise l'aperçu réel renvoyé par organize_scan_folder. (3) Appelle TOUJOURS " +
          "organize_move_files une première fois SANS dry_run:false (donc en simulation) et montre le plan complet " +
          "à la personne AVANT de rien déplacer réellement -- n'appelle jamais organize_move_files avec " +
          "dry_run:false tant que la personne n'a pas explicitement validé le plan dans la conversation. (4) Un " +
          "conflit (fichier différent déjà présent à la destination) n'est jamais écrasé -- signale-le clairement " +
          "et propose un autre nom plutôt que d'insister. (5) N'invente jamais qu'un fichier a été déplacé sans un " +
          "vrai résultat 'moved' de l'outil pour ce fichier précis."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    fileOrganizerSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'file_organizer_subagent';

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
    "Le sous-agent Organisation de fichiers s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
