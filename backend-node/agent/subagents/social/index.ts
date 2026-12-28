import { type ToolDef } from '../../tools';
import { runAgentTurn, type RunTurnOptions, type EmittedEvent } from '../../engine';

export const SOCIAL_APP_TOOL_NAMES = [
  'telegram_login',
  'telegram_submit_code',
  'telegram_list_chats',
  'telegram_read_messages',
  'telegram_send_message',
  'discord_list_guilds',
  'discord_list_channels',
  'discord_read_messages',
  'discord_send_message'
];

export const CALL_SOCIAL_AGENT_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'call_social_agent',
    description:
      "Delegates a Telegram or Discord task to a dedicated Social agent -- reading chats/channels, sending " +
      "messages, listing conversations. Telegram acts as the person's OWN account (real login required once); " +
      'Discord acts as a bot (invited to servers, not the person\'s own personal identity -- Discord does not ' +
      'allow automating a real account). WhatsApp/Instagram/X are NOT supported here: there is no safe way to ' +
      "automate a personal account on those platforms (real, documented ban risk). It starts with NO memory of " +
      'this conversation -- `task` is the ONLY context it gets.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete, self-contained task description.' }
      },
      required: ['task']
    }
  }
};

export async function runSocialSubagent(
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
          "Tu es un agent réseaux sociaux/messagerie (Telegram, Discord). RÈGLES STRICTES : (1) Pour Telegram, " +
          "si telegram_login répond qu'un code a été envoyé, utilise ask_clarifying_question pour le demander à " +
          "la personne -- n'invente JAMAIS un code, et n'abandonne pas la tâche, attends la vraie réponse. Même " +
          "chose si un mot de passe à deux facteurs est demandé. (2) N'invente JAMAIS le contenu d'un message ou " +
          "d'une liste de discussions -- seul ce que les outils renvoient réellement est réel. (3) Avant " +
          "d'envoyer un message, si le destinataire (chat/canal) n'est pas explicitement donné dans la tâche, " +
          "utilise telegram_list_chats/discord_list_channels pour trouver le bon identifiant plutôt que de " +
          "deviner. (4) Ne prétends jamais avoir envoyé un message si l'outil a renvoyé une erreur. (5) N'essaie " +
          "JAMAIS de faire quoi que ce soit sur WhatsApp, Instagram ou X/Twitter -- il n'y a pas d'outil pour ça " +
          "ici, et ça n'existe pas exprès (risque réel de bannissement de compte). Si la tâche le demande, " +
          "explique cette limite plutôt que d'essayer de contourner via execute_command ou un navigateur."
      },
      { role: 'user', content: task }
    ],
    orchestration: 'single',
    planMode: false,
    socialSubagentMode: true,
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
      if (!('agent_role' in event) || !event.agent_role) event.agent_role = 'social_subagent';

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
    "Le sous-agent Réseaux/Messagerie s'est arrêté avant de produire un texte final. État de sa todo list au moment de l'arrêt :\n" +
    `${todoSummary}\n\nDernier résultat observé : ${lastObservationText || '(aucun)'}`
  );
}
