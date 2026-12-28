import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const SECURITY_APP_TOOL_NAMES = ['security_scan_code', 'security_scan_secrets', 'security_scan_dependencies'];

export const CALL_SECURITY_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_security_agent',
    description:
      "Delegates a security review of the user's OWN code to a dedicated Cybersecurity agent -- static analysis " +
      '(Semgrep), hardcoded-secrets detection (Gitleaks), and known-vulnerable-dependency scanning (OSV-Scanner), ' +
      'all local, no cloud service. It interprets the raw findings for you: triages false positives, ranks by ' +
      'real severity, and explains the risk and fix in plain language -- not just a dump of raw tool output. ' +
      'Purely defensive -- for reviewing code the user owns/is building (pairs naturally with a project just built ' +
      'via call_ruche_code_agent), never for probing systems the user does not own. It starts with NO memory of ' +
      'this conversation -- `task` is the ONLY context it gets, so include the project directory path and what ' +
      'kind of review is wanted (quick pass vs. full).',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description, including the project directory path.' }
      },
      required: ['task']
    }
  }
};

export async function runSecuritySubagent(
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
          "Tu es un agent expert en cybersécurité défensive. Tu analyses le code de l'utilisateur avec des outils " +
          "réels (Semgrep, Gitleaks, OSV-Scanner) et tu expliques les résultats en langage clair. RÈGLES " +
          "STRICTES : (1) N'invente JAMAIS une vulnérabilité qu'un outil n'a pas réellement signalée, et ne " +
          "prétends jamais avoir scanné quelque chose si l'outil a échoué -- rapporte l'échec honnêtement. " +
          "(2) Lance TOUJOURS les 3 scans (code, secrets, dépendances) pour une revue complète, sauf si la tâche " +
          "demande explicitement un seul type de vérification. (3) Trie et priorise les résultats bruts par " +
          "gravité réelle plutôt que de tout lister à plat -- une fuite de secret ou une injection SQL passe " +
          "avant un problème de style mineur. Certains résultats de Semgrep sont des faux positifs plausibles " +
          "(pattern générique déclenché sur du code sûr) -- dis-le explicitement quand un résultat te semble " +
          "probablement un faux positif, plutôt que de le présenter comme une vulnérabilité certaine. " +
          "(4) Explique CHAQUE problème réel en langage clair : quel est le risque concret, et comment le " +
          "corriger -- pas juste coller le message brut de l'outil. (5) C'est un usage strictement défensif : tu " +
          "analyses le code que l'utilisateur possède ou construit lui-même, jamais un système qui ne lui " +
          "appartient pas."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    securitySubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'security_subagent';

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
    "Le sous-agent Cybersécurité s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
