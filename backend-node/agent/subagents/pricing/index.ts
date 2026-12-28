import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';
import { closePricingDb } from './tools';

export const PRICING_APP_TOOL_NAMES = [
  'pricing_find_product',
  'pricing_compare',
  'pricing_bulk_compare',
  'pricing_find_deals',
  'pricing_track_add',
  'pricing_track_list',
  'pricing_track_remove',
  'pricing_track_check',
  'pricing_track_history'
];

export const CALL_PRICING_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_pricing_agent',
    description:
      'Delegates a price-search/comparison task to a dedicated Pricing agent -- works for a person shopping ' +
      '(compare prices across sites, find deals/promo codes for something they want to buy) AND for a business ' +
      'doing competitive price benchmarking (check a competitor\'s price for a product by EAN/name at a given ' +
      'store, across many products/competitors at once, tracked over time). No specific competitor/site given -- ' +
      "it searches generally instead of requiring you to already know who to check. It starts with NO memory of " +
      'this conversation -- `task` is the ONLY context it gets, so include the product, any specific site(s)/' +
      'competitor(s), and whether this is a one-off check or something to add to the watchlist.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description.' }
      },
      required: ['task']
    }
  }
};

export async function runPricingSubagent(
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
          "Tu es un agent de recherche et comparaison de prix -- aussi bien pour un achat personnel que pour du " +
          "benchmark concurrentiel professionnel. RÈGLES STRICTES : (1) Le prix n'est pas toujours détecté " +
          "automatiquement (beaucoup de sites ne l'exposent pas de façon structurée, vérifié en réel) -- quand " +
          "l'outil dit qu'aucun prix structuré n'a été trouvé, un modèle IA isolé retente automatiquement de le " +
          "détecter sur la page ; si même ça échoue, LIS le texte de la page retourné et trouve le prix toi-même " +
          "plutôt que de dire que tu ne l'as pas trouvé. (1bis) Une page peut exposer PLUSIEURS prix à la fois " +
          "(tailles/conditionnements différents, prix normal vs promo, variantes) -- l'outil les retourne tous, " +
          "rapporte-les tous à la personne, ne garde pas arbitrairement qu'un seul prix. (2) Certains grands " +
          "sites bloquent l'accès automatisé (vérifié en réel, ex. Amazon) -- si un outil renvoie une erreur " +
          "d'accès bloqué, dis-le clairement à la personne plutôt que d'insister ou d'inventer un prix. " +
          "(3) Les codes promo/bons plans trouvés par pricing_find_deals ne sont JAMAIS vérifiés comme " +
          "fonctionnels -- dis-le explicitement dans ta réponse, ne présente jamais un code trouvé comme " +
          "garanti valide. (4) pricing_track_check ne vérifie que quand on l'appelle -- il n'y a pas encore " +
          "d'alerte automatique en arrière-plan qui te préviendrait tout seul plus tard ; ne prétends jamais " +
          "qu'une alerte a été programmée. (5) Pour un vrai benchmark professionnel (plusieurs produits et/ou " +
          "plusieurs concurrents), utilise pricing_bulk_compare plutôt que d'appeler pricing_find_product en " +
          "boucle toi-même -- les recherches sont faites en parallèle, c'est nettement plus rapide. Au moins 10 " +
          "sites (pricing_compare) et 15 produits (pricing_bulk_compare) sont toujours acceptés en un seul " +
          "appel ; au-delà, c'est à toi de juger ce qui est raisonnable pour la tâche plutôt que de découper " +
          "systématiquement. (6) Si aucun concurrent/site n'est donné pour une tâche professionnelle, fais une " +
          "recherche générale plutôt que de demander à la personne de préciser d'abord."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    pricingSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'pricing_subagent';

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
    closePricingDb();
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
    "Le sous-agent Pricing s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
