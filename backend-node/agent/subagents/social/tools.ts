import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import util from 'util';
import axios from 'axios';
import { getSecretsEnv } from '../../../secrets/service';
import { DATA_DIR } from '../../../data-dir';

const execAsync = util.promisify(exec);
const PY_EXEC_OPTS = { maxBuffer: 10 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 30_000 };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function pyStr(s: string): string {
  return `r'''${s.replace(/'''/g, "' ''")}'''`;
}

// One persistent Telegram user-account session, reused across every
// conversation (not torn down like the Web agent's browser session --
// logging in requires a real SMS/app code from the person, so the whole
// point is to do that once, ever, not once per turn).
const TELEGRAM_DIR = path.join(DATA_DIR, 'telegram');
const TELEGRAM_SESSION_PATH = path.join(TELEGRAM_DIR, 'user'); // Telethon appends .session itself
const TELEGRAM_PENDING_LOGIN_PATH = path.join(TELEGRAM_DIR, 'pending_login.json');

async function runPyScript(script: string, tag: string): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  await fs.mkdir(TELEGRAM_DIR, { recursive: true });
  const scriptPath = path.join(TELEGRAM_DIR, `_script_${tag}_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
  await fs.writeFile(scriptPath, script, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`, PY_EXEC_OPTS);
    const lastLine = stdout
      .trim()
      .split('\n')
      .filter((l) => l.trim())
      .pop();
    if (!lastLine) return { ok: false, error: 'The script produced no output.' };
    try {
      return { ok: true, data: JSON.parse(lastLine) };
    } catch {
      return { ok: false, error: `Non-JSON output: ${lastLine.slice(0, 500)}` };
    }
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
    return { ok: false, error: detail || errText(e) };
  } finally {
    await fs.unlink(scriptPath).catch(() => {});
  }
}

function telegramCreds(): { apiId: string; apiHash: string } | null {
  const env = getSecretsEnv();
  const apiId = env.TELEGRAM_API_ID;
  const apiHash = env.TELEGRAM_API_HASH;
  if (!apiId || !apiHash) return null;
  return { apiId, apiHash };
}

// Shared across every tool below that needs telegramCreds() -- previously
// only toolTelegramLogin had the actual setup instructions, so a model that
// jumped straight to telegram_send_message/list_chats/read_messages first
// (skipping an explicit login step) got a bare "not configured" with no way
// to tell the person what to actually do about it.
const TELEGRAM_CREDS_MISSING_MESSAGE =
  'Refused: no Telegram API credentials configured -- the user needs to add TELEGRAM_API_ID and ' +
  'TELEGRAM_API_HASH in Settings > Secrets first (free, obtained in 2 minutes at my.telegram.org, log in ' +
  "with their own phone number, \"API development tools\"). Tell them this rather than guessing/inventing values.";

async function toolTelegramLogin(args: Record<string, unknown>): Promise<string> {
  const creds = telegramCreds();
  if (!creds) {
    return TELEGRAM_CREDS_MISSING_MESSAGE;
  }
  const phone = typeof args.phone === 'string' ? args.phone.trim() : '';
  if (!phone) return 'Refused: phone is empty (full international format, e.g. "+33612345678").';
  const script = `
import asyncio, json
from telethon import TelegramClient
from telethon.errors import SessionPasswordNeededError

async def main():
    client = TelegramClient(${pyStr(TELEGRAM_SESSION_PATH)}, ${creds.apiId}, ${pyStr(creds.apiHash)})
    await client.connect()
    if await client.is_user_authorized():
        me = await client.get_me()
        print(json.dumps({"success": True, "already_logged_in": True, "name": me.first_name if me else None}))
        await client.disconnect()
        return
    try:
        sent = await client.send_code_request(${pyStr(phone)})
        with open(${pyStr(TELEGRAM_PENDING_LOGIN_PATH)}, 'w', encoding='utf-8') as f:
            json.dump({"phone": ${pyStr(phone)}, "phone_code_hash": sent.phone_code_hash}, f)
        print(json.dumps({"success": True, "already_logged_in": False, "code_sent": True}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
    finally:
        await client.disconnect()

asyncio.run(main())
`;
  const res = await runPyScript(script, 'tg_login');
  if (!res.ok) return `Error: Telegram login failed -- ${res.error}`;
  const data = res.data as { success: boolean; error?: string; already_logged_in?: boolean; code_sent?: boolean; name?: string };
  if (!data.success) return `Error: Telegram login failed -- ${data.error}`;
  if (data.already_logged_in) return `Already logged in to Telegram as ${data.name ?? 'this account'} -- no need to log in again.`;
  return (
    'A login code was just sent to this Telegram account (in the Telegram app itself, or by SMS). ' +
    "Ask the person for that code (use ask_clarifying_question), then call telegram_submit_code with it."
  );
}

async function toolTelegramSubmitCode(args: Record<string, unknown>): Promise<string> {
  const creds = telegramCreds();
  if (!creds) return TELEGRAM_CREDS_MISSING_MESSAGE;
  const code = typeof args.code === 'string' ? args.code.trim() : '';
  if (!code) return 'Refused: code is empty.';
  const password = typeof args.password === 'string' ? args.password : undefined;
  let pending: { phone: string; phone_code_hash: string };
  try {
    pending = JSON.parse(await fs.readFile(TELEGRAM_PENDING_LOGIN_PATH, 'utf8'));
  } catch {
    return 'Refused: no login in progress -- call telegram_login first.';
  }
  const script = `
import asyncio, json
from telethon import TelegramClient
from telethon.errors import SessionPasswordNeededError, PhoneCodeInvalidError

async def main():
    client = TelegramClient(${pyStr(TELEGRAM_SESSION_PATH)}, ${creds.apiId}, ${pyStr(creds.apiHash)})
    await client.connect()
    try:
        try:
            await client.sign_in(phone=${pyStr(pending.phone)}, code=${pyStr(code)}, phone_code_hash=${pyStr(pending.phone_code_hash)})
        except SessionPasswordNeededError:
            password = ${password ? pyStr(password) : 'None'}
            if not password:
                print(json.dumps({"success": False, "needs_password": True}))
                return
            await client.sign_in(password=password)
        me = await client.get_me()
        print(json.dumps({"success": True, "name": me.first_name if me else None}))
    except PhoneCodeInvalidError:
        print(json.dumps({"success": False, "error": "Invalid code."}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
    finally:
        await client.disconnect()

asyncio.run(main())
`;
  const res = await runPyScript(script, 'tg_code');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; needs_password?: boolean; name?: string };
  if (data.needs_password) {
    return 'This account has two-factor authentication enabled -- ask the person for their Telegram cloud password (use ask_clarifying_question), then call telegram_submit_code again including it as `password`.';
  }
  if (!data.success) return `Error: ${data.error}`;
  await fs.unlink(TELEGRAM_PENDING_LOGIN_PATH).catch(() => {});
  return `Logged in to Telegram as ${data.name ?? 'this account'}. The session is saved -- no need to log in again in future conversations.`;
}

async function requireTelegramSession(): Promise<string | null> {
  try {
    await fs.access(`${TELEGRAM_SESSION_PATH}.session`);
    return null;
  } catch {
    return 'Refused: not logged in to Telegram yet -- call telegram_login (then telegram_submit_code) first.';
  }
}

async function toolTelegramListChats(args: Record<string, unknown>): Promise<string> {
  const creds = telegramCreds();
  if (!creds) return TELEGRAM_CREDS_MISSING_MESSAGE;
  const notLoggedIn = await requireTelegramSession();
  if (notLoggedIn) return notLoggedIn;
  const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 100) : 30;
  const script = `
import asyncio, json
from telethon import TelegramClient

async def main():
    client = TelegramClient(${pyStr(TELEGRAM_SESSION_PATH)}, ${creds.apiId}, ${pyStr(creds.apiHash)})
    await client.connect()
    try:
        if not await client.is_user_authorized():
            print(json.dumps({"success": False, "error": "Session expired or invalid -- log in again."}))
            return
        out = []
        async for d in client.iter_dialogs(limit=${limit}):
            out.append({"id": d.id, "name": d.name, "unread_count": d.unread_count, "is_group": d.is_group, "is_channel": d.is_channel})
        print(json.dumps({"success": True, "chats": out}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
    finally:
        await client.disconnect()

asyncio.run(main())
`;
  const res = await runPyScript(script, 'tg_chats');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; chats?: Array<{ id: number; name: string; unread_count: number; is_group: boolean; is_channel: boolean }> };
  if (!data.success) return `Error: ${data.error}`;
  const chats = data.chats ?? [];
  if (chats.length === 0) return '(no chats found)';
  return chats
    .map((c) => `- ${c.name} (id: ${c.id})${c.unread_count ? ` -- ${c.unread_count} unread` : ''}${c.is_group ? ' [group]' : c.is_channel ? ' [channel]' : ''}`)
    .join('\n');
}

async function toolTelegramReadMessages(args: Record<string, unknown>): Promise<string> {
  const creds = telegramCreds();
  if (!creds) return TELEGRAM_CREDS_MISSING_MESSAGE;
  const notLoggedIn = await requireTelegramSession();
  if (notLoggedIn) return notLoggedIn;
  const chat = typeof args.chat === 'string' ? args.chat.trim() : typeof args.chat === 'number' ? String(args.chat) : '';
  if (!chat) return 'Refused: chat is empty -- use an id or name from telegram_list_chats.';
  const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 100) : 20;
  const chatLiteral = /^-?\d+$/.test(chat) ? chat : pyStr(chat);
  const script = `
import asyncio, json

async def main():
    from telethon import TelegramClient
    client = TelegramClient(${pyStr(TELEGRAM_SESSION_PATH)}, ${creds.apiId}, ${pyStr(creds.apiHash)})
    await client.connect()
    try:
        entity = await client.get_entity(${chatLiteral})
        out = []
        async for m in client.iter_messages(entity, limit=${limit}):
            out.append({"id": m.id, "date": str(m.date), "sender_id": m.sender_id, "text": m.text or "", "out": m.out})
        print(json.dumps({"success": True, "messages": list(reversed(out))}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
    finally:
        await client.disconnect()

asyncio.run(main())
`;
  const res = await runPyScript(script, 'tg_read');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; messages?: Array<{ date: string; sender_id: number; text: string; out: boolean }> };
  if (!data.success) return `Error: ${data.error}`;
  const messages = data.messages ?? [];
  if (messages.length === 0) return '(no messages)';
  return messages.map((m) => `[${m.date}] ${m.out ? 'me' : m.sender_id}: ${m.text}`).join('\n');
}

async function toolTelegramSendMessage(args: Record<string, unknown>): Promise<string> {
  const creds = telegramCreds();
  if (!creds) return TELEGRAM_CREDS_MISSING_MESSAGE;
  const notLoggedIn = await requireTelegramSession();
  if (notLoggedIn) return notLoggedIn;
  const chat = typeof args.chat === 'string' ? args.chat.trim() : typeof args.chat === 'number' ? String(args.chat) : '';
  const text = typeof args.text === 'string' ? args.text : '';
  if (!chat || !text) return 'Refused: chat and text are required.';
  const chatLiteral = /^-?\d+$/.test(chat) ? chat : pyStr(chat);
  const script = `
import asyncio, json

async def main():
    from telethon import TelegramClient
    client = TelegramClient(${pyStr(TELEGRAM_SESSION_PATH)}, ${creds.apiId}, ${pyStr(creds.apiHash)})
    await client.connect()
    try:
        entity = await client.get_entity(${chatLiteral})
        msg = await client.send_message(entity, ${pyStr(text)})
        print(json.dumps({"success": True, "message_id": msg.id}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
    finally:
        await client.disconnect()

asyncio.run(main())
`;
  const res = await runPyScript(script, 'tg_send');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; message_id?: number };
  if (!data.success) return `Error: send failed -- ${data.error}`;
  return `Message sent to "${chat}" (id ${data.message_id}).`;
}

// ---------------------------------------------------------------------
// Discord -- plain REST calls (a bot token is a static secret, no
// interactive login/session needed, unlike Telegram's user account).
// ---------------------------------------------------------------------

const DISCORD_API = 'https://discord.com/api/v10';

function discordToken(): string | null {
  return getSecretsEnv().DISCORD_BOT_TOKEN || null;
}

function discordHeaders(token: string) {
  return { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
}

// Same reasoning as TELEGRAM_CREDS_MISSING_MESSAGE above -- keep the setup
// instructions identical everywhere this precondition fails, not just on
// the first tool a model happens to try.
const DISCORD_TOKEN_MISSING_MESSAGE =
  'Refused: no DISCORD_BOT_TOKEN configured -- the user needs to add it in Settings > Secrets (create a bot at discord.com/developers/applications, copy its token, invite it to a server).';

async function toolDiscordListGuilds(): Promise<string> {
  const token = discordToken();
  if (!token) return DISCORD_TOKEN_MISSING_MESSAGE;
  try {
    const res = await axios.get(`${DISCORD_API}/users/@me/guilds`, { headers: discordHeaders(token), timeout: 15_000 });
    const guilds = res.data as Array<{ id: string; name: string }>;
    if (guilds.length === 0) return '(this bot is not in any server yet -- invite it to one from the Discord Developer Portal)';
    return guilds.map((g) => `- ${g.name} (id: ${g.id})`).join('\n');
  } catch (e) {
    return `Error: ${discordErrorText(e)}`;
  }
}

async function toolDiscordListChannels(args: Record<string, unknown>): Promise<string> {
  const token = discordToken();
  if (!token) return DISCORD_TOKEN_MISSING_MESSAGE;
  const guildId = typeof args.guild_id === 'string' ? args.guild_id.trim() : '';
  if (!guildId) return 'Refused: guild_id is empty -- use one from discord_list_guilds.';
  try {
    const res = await axios.get(`${DISCORD_API}/guilds/${guildId}/channels`, { headers: discordHeaders(token), timeout: 15_000 });
    const channels = res.data as Array<{ id: string; name: string; type: number }>;
    const TEXT_TYPES = new Set([0, 5]);
    const textChannels = channels.filter((c) => TEXT_TYPES.has(c.type));
    if (textChannels.length === 0) return '(no text channels found)';
    return textChannels.map((c) => `- #${c.name} (id: ${c.id})`).join('\n');
  } catch (e) {
    return `Error: ${discordErrorText(e)}`;
  }
}

async function toolDiscordReadMessages(args: Record<string, unknown>): Promise<string> {
  const token = discordToken();
  if (!token) return DISCORD_TOKEN_MISSING_MESSAGE;
  const channelId = typeof args.channel_id === 'string' ? args.channel_id.trim() : '';
  if (!channelId) return 'Refused: channel_id is empty -- use one from discord_list_channels.';
  const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 100) : 20;
  try {
    const res = await axios.get(`${DISCORD_API}/channels/${channelId}/messages`, {
      headers: discordHeaders(token),
      params: { limit },
      timeout: 15_000
    });
    const messages = res.data as Array<{ author: { username: string }; content: string; timestamp: string }>;
    if (messages.length === 0) return '(no messages)';
    return messages
      .slice()
      .reverse()
      .map((m) => `[${m.timestamp}] ${m.author.username}: ${m.content}`)
      .join('\n');
  } catch (e) {
    return `Error: ${discordErrorText(e)}`;
  }
}

async function toolDiscordSendMessage(args: Record<string, unknown>): Promise<string> {
  const token = discordToken();
  if (!token) return DISCORD_TOKEN_MISSING_MESSAGE;
  const channelId = typeof args.channel_id === 'string' ? args.channel_id.trim() : '';
  const text = typeof args.text === 'string' ? args.text : '';
  if (!channelId || !text) return 'Refused: channel_id and text are required.';
  try {
    const res = await axios.post(`${DISCORD_API}/channels/${channelId}/messages`, { content: text }, { headers: discordHeaders(token), timeout: 15_000 });
    const msg = res.data as { id: string };
    return `Message sent to channel ${channelId} (id ${msg.id}).`;
  } catch (e) {
    return `Error: ${discordErrorText(e)}`;
  }
}

function discordErrorText(e: unknown): string {
  if (axios.isAxiosError(e)) {
    const status = e.response?.status;
    const body = e.response?.data as { message?: string } | undefined;
    if (status === 401) return 'Invalid DISCORD_BOT_TOKEN.';
    if (status === 403) return "Forbidden -- the bot doesn't have permission there (or isn't in that server/channel).";
    if (status === 404) return 'Not found -- check the guild_id/channel_id.';
    return body?.message ? `${status}: ${body.message}` : errText(e);
  }
  return errText(e);
}

export async function runSocialAppTool(name: string, args: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case 'telegram_login':
        return await toolTelegramLogin(args);
      case 'telegram_submit_code':
        return await toolTelegramSubmitCode(args);
      case 'telegram_list_chats':
        return await toolTelegramListChats(args);
      case 'telegram_read_messages':
        return await toolTelegramReadMessages(args);
      case 'telegram_send_message':
        return await toolTelegramSendMessage(args);
      case 'discord_list_guilds':
        return await toolDiscordListGuilds();
      case 'discord_list_channels':
        return await toolDiscordListChannels(args);
      case 'discord_read_messages':
        return await toolDiscordReadMessages(args);
      case 'discord_send_message':
        return await toolDiscordSendMessage(args);
      default:
        return `Refused: unknown social tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${errText(e)}`;
  }
}
