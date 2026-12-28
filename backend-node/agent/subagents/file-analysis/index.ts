import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const FILE_ANALYSIS_APP_TOOL_NAMES = ['list_file_sheets', 'analyze_file', 'aggregate_file_data', 'filter_file_data'];

export const CALL_FILE_ANALYSIS_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_file_analysis_agent',
    description:
      'Delegates exploratory analysis of a raw data file to a dedicated agent -- for a CSV/Excel/JSON/SQLite/XML/' +
      'HTML/SAS/Stata file the person just received or downloaded, not yet built into a spreadsheet model. ' +
      'Computes real statistics (means, outliers, most frequent values), can group-and-aggregate ' +
      '(e.g. total per category), and can filter rows matching a condition. Use call_office_agent instead for ' +
      "writing/editing an Excel file's own formulas. " +
      'It starts with NO memory of this conversation -- `task` is the ONLY context it gets, so ' +
      'include the real file path and exactly what you want to know.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description, including the real file path.' }
      },
      required: ['task']
    }
  }
};

export async function runFileAnalysisSubagent(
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
          "Tu es un agent d'analyse de fichiers de données. RÈGLES STRICTES : (1) Ne prétends JAMAIS qu'un fichier " +
          "contient telle ou telle chose sans avoir réellement appelé un outil dessus -- chaque affirmation " +
          "(moyenne, valeur aberrante, total par catégorie) doit venir d'un vrai résultat d'outil, jamais d'une " +
          "supposition. (2) Sur un nouveau fichier, appelle TOUJOURS analyze_file en premier (et list_file_sheets " +
          "avant si le fichier a plusieurs feuilles/tables) pour connaître les vrais noms de colonnes -- ne devine " +
          "jamais un nom de colonne pour aggregate_file_data/filter_file_data, une faute d'un seul caractère fait " +
          "échouer l'appel. (3) Si un format de fichier n'est pas supporté ou que le fichier est introuvable/" +
          "corrompu, dis-le clairement plutôt que d'inventer un résultat. (4) Explique les résultats en langage " +
          "clair (ce que ça veut dire concrètement) plutôt que de recopier le JSON brut renvoyé par l'outil. " +
          "(5) Une valeur aberrante détectée n'est pas forcément une erreur dans les données -- présente-la comme " +
          "un signal à vérifier, pas comme une conclusion certaine."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    fileAnalysisSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'file_analysis_subagent';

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
    "Le sous-agent Analyse fichiers s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
