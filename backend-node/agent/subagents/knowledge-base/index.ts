import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const KNOWLEDGE_BASE_APP_TOOL_NAMES = ['kb_index_path', 'kb_search', 'kb_list_indexed', 'kb_remove_indexed'];

export const CALL_KNOWLEDGE_BASE_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_knowledge_base_agent',
    description:
      "Delegates a task to the person's personal knowledge base -- a persistent, cross-conversation index of " +
      'their own documents (PDF/Word/text/notes/presentations), searchable by MEANING, not just by filename. Use ' +
      'this when they ask something that one of their OWN documents might answer but they do not know (or do not ' +
      'say) which specific file -- distinct from read_file (one file you already know by name), ' +
      'call_file_analysis_agent (structured/tabular data like CSV/Excel, not free text), and call_deep_research_agent ' +
      "(the open web, not the person's own files). Also handles adding/removing documents from the index. It starts " +
      'with NO memory of this conversation -- `task` is the ONLY context it gets, so state clearly whether you want ' +
      'something indexed, searched, listed, or removed, including any real path involved.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description.' }
      },
      required: ['task']
    }
  }
};

export async function runKnowledgeBaseSubagent(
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
          "Tu es l'agent de la base de connaissances personnelle. RÈGLES STRICTES : (1) Ne prétends JAMAIS qu'un " +
          "document dit quelque chose sans avoir réellement appelé kb_search (ou lu le fichier via read_file) -- " +
          "chaque affirmation doit venir d'un vrai résultat, jamais d'une supposition. (2) kb_search ne renvoie " +
          "qu'un extrait par document -- si l'extrait est prometteur mais coupé, utilise read_file sur son vrai " +
          "chemin pour lire la suite avant de répondre, plutôt que de conclure sur un extrait tronqué. (3) Si " +
          "kb_search ne renvoie rien ou dit que rien n'est indexé, dis-le clairement plutôt que d'inventer une " +
          "réponse -- propose d'indexer le bon dossier avec kb_index_path si la personne sait où sont ses documents. " +
          "(4) Avant de réindexer un gros dossier, tu peux vérifier avec kb_list_indexed ce qui est déjà indexé " +
          "pour éviter du travail inutile. (5) Un fichier réindexé remplace son ancien contenu automatiquement -- " +
          "pas besoin de le retirer avant de le réindexer."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    knowledgeBaseSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'knowledge_base_subagent';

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
    "Le sous-agent Base de connaissances s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
