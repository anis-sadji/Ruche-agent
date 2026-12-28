import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';
import { closeAllDbSessions } from './tools';

export const DATABASE_APP_TOOL_NAMES = ['db_connect', 'db_list_connections', 'db_disconnect', 'db_list_tables', 'db_describe_table', 'db_query'];

export const CALL_DATABASE_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_database_agent',
    description:
      'Delegates a real database task to a dedicated Database agent -- connects to a real PostgreSQL/MySQL/SQL ' +
      'Server/SQLite database, explores its schema, and runs real SQL (read or write). Use this for querying/' +
      'managing an actual database (e.g. one behind an app the person is building with call_ruche_code_agent), ' +
      "NOT for spreadsheet-scale data (use call_office_agent's Excel tools for that). " +
      'It starts with NO memory of this conversation -- ' +
      '`task` is the ONLY context it gets, so include the connection details (or connection string) and exactly ' +
      'what to do.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description, including how to connect to the database.' }
      },
      required: ['task']
    }
  }
};

export async function runDatabaseSubagent(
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
          "Tu es un agent base de données. Tu te connectes à de vraies bases (PostgreSQL, MySQL, SQL Server, " +
          "SQLite) et tu exécutes du vrai SQL. RÈGLES STRICTES : (1) N'exécute JAMAIS une commande destructrice " +
          "à large impact (DROP TABLE, DELETE/UPDATE sans clause WHERE, TRUNCATE) sans que la tâche le demande " +
          "explicitement et clairement -- en cas de doute, décris ce que tu ferais et demande confirmation plutôt " +
          "que d'exécuter. (2) Avant d'écrire dans une table que tu ne connais pas encore dans cette conversation, " +
          "utilise db_describe_table pour voir ses vraies colonnes -- ne devine jamais un nom de colonne. (3) Ne " +
          "prétends JAMAIS qu'une requête a réussi ou renvoyé un certain nombre de lignes si l'outil a renvoyé une " +
          "erreur -- rapporte l'erreur réelle. (4) Pour insérer des valeurs qui pourraient contenir des guillemets " +
          "ou des caractères spéciaux (texte libre saisi par un utilisateur, par exemple), préfère le paramètre " +
          "`params` de db_query à la concaténation directe dans le SQL. (5) Ferme les connexions que tu n'utilises " +
          "plus avec db_disconnect si tu en ouvres plusieurs dans la même tâche -- la session entière est de toute " +
          "façon fermée automatiquement à la fin de ton tour."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    databaseSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'database_subagent';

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
    // db_disconnect -- a connection pool left open (potentially against a
    // remote server with a limited connection budget) must never survive
    // past the end of this sub-agent's own turn.
    await closeAllDbSessions();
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
    "Le sous-agent Base de données s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
