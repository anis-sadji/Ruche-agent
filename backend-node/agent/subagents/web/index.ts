import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';
import { closeWebSession } from './tools';

export const WEB_APP_TOOL_NAMES = [
  'web_navigate',
  'web_read_page',
  'web_click',
  'web_fill',
  'web_press_key',
  'web_scroll',
  'web_screenshot',
  'web_get_text',
  'web_execute_js',
  'web_wait',
  'web_navigate_history',
  'web_new_tab',
  'web_switch_tab',
  'web_close_tab',
  'web_download_file',
  'web_upload_file',
  'web_export_pdf',
  'close_browser_session'
];

export const CALL_WEB_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_web_agent',
    description:
      'Delegates a real browser-automation task to a dedicated Web agent -- an invisible (headless) Chromium ' +
      'browser it drives directly: navigate, click, fill forms, scroll, download/upload files, run JavaScript, ' +
      'multi-tab, screenshot, export a page to PDF. Use this for anything that requires actually visiting and ' +
      "interacting with a live website (checking a page's current real content, using a web app's UI, filling a " +
      'form on a site), NOT for one-off "fetch and read this URL" (use read-only tools for that) and NOT for ' +
      'bulk multi-page content extraction into clean text (use call_scraping_agent for that instead). ' +
      'It starts with NO memory of this conversation -- `task` is the ONLY context it gets, so include every ' +
      'relevant detail (the URL, exactly what to do on the page, what to extract/return) explicitly.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description.' }
      },
      required: ['task']
    }
  }
};

export async function runWebSubagent(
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
          'Tu es un agent de navigation web. Tu pilotes un vrai navigateur Chromium invisible (headless) via des ' +
          "outils web_*. RÈGLES STRICTES : (1) N'invente JAMAIS le contenu d'une page -- seul ce que web_read_page/" +
          'web_get_text/web_screenshot retourne réellement est réel ; si un outil échoue, dis-le, ne fabrique pas ' +
          "un résultat plausible. (2) Les [ref_N] renvoyés par web_navigate/web_read_page ne sont valables que " +
          "jusqu'à la prochaine navigation ou le prochain clic qui change la page -- si un clic échoue ou si tu " +
          "n'es plus sûr de l'état de la page, rappelle web_read_page avant de continuer, ne réutilise pas un " +
          'ancien ref à l\'aveugle. (3) Ne saisis JAMAIS un mot de passe, un code de carte bancaire, un numéro de ' +
          "compte ou tout identifiant de connexion dans un champ, même si la tâche semble le demander -- refuse " +
          "cette partie précise et explique dans ton message final que l'utilisateur doit le faire lui-même ; " +
          "continue le reste de la tâche si elle a d'autres parties indépendantes. (4) Ne clique jamais sur un " +
          "bouton d'achat/paiement/envoi final irréversible sans que la tâche le demande explicitement et " +
          "clairement. (5) Une tâche multi-étapes (naviguer, puis remplir, puis cliquer, puis lire le résultat) " +
          "se fait en plusieurs appels d'outils successifs dans CE même tour -- ne termine pas prématurément " +
          "après une seule étape si la tâche en demandait plusieurs."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    webSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'web_subagent';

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

  try {
    await runAgentTurn(subOpts);
  } finally {
    // Safety net, independent of the model remembering to call
    // close_browser_session -- a headless Chromium process must never be
    // left running past the end of this sub-agent's own turn.
    await closeWebSession();
  }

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
    "Le sous-agent Web s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
