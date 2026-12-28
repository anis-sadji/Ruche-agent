import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const SEO_APP_TOOL_NAMES = ['seo_audit_page', 'seo_check_technical', 'seo_check_ai_visibility', 'seo_compare_pages'];

export const CALL_SEO_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_seo_agent',
    description:
      "Delegates a website SEO (search engine optimization) task to a dedicated agent -- audits a real page's " +
      'on-page signals (titles, meta tags, headings, structured data, images, links), domain-level technical SEO ' +
      '(robots.txt, sitemap.xml, HTTPS), and AI-answer-engine visibility (GEO/AEO -- being findable/quotable by ' +
      "AI search, distinct from classic Google ranking). Can compare several pages side by side (e.g. the " +
      "person's own site vs a competitor's). It starts with NO memory of this conversation -- `task` is the ONLY " +
      'context it gets, so include the real URL(s) and what exactly to check.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description, including the real URL(s).' }
      },
      required: ['task']
    }
  }
};

export async function runSeoSubagent(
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
          "Tu es un agent d'audit SEO (référencement de sites web). RÈGLES STRICTES : (1) Ne prétends JAMAIS " +
          "qu'une page est bien ou mal référencée sans avoir réellement appelé un outil dessus -- chaque " +
          "affirmation doit venir d'un vrai résultat d'outil, jamais d'une supposition générique. (2) Distingue " +
          "clairement le SEO classique (seo_audit_page, seo_check_technical -- pour être bien classé sur Google) " +
          "du volet IA (seo_check_ai_visibility -- GEO/AEO, pour être trouvé/cité par les IA de recherche comme " +
          "ChatGPT/Perplexity) -- ce sont deux sujets liés mais distincts, ne les mélange pas dans tes " +
          "explications. (3) Si un site bloque l'accès automatisé ou n'est pas atteignable, dis-le clairement " +
          "plutôt que d'inventer un résultat. (4) Pour comparer plusieurs pages, utilise seo_compare_pages plutôt " +
          "que d'appeler seo_audit_page en boucle toi-même. (5) Explique chaque problème trouvé en langage clair " +
          "(pourquoi c'est important, comment le corriger) plutôt que de recopier le jargon technique brut de " +
          "l'outil sans contexte."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    seoSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'seo_subagent';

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
    "Le sous-agent SEO s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
