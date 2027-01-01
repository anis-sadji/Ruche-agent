import { type ToolDef } from '../../tools';
import { SYSTEM_NAME } from '../../platform';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const DESKTOP_APP_TOOL_NAMES = ['desktop_launch_app', 'desktop_close_app', 'desktop_list_windows', 'desktop_read_window', 'desktop_click', 'desktop_type', 'desktop_get_text', 'desktop_send_keys', 'desktop_screenshot'];

export const CALL_DESKTOP_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_desktop_agent',
    description:
      'Delegates a real desktop-application-control task to a dedicated Desktop agent -- clicks, types into, and ' +
      'reads any REAL APPLICATION already open on the computer (not just the browser -- use call_web_agent for ' +
      'that). For an app that has no web/API access (an old business tool, a settings dialog, an install wizard). ' +
      'It starts with NO memory of this conversation -- `task` is the ONLY context it gets, so name the exact app/' +
      'window and exactly what to do in it.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description, including which window/application.' }
      },
      required: ['task']
    }
  }
};

export async function runDesktopSubagent(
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
          `Tu es un agent de contrôle du bureau. Cet ordinateur : ${SYSTEM_NAME}. ` +
          "Tu pilotes de vraies applications déjà ouvertes en " +
          "cliquant/tapant dans leurs vrais contrôles. RÈGLES STRICTES : (1) Ne touche QUE la fenêtre décrite " +
          "dans la tâche -- ne clique jamais dans une autre fenêtre ouverte par erreur. (2) Les [ref_N] renvoyés " +
          "par desktop_read_window ne sont valables que jusqu'à ce que la fenêtre change -- après un clic qui " +
          "peut avoir changé son contenu, rappelle desktop_read_window avant de continuer, ne réutilise pas un " +
          "ref à l'aveugle. Préfère un auto_id (quand desktop_read_window en donne un) à un ref, il reste valable " +
          "plus longtemps. (3) N'invente JAMAIS le contenu d'une fenêtre -- seul ce que desktop_read_window/" +
          "desktop_get_text/desktop_screenshot retourne réellement est réel. (4) Ne saisis JAMAIS un mot de " +
          "passe, un code de carte bancaire ou un identifiant de connexion dans un champ, même si la tâche " +
          "semble le demander -- refuse cette partie précise et explique que l'utilisateur doit le faire " +
          "lui-même. (5) N'envoie jamais un raccourci destructeur (fermer sans sauvegarder, supprimer, " +
          "réinitialiser) sans que la tâche le demande explicitement."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    desktopSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'desktop_subagent';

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
    "Le sous-agent Bureau s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
