import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const OFFICE_APP_TOOL_NAMES = [
  'read_excel',
  'evaluate_excel_formulas',
  'preview_office_file',
  'write_excel',
  'create_word_document',
  'append_word_document',
  'edit_word_document',
  'create_pdf_document',
  'add_excel_chart',
  'add_excel_conditional_formatting',
  'add_excel_macro',
  'add_excel_power_query',
  'delete_excel_sheet',
  'rename_excel_sheet',
  'read_document_text',
  'format_excel',
  'create_powerpoint',
  'append_powerpoint',
  'edit_powerpoint_slide',
  'remove_powerpoint_slide',
  'format_powerpoint',
  'format_word',
  'add_pdf_overlay'
];

export const CALL_OFFICE_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_office_agent',
    description:
      'Delegates a Word/Excel/PowerPoint/PDF document task to a dedicated Office agent. ' +
      'This sub-agent has its OWN full toolset to create/read/format these documents. ' +
      'It starts with NO memory of this conversation -- `task` is the ONLY context it gets, ' +
      'so include every relevant detail (content, target filename, desired style) explicitly, and if the task ' +
      'references a file already produced earlier in this conversation, include its exact path rather than ' +
      'describing it -- this sub-agent cannot see the rest of the conversation to find it itself. ' +
      'Batch a multi-step request (e.g. "create this Word doc, then add a chapter to it") into one call rather ' +
      'than calling this repeatedly.',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'The complete, self-contained task description.'
        }
      },
      required: ['task']
    }
  }
};

export async function runOfficeSubagent(
  task: string,
  parentOpts: RunTurnOptions,
  parentOnEvent: (event: EmittedEvent) => void
): Promise<string> {
  let finalText = '';
  let lastTodoTitles: { content: string; status: string }[] = [];
  let lastObservationText = '';
  // 2026-08-19, real transcript: create_powerpoint was refused once for an
  // empty path, then retried with the real path 20s later and succeeded --
  // a completely normal, healthy "mistake caught and fixed" pattern. The
  // OLD blanket "list every Refused: seen anywhere in this whole turn"
  // logic still surfaced that already-resolved refusal in the final
  // "Bilan automatique" warning, which made the PARENT distrust an
  // otherwise genuinely successful result and redo the ENTIRE PowerPoint
  // task from scratch a second time -- pure waste, and exactly the "trop
  // de tâche effectuée" the user reported. Refusals now track which TOOL
  // they belonged to, and a later SUCCESSFUL call to that SAME tool
  // clears any still-pending refusal for it -- only a refusal that was
  // NEVER followed by a real success for that tool survives to the final
  // warning, which is what "the model claims success but something was
  // actually refused" is supposed to mean in the first place.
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
          'Tu es un assistant bureautique expert. Tu crées et modifies des documents Word, Excel, PowerPoint et PDF. ' +
          "RÈGLES STRICTES : (1) Chaque appel d'outil doit TOUJOURS inclure un `path` réel et non vide -- jamais " +
          "d'appel avec des arguments manquants ou vides, même en cas de doute, choisis un nom de fichier plutôt " +
          "que d'omettre le chemin. (2) La mise en forme professionnelle (titres en bannière, zébrures Excel, " +
          "couleurs de marque) est déjà automatique dans les outils -- ne la recrée pas manuellement sauf demande " +
          "explicite d'un style différent. (3) Si la tâche référence un autre fichier déjà créé, utilise son chemin " +
          "exact fourni dans le contexte plutôt que de deviner ou chercher sur le disque. (4) N'écris JAMAIS un " +
          'emoji (📄, ✅, 🚀, etc.) dans le texte d\'un titre, paragraphe, puce ou cellule -- ce n\'est pas ' +
          "professionnel dans un document Word/Excel/PowerPoint/PDF. Le champ `icon` optionnel de certains outils " +
          "existe pour ça : une vraie icône vectorielle, pas un caractère emoji. (5) Si un outil refuse une " +
          "modification en disant qu'un fichier est verrouillé par un autre programme : NE crée PAS un second " +
          'fichier sous un autre nom (ex. "_v2") pour contourner le problème -- ça laisse plusieurs fichiers ' +
          "incomplets sur le disque, ce qui est pire. N'essaie pas non plus de fermer Excel ou de supprimer le " +
          "fichier via une commande -- ça ne règle rien depuis ce côté. Réessaie le MÊME appel une ou deux fois -- " +
          "ce verrou se libère souvent après quelques secondes. S'il persiste, n'abandonne PAS toute la tâche : " +
          "continue les AUTRES documents demandés (Word/PDF/Excel/PowerPoint sont indépendants), et signale " +
          'uniquement ce fichier précis comme bloqué dans ton message final -- sans jamais prétendre qu\'un ' +
          "document n'a pas pu être créé s'il l'a en fait été (vérifie les résultats des appels précédents avant " +
          "de résumer : un succès plus tôt reste un succès même si un appel plus tard sur le même fichier échoue). " +
          '(6) Réel cas vécu 2026-08-19 : un classeur Excel complexe demandé en une seule fois (dizaines de ' +
          'lignes de données, plusieurs types de formules, mise en forme conditionnelle, 2 graphiques, cases KPI) ' +
          "a pris plus de 2 minutes à générer sans qu'aucune étape ne devienne visible entre-temps -- essayer de " +
          "tout produire dans UN SEUL appel géant est lent ET invisible pour la personne qui attend. Pour un " +
          "classeur Excel avec beaucoup de contenu (plus d'une quinzaine de lignes, plusieurs graphiques, ou " +
          "plusieurs types de mise en forme), découpe TOUJOURS le travail en plusieurs appels write_excel/" +
          'add_excel_chart/add_excel_conditional_formatting/add_excel_power_query séparés, dans cet ordre : ' +
          "d'abord les données brutes (et le titre/les KPI) avec write_excel, PUIS les graphiques avec " +
          'add_excel_chart, PUIS la mise en forme conditionnelle. Chaque appel plus petit termine plus vite ET ' +
          "devient une étape visible pour la personne -- ne jamais viser un seul appel monstre pour gagner du " +
          "temps, ça fait exactement l'inverse."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    officeSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'office_subagent';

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
        // 2026-08-19, real transcript, SEVERE: write_excel failed twice
        // with a JSON-parse error, the sub-agent's turn ended anyway (its
        // own next "call" attempt itself came out corrupted, see
        // providers.ts's __toolArgsParseError doc comment for the model-
        // corruption class this is), and the parent still marked the todo
        // 4/4 complete and told the user Excel was created (with a
        // fabricated bare filename, no real path) -- because this failure
        // shape ("Cet appel d'outil n'a pas pu être traité...", from
        // providers.ts) doesn't start with "Refused:" OR "Error:", it fell
        // through to the ELSE branch below and got treated as a SUCCESS
        // signal that clears any pending refusal for the tool -- exactly
        // backwards. Tracked the same way a real "Refused:" is now, so an
        // unresolved parse-error failure survives into the final "Bilan
        // automatique" warning instead of being invisible to the parent.
        if (obsText.startsWith('Refused:') && lastActionToolName) {
          refusals.push({ tool: lastActionToolName, text: obsText.split('\n')[0] });
        } else if (obsText.startsWith("Cet appel d'outil n'a pas pu être traité") && lastActionToolName) {
          refusals.push({ tool: lastActionToolName, text: `Échec (JSON invalide) sur ${lastActionToolName}` });
        } else if (lastActionToolName && !obsText.startsWith('Error:')) {
          // A later real success for the SAME tool resolves any refusal
          // still pending for it -- see this block's own doc comment above
          // (refusals declaration) for the exact real transcript this
          // closes.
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
    "Le sous-agent Office s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
