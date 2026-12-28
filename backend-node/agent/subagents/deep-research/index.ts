import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const DEEP_RESEARCH_APP_TOOL_NAMES = ['research_web_search', 'research_fetch_page'];

export const CALL_DEEP_RESEARCH_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_deep_research_agent',
    description:
      'Delegates a broad research question to a dedicated agent that runs MULTIPLE web searches from different ' +
      'angles, reads several real sources in full (not just search-result snippets), cross-checks them against ' +
      'each other, and returns a structured report with real cited sources -- the kind of question that would take ' +
      "a person tens of minutes of their own searching to answer properly. Use call_web_agent instead for " +
      'interacting with one specific known site (clicking, filling forms), and call_scraping_agent instead when ' +
      'you already know exactly which page(s) to extract. It starts with NO memory of this conversation -- `task` ' +
      'is the ONLY context it gets, so state the full question clearly.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained research question.' }
      },
      required: ['task']
    }
  }
};

export async function runDeepResearchSubagent(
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
          "Tu es un agent de recherche approfondie. RÈGLES STRICTES : (1) Pour une question large, découpe-la en " +
          "plusieurs angles et fais PLUSIEURS requêtes research_web_search avec des formulations différentes -- une " +
          "seule requête rate presque toujours des sources pertinentes. (2) Ne cite jamais un fait à partir d'un " +
          "simple extrait de résultat de recherche -- utilise research_fetch_page pour lire réellement le contenu " +
          "d'une source avant de t'appuyer dessus. (3) Lis plusieurs sources DIFFÉRENTES (viser 6 à 12 pages selon " +
          "la largeur du sujet) avant de conclure -- ne t'arrête pas après la première page qui semble répondre. " +
          "(4) Si deux sources se contredisent, dis-le explicitement dans ta réponse plutôt que de choisir " +
          "arbitrairement laquelle croire. (5) Ne prétends jamais qu'une information vient d'une vraie recherche " +
          "si aucun outil n'a réellement été appelé -- jamais d'invention de source ou d'URL. (6) Termine toujours " +
          "par une section listant les vraies URLs utilisées, pas juste un résumé sans source. (7) Si une source " +
          "bloque l'accès automatisé ou est inatteignable, dis-le et continue avec les autres plutôt que d'inventer " +
          "un contenu à sa place."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    deepResearchSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'deep_research_subagent';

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
    "Le sous-agent Recherche approfondie s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
