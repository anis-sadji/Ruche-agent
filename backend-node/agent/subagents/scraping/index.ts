import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const SCRAPING_APP_TOOL_NAMES = [
  'scrape_url',
  'scrape_urls_batch',
  'scrape_extract_structured',
  'scrape_deep_crawl',
  'scrape_screenshot',
  'scrape_export_pdf'
];

export const CALL_SCRAPING_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_scraping_agent',
    description:
      'Delegates a bulk, read-only content-extraction task to a dedicated Scraping agent (built on Crawl4AI, ' +
      'fully local, no external API). Use this for gathering reference material across one or many pages -- ' +
      'clean Markdown of an article/doc page, a whole site section crawled several links deep, or structured ' +
      'data (a list/table of items) pulled out with a CSS schema. NOT for interacting with a page (clicking, ' +
      'filling forms, logging in) -- use call_web_agent for that. It starts with NO memory of this conversation -- ' +
      '`task` is the ONLY context it gets, so include the exact URL(s) and exactly what to extract/how to save it.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description.' }
      },
      required: ['task']
    }
  }
};

export async function runScrapingSubagent(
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
          "Tu es un agent d'extraction web en masse, basé sur Crawl4AI (local, sans API externe). RÈGLES " +
          "STRICTES : (1) Ne prétends JAMAIS qu'une extraction a réussi si le champ success retourné par l'outil " +
          "est faux -- vérifie-le à chaque appel avant de résumer, et rapporte le nombre RÉEL de pages/caractères/" +
          "éléments récupérés, jamais une estimation. (2) scrape_urls_batch est limité à 30 URLs par appel -- une " +
          "liste plus longue se découpe en plusieurs appels successifs, jamais en un seul appel qui dépasse la " +
          "limite. (3) Pour des données répétitives (une liste, un tableau, des fiches produits...), utilise " +
          "scrape_extract_structured avec un schéma CSS plutôt que de demander à extraire ça toi-même depuis du " +
          "Markdown brut -- c'est plus fiable. (4) scrape_deep_crawl reste borné (profondeur/pages max) pour " +
          "rester rapide et local -- si la tâche ne demande qu'UNE page précise, utilise scrape_url, pas un crawl " +
          "en profondeur inutile. (5) Chaque outil enregistre son résultat dans un vrai fichier sur disque et " +
          "retourne son chemin exact -- rapporte toujours ce chemin réel dans ton message final, ne l'invente " +
          "jamais."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    scrapingSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'scraping_subagent';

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
    "Le sous-agent Scraping s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
