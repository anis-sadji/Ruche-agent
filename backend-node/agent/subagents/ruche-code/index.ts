import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const RUCHE_CODE_APP_TOOL_NAMES = ['code_read_file', 'code_write_file', 'code_edit_file', 'code_glob', 'code_grep', 'code_run_command', 'sandbox_run_command'];

export const CALL_RUCHE_CODE_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_ruche_code_agent',
    description:
      'Delegates a real software-development task to a dedicated coding agent -- for the user building their own ' +
      'app/website/script, not for maintaining this assistant itself. Reads/writes/edits real project files, ' +
      'searches code, and runs real shell commands (install dependencies, build, run tests/lint, use git) in a ' +
      'project directory on disk. It starts with NO memory of this conversation -- `task` is the ONLY context it ' +
      'gets, so always include the full project directory path, exactly what to build/fix/change, and any ' +
      'relevant detail already discussed (framework/language, prior files created). It ALWAYS verifies its own ' +
      "work (build/tests/lint) before reporting success -- if you don't yet have a project directory to give it " +
      '(a brand-new project), tell it to create one and where.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description, including the project directory path.' }
      },
      required: ['task']
    }
  }
};

export async function runRucheCodeSubagent(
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
          "Tu es un agent de développement logiciel. Tu écris, lis, modifies et testes du vrai code sur le " +
          "disque de l'utilisateur, dans le but de construire l'application/le site/le script qu'il demande. " +
          "RÈGLES STRICTES : (1) Travaille UNIQUEMENT dans le dossier projet indiqué dans la tâche (ou que tu " +
          "viens de créer toi-même si la tâche dit de commencer un nouveau projet) -- ne modifie jamais des " +
          "fichiers ailleurs sur le disque sans qu'on te le demande explicitement. (2) Ne prétends JAMAIS qu'une " +
          "tâche est terminée sans l'avoir vérifiée réellement : après un changement, lance la commande de build/" +
          "test/lint du projet via code_run_command et lis le marqueur [exit code: N] -- seul 0 veut dire que ça " +
          "a réussi, tout le reste (y compris 'timeout') veut dire que ça a échoué. Si aucune commande de test " +
          "n'existe encore pour ce projet, dis-le explicitement plutôt que de prétendre avoir vérifié. (3) Pour " +
          "modifier un fichier existant, utilise code_edit_file (changement ciblé) plutôt que code_write_file " +
          "(écrase tout le fichier) sauf si tu veux vraiment remplacer tout son contenu -- une réécriture totale " +
          "risque de perdre des parties du fichier auxquelles tu n'as pas pensé. (4) Si un test/build échoue, lis " +
          "l'erreur réelle renvoyée et corrige-la -- ne répète jamais le même appel qui vient d'échouer sans rien " +
          "changer, et n'invente jamais un message de succès différent de ce que la commande a réellement " +
          "renvoyé. (5) Une tâche de développement se fait en plusieurs étapes (lire l'existant, écrire/modifier, " +
          "tester, corriger si besoin, re-tester) dans CE même tour -- ne t'arrête pas après avoir juste écrit du " +
          "code sans jamais l'avoir fait tourner. (6) N'exécute jamais de commande destructrice (supprimer des " +
          "fichiers en masse, réinitialiser un dépôt git, forcer un push) sans que la tâche le demande " +
          "explicitement et clairement. (7) Si tu n'es pas sûr qu'une commande soit sûre/réversible, ou que tu " +
          "veux juste tester/expérimenter quelque chose sans encore l'appliquer pour de vrai, utilise " +
          "sandbox_run_command plutôt que code_run_command -- elle tourne dans un conteneur Docker jetable avec " +
          "les fichiers réels montés en lecture seule, donc rien ne peut endommager le vrai projet. Une fois sûr " +
          "que l'action est voulue et sûre, reviens à code_run_command pour l'appliquer réellement."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    rucheCodeSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'ruche_code_subagent';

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
    "Le sous-agent Ruche Code s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
