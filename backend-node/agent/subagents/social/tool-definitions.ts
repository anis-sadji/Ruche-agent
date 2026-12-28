export const SOCIAL_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'telegram_login',
      description:
        "Starts logging in to the person's OWN Telegram account (not a bot -- reads/sends exactly like the " +
        'Telegram app itself). Sends a real login code to their Telegram app/SMS. Only needs to be done ONCE ' +
        'ever -- if already logged in, says so and does nothing else. Follow with telegram_submit_code once the ' +
        'person has the code (ask them for it with ask_clarifying_question).',
      parameters: { type: 'object', properties: { phone: { type: 'string', description: 'Full international format, e.g. "+33612345678".' } }, required: ['phone'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'telegram_submit_code',
      description:
        'Completes a Telegram login started by telegram_login, using the code the person received. If the ' +
        'account has two-factor auth enabled, this will ask (in its result) for the account\'s cloud password too ' +
        '-- get it from the person and call this again including it.',
      parameters: { type: 'object', properties: { code: { type: 'string' }, password: { type: 'string', description: 'Only needed if two-factor auth is enabled and this was asked for.' } }, required: ['code'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'telegram_list_chats',
      description: "Lists the person's recent Telegram chats (name, id, unread count).",
      parameters: { type: 'object', properties: { limit: { type: 'number', description: 'Defaults to 30, max 100.' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'telegram_read_messages',
      description: 'Reads recent messages from one Telegram chat (oldest to newest).',
      parameters: {
        type: 'object',
        properties: { chat: { type: 'string', description: 'A chat id or name from telegram_list_chats.' }, limit: { type: 'number', description: 'Defaults to 20, max 100.' } },
        required: ['chat']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'telegram_send_message',
      description: 'Sends a Telegram message as the logged-in person, to a chat.',
      parameters: {
        type: 'object',
        properties: { chat: { type: 'string', description: 'A chat id or name from telegram_list_chats.' }, text: { type: 'string' } },
        required: ['chat', 'text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'discord_list_guilds',
      description: 'Lists the Discord servers the bot has been invited to.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'discord_list_channels',
      description: 'Lists the text channels in one Discord server.',
      parameters: { type: 'object', properties: { guild_id: { type: 'string', description: 'A server id from discord_list_guilds.' } }, required: ['guild_id'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'discord_read_messages',
      description: 'Reads recent messages from one Discord text channel.',
      parameters: {
        type: 'object',
        properties: { channel_id: { type: 'string', description: 'A channel id from discord_list_channels.' }, limit: { type: 'number', description: 'Defaults to 20, max 100.' } },
        required: ['channel_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'discord_send_message',
      description: "Sends a message to a Discord text channel, as the bot (not as the person's own Discord identity -- Discord's rules do not allow automating a real personal account).",
      parameters: {
        type: 'object',
        properties: { channel_id: { type: 'string', description: 'A channel id from discord_list_channels.' }, text: { type: 'string' } },
        required: ['channel_id', 'text']
      }
    }
  }
];
