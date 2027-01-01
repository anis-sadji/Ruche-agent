import axios from 'axios';
import { StringDecoder } from 'string_decoder';
import fs from 'fs';
import path from 'path';
import type { ToolDef } from './tools';
import { generateLocalChat } from './local-llm';
import { db } from '../db';
import { DATA_DIR } from '../data-dir';

// Explicit follow-up to the 2026-08-08 stop_reason diagnostic: a
// console.warn only ever reaches whoever happens to be watching the
// terminal live, at the exact moment it happens -- useless after the fact,
// which is the only time this actually gets investigated (a real failure
// reported after the fact, not caught live). Appending to a small file
// under DATA_DIR instead means the empty-response turns from ANY past run
// stay inspectable afterward, without depending on someone having copied
// terminal output at the right moment. Best-effort only -- a logging
// failure must never affect the real request/response flow.
const DEBUG_LOG_PATH = path.join(DATA_DIR, 'anthropic-stream-debug.log');
const DEBUG_LOG_MAX_BYTES = 5 * 1024 * 1024;
function argsShape(raw: string): string {
  const mask = (part: string) => part.replace(/[^\s{}[\]",:\\]/g, 'x');
  return raw.length <= 200 ? mask(raw) : `${mask(raw.slice(0, 100))}...${mask(raw.slice(-100))}`;
}

function debugLog(line: string): void {
  try {
    if (fs.existsSync(DEBUG_LOG_PATH) && fs.statSync(DEBUG_LOG_PATH).size > DEBUG_LOG_MAX_BYTES) {
      fs.writeFileSync(DEBUG_LOG_PATH, '');
    }
    fs.appendFileSync(DEBUG_LOG_PATH, `[${new Date().toISOString()}] ${line}\n`);
  } catch {
    // Best-effort diagnostics only -- never let a logging failure break the real call.
  }
}

// Canonical, provider-agnostic message shape the agent loop (engine.ts)
// works with -- each provider adapter below translates to/from its own wire
// format at the edges, so the loop itself never has to know which provider
// it's talking to. Tool-call ids are always assigned by the loop (not by a
// provider's response), so a wire round-trip only ever has to be internally
// consistent with itself, not match what a provider originally returned.
export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  // Data URLs (data:image/png;base64,...) attached to a user message. Kept
  // as a sibling field rather than folding into `content` so every existing
  // string-only call site (system prompts, tool results, assistant text)
  // stays untouched -- only the few provider adapters that actually build
  // the outgoing wire message need to know this exists.
  images?: string[];
  tool_calls?: {
    id: string;
    function: { name: string; arguments: Record<string, unknown> };
    // Opaque per-call data some providers attach and then REQUIRE echoed back
    // verbatim on the next request -- e.g. Gemini 3.x's `thought_signature`
    // (under `extra_content.google`), missing which is a hard 400 on the
    // very next turn of a multi-turn tool-calling conversation (verified
    // live). Passed through completely opaquely -- this file never reads
    // its shape, only stores whatever a provider sent and replays it as-is.
    extraContent?: unknown;
  }[];
  tool_call_id?: string;
};

// Splits a "data:image/png;base64,AAAA..." string into its MIME type and
// raw base64 payload -- Anthropic and Ollama both want the payload alone,
// no data: prefix, unlike OpenAI's image_url shape which takes the whole
// data URL as-is.
function parseDataUrl(dataUrl: string): { mediaType: string; data: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) return null;
  return { mediaType: match[1], data: match[2] };
}

export type RawToolCall = {
  function: { name: string; arguments: Record<string, unknown> };
  extraContent?: unknown;
};
export type StreamResult = { content: string; toolCalls: RawToolCall[] };

// 'ollama'/'local' = local (separate server vs. in-process). 'anthropic' =
// Claude's own wire format. Everything else listed here speaks the exact
// same OpenAI-compatible /chat/completions request/response shape -- that's
// become a near-universal standard most cloud model providers implement,
// not just OpenAI itself -- so they all share one adapter (streamOpenAiChat)
// and differ only in base URL (see manager.ts's PROVIDER_BASE_URLS).
export type Provider =
  | 'ollama'
  | 'local'
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'groq'
  | 'deepseek'
  | 'mistral'
  | 'openrouter'
  | 'together'
  | 'xai'
  | 'fireworks'
  | 'perplexity'
  | 'cerebras'
  | 'moonshot'
  | 'minimax'
  | 'glm'
  | 'nvidia'
  | 'qwen';

// Default base URL per cloud provider, used when a profile doesn't specify
// its own (e.g. a self-hosted proxy). Every one of these except 'anthropic'
// speaks the OpenAI-compatible wire format at its own standard endpoint --
// a curated list of well-known providers that actually offer one (openai,
// mistral, gemini, deepseek, moonshot, minimax, glm, nvidia, qwen, groq,
// openrouter, together, xai, fireworks, perplexity, cerebras). 'ollama' and
// 'local' have their own defaults elsewhere (manager.ts / node-llama-cpp)
// since they're not cloud services.
export const PROVIDER_BASE_URLS: Partial<Record<Provider, string>> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  groq: 'https://api.groq.com/openai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  mistral: 'https://api.mistral.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  together: 'https://api.together.xyz/v1',
  xai: 'https://api.x.ai/v1',
  fireworks: 'https://api.fireworks.ai/inference/v1',
  perplexity: 'https://api.perplexity.ai',
  cerebras: 'https://api.cerebras.ai/v1',
  moonshot: 'https://api.moonshot.ai/v1',
  minimax: 'https://api.minimaxi.chat/v1',
  glm: 'https://open.bigmodel.cn/api/paas/v4',
  nvidia: 'https://integrate.api.nvidia.com/v1',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
};

export type StreamChatArgs = {
  provider: Provider;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  messages: ChatMessage[];
  tools: ToolDef[] | null;
  onDelta: (content: string) => void;
  // Forceful stop: aborts the in-flight HTTP request immediately (not just
  // a flag checked between loop turns), so clicking Stop mid-generation
  // actually kills the request instead of waiting for the current model
  // call to finish on its own.
  abortSignal?: AbortSignal;
  // Only used by the 'local' provider (see local-llm.ts) to key its
  // per-conversation context-window reuse cache, so consecutive messages in
  // the same conversation skip re-evaluating the shared history prefix.
  conversationId?: string;
};

const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 1000;
// Explicit follow-up bug report, reproduced live: honoring a provider's
// suggested delay UNCONDITIONALLY (the first version of this fix) traded
// one real problem for another -- a severely exhausted free-tier quota
// (verified live: Gemini reporting "retry in 53s"/"70s" on nearly every
// call after a day of testing) meant almost every single message now spent
// up to a minute-plus silently waiting through 1-2 retries that were
// essentially guaranteed to fail anyway, since the quota window genuinely
// hadn't reset yet -- "the API doesn't respond" all over again, just with
// worse latency than the ORIGINAL bug this was meant to fix. A short
// suggested delay (a brief per-request rate limit) is still worth waiting
// out -- that's the case this was built for. A long one (a per-MINUTE quota
// that's actually exhausted) is not: retrying after it can't realistically
// succeed sooner than the real window resets, so failing immediately with
// a clear, actionable error (the person can see it, wait, or switch
// profiles) beats a long silent wait for a near-certain second failure.
const MAX_HONORED_RETRY_DELAY_MS = 20_000;

// Explicit bug report, reproduced live from real (persisted, not
// theoretical) data: a conversation whose last recorded event was a
// successful write_file result, then nothing ever again -- no error, no
// final message, execution_status stuck on "running" since the previous
// day. None of the three axios.post calls below had a `timeout` set, so if
// a provider's server never sends a response at all (accepts the
// connection, then genuinely goes silent -- a real possibility, not
// exotic: a proxy hiccup, an upstream issue on the provider's side), the
// request hangs forever and nothing downstream (the retry logic, the
// error-reporting path, the UI) ever gets a chance to react, since none of
// them fire until something actually rejects. This only bounds the wait
// for a response to START (axios/Node's http adapter ties `timeout` to the
// underlying socket, and once streamed data begins arriving the promise
// already resolved -- an already-flowing slow stream, e.g. a local model
// generating one token every few seconds, is unaffected). 'ollama' gets a
// longer allowance than real cloud APIs since it may still be loading a
// model into memory on first use, the same real cost this app's own
// node-llama-cpp path has (see local-llm.ts) -- a cloud API has no
// equivalent excuse to go quiet this long.
const CLOUD_RESPONSE_TIMEOUT_MS = 60_000;
const OLLAMA_RESPONSE_TIMEOUT_MS = 120_000;

// Explicit bug found live 2026-08-09: a streaming API can return a normal
// 200 + SSE stream, but still fail *mid-stream* by sending an inline error
// payload (Anthropic: an `event: error` frame with overloaded_error/
// rate_limit_error/api_error/timeout_error; OpenAI-compatible proxies like
// OpenRouter: a `data:` chunk shaped `{"error": {...}}` instead of the usual
// `{"choices": [...]}, sometimes mid-generation on a model/provider hiccup
// that has nothing to do with this app) instead of the usual
// start/delta/stop sequence, then closing the connection. Both stream
// parsers below used to have NO handling for this at all -- it fell through
// every branch, silently ignored, and the stream then just ended with
// whatever had accumulated so far (often nothing: an error this early means
// no content ever arrived). That reached engine.ts as a normal-looking
// *successful* return with empty content and empty toolCalls --
// indistinguishable from the model genuinely choosing to say nothing, which
// engine.ts's MAX_EMPTY_RESPONSE_RETRIES treats as just that: retry the
// request a couple of times, then give up and silently end the whole turn
// (echoing the last tool's raw result as a fake "final answer"). A real,
// transient, provider-side hiccup was being swallowed into a dead end
// instead of reaching streamChat's own retry-with-backoff wrapper below,
// which exists for exactly this kind of failure but never got the chance to
// see it. Reproduced against the real observed symptom: a multi-step Power
// BI turn going silent partway through, no error shown anywhere -- verified
// live to be running on an OpenRouter-hosted model (not Anthropic), so this
// needed fixing in streamOpenAiChat, not just streamAnthropicChat.
class ProviderStreamError extends Error {
  constructor(
    public readonly errorType: string,
    message: string
  ) {
    super(message);
    this.name = 'ProviderStreamError';
  }
}

// Retryable = a transient failure the SAME request would plausibly succeed
// on a moment later: no response at all (network blip/DNS hiccup), a 429
// (rate limit), or a 5xx (provider-side hiccup). A 4xx like 401 (bad key)
// or 400 (bad request) will fail identically every time -- retrying just
// delays telling the user what's actually wrong.
function isRetryableHttpError(e: unknown): boolean {
  if (e instanceof ProviderStreamError) {
    // Anthropic's own named types, plus generic ones seen from OpenAI-
    // compatible proxies (OpenRouter et al) -- unknown/unlabeled inline
    // errors are treated as retryable too, same reasoning as `status ===
    // undefined` below: an inline error with no specific type is far more
    // often a transient upstream hiccup than a permanent bad request (a
    // genuinely bad request normally fails BEFORE streaming starts, as a
    // real HTTP 4xx, not as an inline chunk after a 200).
    const permanent = ['invalid_request_error', 'authentication_error', 'permission_error', 'not_found_error'];
    return !permanent.includes(e.errorType);
  }
  // Real bug found live 2026-08-19, DB-forensics on a real transcript: a
  // large tool-call generation (a 2+ page Word document, no lead-in text --
  // see onDelta's own doc comment, it's only ever called for TEXT content
  // deltas, never tool-call argument deltas) died mid-stream with a raw
  // `Error: aborted` -- NOT a client-side timeout (this file's own
  // CLOUD_RESPONSE_TIMEOUT_MS doc comment: axios's `timeout` only bounds
  // the wait for a response to START, an already-flowing stream is
  // unaffected -- confirmed true here since tool-call chunks WERE already
  // arriving), a genuine mid-stream connection drop (OpenRouter/its
  // backend closing the connection early on a long generation, or a
  // network blip) instead. This class of error is thrown directly on the
  // response stream (`response.data.on('error', reject)` in every
  // stream*Chat function below) -- it's a raw Node error, never wrapped as
  // an AxiosError, so `axios.isAxiosError(e)` below was always false for
  // it and the whole retry path never even got a chance to run: an
  // otherwise perfectly transient, retry-worthy hiccup killed the entire
  // turn outright with an opaque generic failure and zero real
  // explanation. Recognized here by the exact error shapes Node's own http
  // client uses for a connection that closed/reset mid-response --
  // deliberately narrow (a real socket-level code, or the literal
  // "aborted" message Node's ClientRequest uses for this specific case) so
  // this doesn't accidentally swallow a genuinely different bug behind an
  // endless retry loop.
  if (e instanceof Error && !axios.isAxiosError(e)) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ECONNRESET' || code === 'ECONNABORTED' || code === 'EPIPE' || code === 'ERR_STREAM_PREMATURE_CLOSE') return true;
    if (e.message === 'aborted') return true;
    return false;
  }
  if (!axios.isAxiosError(e)) return false;
  if (e.code === 'ERR_CANCELED') return false; // a deliberate Stop, never retry
  const status = e.response?.status;
  return status === undefined || status === 429 || status >= 500;
}

// All 3 adapters request `responseType: 'stream'`, so on a non-2xx response
// axios never buffers/parses the body for us -- `e.response.data` is still
// an unread Node stream, and the raw error we'd otherwise surface is just
// axios's generic "Request failed with status code 429", with no indication
// of WHY (per-minute rate limit vs. daily quota exhausted vs. bad key).
// Reading and parsing that body here lets the real provider-reported reason
// (Gemini/OpenAI-style `{error:{message}}`) reach the user instead.
async function readStreamToString(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf-8');
}

// Explicit request: this error reaches the person as plain text (it's
// thrown straight into AgentErrorEvent.error, rendered as-is -- there's no
// i18n-key/translate-on-the-frontend path for backend-thrown errors the way
// there is for the app's own UI strings), so the only way to actually
// translate it is picking the right language here, in the backend, using
// the same Settings > language value the rest of the app already stores.
// Only the app's own fixed wording is translated -- providerMessage (the
// third-party API's own reported reason) is left as whatever language it
// came back in, which is generally English regardless of app language
// anyway and isn't ours to translate.
const RATE_LIMIT_PREFIX: Record<string, string> = {
  ar: 'تم الوصول إلى حد الطلبات (429)',
  ca: 'S\'ha assolit el límit de sol·licituds (429)',
  de: 'Anfragelimit erreicht (429)',
  en: 'Rate limit reached (429)',
  es: 'Límite de solicitudes alcanzado (429)',
  fr: 'Limite de requêtes atteinte (429)',
  it: 'Limite di richieste raggiunto (429)',
  ja: 'リクエスト制限に達しました (429)',
  'ko-KR': '요청 한도에 도달했습니다 (429)',
  no: 'Forespørselsgrense nådd (429)',
  pt: 'Limite de solicitações atingido (429)',
  tr: 'İstek sınırına ulaşıldı (429)',
  uk: 'Досягнуто ліміту запитів (429)',
  'zh-CN': '已达到请求限制 (429)',
  'zh-TW': '已達到請求限制 (429)'
};
const RATE_LIMIT_FALLBACK: Record<string, string> = {
  ar: 'تم تجاوز الحصة أو معدل الطلبات لدى المزوّد. أعد المحاولة لاحقًا أو غيّر ملف تعريف الذكاء الاصطناعي.',
  ca: 'S\'ha superat la quota o el ràtio al proveïdor. Torneu-ho a provar més tard o canvieu de perfil d\'IA.',
  de: 'Kontingent oder Rate beim Anbieter überschritten. Später erneut versuchen oder LLM-Profil wechseln.',
  en: 'Quota or rate exceeded with the provider. Try again later or switch LLM profile.',
  es: 'Se superó la cuota o el límite en el proveedor. Inténtalo más tarde o cambia de perfil de IA.',
  fr: 'Quota ou débit dépassé chez le fournisseur. Réessayez plus tard ou changez de profil LLM.',
  it: 'Quota o frequenza superata presso il fornitore. Riprova più tardi o cambia profilo LLM.',
  ja: 'プロバイダー側でクォータまたはレートを超過しました。しばらくしてから再試行するか、LLMプロファイルを切り替えてください。',
  'ko-KR': '제공업체의 할당량 또는 속도를 초과했습니다. 나중에 다시 시도하거나 LLM 프로필을 변경하세요.',
  no: 'Kvote eller rate overskredet hos leverandøren. Prøv igjen senere eller bytt LLM-profil.',
  pt: 'Cota ou taxa excedida no provedor. Tente novamente mais tarde ou troque de perfil de LLM.',
  tr: 'Sağlayıcıda kota veya hız aşıldı. Daha sonra tekrar deneyin veya LLM profilini değiştirin.',
  uk: 'Перевищено квоту або швидкість у провайдера. Повторіть спробу пізніше або змініть профіль LLM.',
  'zh-CN': '提供商的配额或速率已超出。请稍后重试，或切换 LLM 配置。',
  'zh-TW': '提供商的配額或速率已超出。請稍後重試，或切換 LLM 設定。'
};

// Exported -- engine.ts's own generic-error fallback message (unrelated to
// rate limiting, but the same "translate the app's own wording, in whatever
// language Settings > language is set to" need) reuses this rather than
// re-querying the same settings row a second way.
export function currentAppLanguage(): string {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'language'").get() as { value: string } | undefined;
  return row?.value && RATE_LIMIT_PREFIX[row.value] ? row.value : 'en';
}

async function describeProviderError(e: unknown): Promise<Error> {
  if (e instanceof ProviderStreamError) {
    if (e.errorType === 'rate_limit_error' || e.errorType === 'overloaded_error') {
      const lang = currentAppLanguage();
      return new Error(`${RATE_LIMIT_PREFIX[lang]} : ${e.message || RATE_LIMIT_FALLBACK[lang]}`);
    }
    return e;
  }
  // Same raw mid-stream connection-drop class isRetryableHttpError now
  // retries -- if every retry ALSO hit it, the bare "aborted" message
  // (Node's own wording for this) reached the model/user with zero
  // context. Rewritten into something that actually explains what
  // happened instead of one cryptic word.
  if (e instanceof Error && !axios.isAxiosError(e)) {
    const code = (e as NodeJS.ErrnoException).code;
    const isConnectionDrop =
      code === 'ECONNRESET' || code === 'ECONNABORTED' || code === 'EPIPE' || code === 'ERR_STREAM_PREMATURE_CLOSE' || e.message === 'aborted';
    if (isConnectionDrop) {
      return new Error(
        "La connexion avec le fournisseur du modèle a été coupée en cours de génération (probablement une " +
          'réponse trop longue ou un problème réseau côté fournisseur), après plusieurs tentatives.'
      );
    }
  }
  if (!axios.isAxiosError(e)) return e instanceof Error ? e : new Error(String(e));
  const status = e.response?.status;
  let providerMessage: string | undefined;
  const rawBody = e.response?.data;
  if (rawBody && typeof (rawBody as { pipe?: unknown }).pipe === 'function') {
    try {
      const text = await readStreamToString(rawBody as NodeJS.ReadableStream);
      const parsed = text ? JSON.parse(text) : undefined;
      // Most providers send a single {error:{message}} object; Gemini wraps
      // it in a one-element array ([{error:{...}}]) instead -- handle both.
      const errorObj = Array.isArray(parsed) ? parsed[0] : parsed;
      providerMessage = errorObj?.error?.message ?? errorObj?.message ?? (text || undefined);
    } catch {
      // body wasn't JSON (or was empty/unreadable) -- fall through, keep axios's own message
    }
  }
  if (status === 429) {
    const lang = currentAppLanguage();
    const prefix = RATE_LIMIT_PREFIX[lang];
    return new Error(providerMessage ? `${prefix} : ${providerMessage}` : `${prefix} : ${RATE_LIMIT_FALLBACK[lang]}`);
  }
  if (providerMessage) return new Error(`${e.message}. ${providerMessage}`);
  return e;
}

// Explicit bug report, reproduced live: a 429 came back with a precise
// "Please retry in 53.759950429s" server-side cooldown, but the retry loop
// below waited its own fixed, short backoff (1s, then 2s) regardless --
// both retries hit the same still-active rate limit and the whole turn
// errored out, when actually waiting the time the provider itself asked
// for would have recovered automatically. A standard Retry-After header
// (seconds, or occasionally an HTTP date) is checked first since it's the
// more reliable signal when a provider sends one; the body-text pattern is
// Gemini's specific fallback (its 429 body is the only place the number
// appears). Capped by the caller, not here -- this only ever reports what
// the provider actually said, however long that is.
async function extractRetryDelayMs(e: unknown): Promise<number | null> {
  if (!axios.isAxiosError(e)) return null;
  const headerValue = e.response?.headers?.['retry-after'];
  if (headerValue) {
    const asSeconds = Number(headerValue);
    if (!Number.isNaN(asSeconds)) return asSeconds * 1000;
    const asDate = Date.parse(headerValue);
    if (!Number.isNaN(asDate)) return Math.max(0, asDate - Date.now());
  }
  const rawBody = e.response?.data;
  if (rawBody && typeof (rawBody as { pipe?: unknown }).pipe === 'function') {
    try {
      const text = await readStreamToString(rawBody as NodeJS.ReadableStream);
      const match = text.match(/retry in ([\d.]+)\s*s/i);
      if (match) return Math.ceil(parseFloat(match[1]) * 1000);
    } catch {
      // Unreadable/non-JSON body -- no hint available, caller falls back to
      // its own default backoff.
    }
  }
  return null;
}

// Hardened entry point: retries a transient failure with backoff, but only
// when NOTHING has streamed back to the UI yet for that attempt -- retrying
// after tokens already rendered would either duplicate them or silently
// restart mid-sentence, which reads as far more broken than just failing
// once and letting the loop's own error handling take over.
export async function streamChat(args: StreamChatArgs): Promise<StreamResult> {
  const runOnce = (a: StreamChatArgs) => {
    if (a.provider === 'anthropic') return streamAnthropicChat(a);
    if (a.provider === 'local') return streamLocalChat(a);
    if (a.provider === 'ollama') return streamOllamaChat(a);
    return streamOpenAiChat(a); // every other provider is OpenAI-compatible
  };

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let streamedAnything = false;
    try {
      return await runOnce({
        ...args,
        onDelta: (delta) => {
          streamedAnything = true;
          args.onDelta(delta);
        }
      });
    } catch (e) {
      lastError = e;
      const retryable = !streamedAnything && !args.abortSignal?.aborted && isRetryableHttpError(e) && attempt < MAX_RETRIES;
      if (!retryable) throw await describeProviderError(e);
      const suggestedDelay = await extractRetryDelayMs(e);
      if (suggestedDelay !== null && suggestedDelay > MAX_HONORED_RETRY_DELAY_MS) {
        // See MAX_HONORED_RETRY_DELAY_MS's doc comment -- a long suggested
        // delay means the real quota window hasn't reset, so retrying can't
        // realistically help; fail now with the real reason instead of
        // waiting through it.
        throw await describeProviderError(e);
      }
      const delay = suggestedDelay ?? RETRY_BASE_DELAY_MS * 2 ** attempt;
      // Real regression, reported live: this wait (up to 65s now that a
      // provider-suggested delay is honored, versus a couple of seconds
      // before) didn't listen for abortSignal at all, so clicking Stop
      // during it did nothing until the full delay ran out -- indistinguishable
      // from Stop being broken. Racing it against the abort event (same
      // pattern local-llm.ts already uses for its own abort handling) makes
      // Stop take effect immediately, whatever point the wait is at.
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delay);
        if (!args.abortSignal) return;
        if (args.abortSignal.aborted) {
          clearTimeout(timer);
          reject(new Error('Aborted by user'));
          return;
        }
        args.abortSignal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new Error('Aborted by user'));
          },
          { once: true }
        );
      });
    }
  }
  throw await describeProviderError(lastError);
}

// --- Ollama: local models via /api/chat, NDJSON stream ---------------------

async function streamOllamaChat({ baseUrl, model, apiKey, messages, tools, onDelta, abortSignal }: StreamChatArgs): Promise<StreamResult> {
  // No hardcoded fallback here -- manager.ts is the single place that
  // resolves baseUrl (profile override, then .env's DEFAULT_OLLAMA_BASE_URL),
  // so this adapter trusts whatever it was given.
  // Ollama's own /api/chat message shape already matches ours ({role,
  // content, tool_calls, tool_call_id}) except images: it wants a plain
  // `images: string[]` of raw base64 payloads, no data: prefix -- so only
  // messages carrying an attachment need remapping, everything else passes
  // through untouched.
  const wireMessages = messages.map((m) =>
    m.images?.length
      ? { ...m, images: m.images.map((url) => parseDataUrl(url)?.data ?? url) }
      : m
  );

  const response = await axios.post(
    `${baseUrl.replace(/\/$/, '')}/api/chat`,
    { model, messages: wireMessages, tools: tools ?? undefined, stream: true },
    {
      responseType: 'stream',
      timeout: OLLAMA_RESPONSE_TIMEOUT_MS,
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      signal: abortSignal
    }
  );

  let fullContent = '';
  let toolCalls: RawToolCall[] = [];

  await new Promise<void>((resolve, reject) => {
    let buffer = '';
    // A multi-byte UTF-8 character (any accented letter, most non-ASCII
    // text) can land split across two separate network chunks -- decoding
    // each chunk independently via chunk.toString('utf-8') corrupts that
    // character into U+FFFD (the visible "garbled ?" glyphs). StringDecoder
    // is Node's built-in fix: it holds back an incomplete trailing
    // sequence and prepends it to the next chunk instead of decoding it
    // prematurely.
    const decoder = new StringDecoder('utf-8');
    response.data.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          const delta = parsed.message?.content;
          if (typeof delta === 'string' && delta) {
            fullContent += delta;
            onDelta(delta);
          }
          if (Array.isArray(parsed.message?.tool_calls) && parsed.message.tool_calls.length) {
            toolCalls = parsed.message.tool_calls;
          }
        } catch {
          // partial line, ignore
        }
      }
    });
    response.data.on('end', () => resolve());
    response.data.on('error', reject);
  });

  return { content: fullContent, toolCalls };
}

// Real bug found live 2026-08-18, DB-forensics on a real transcript: a tool
// call with a genuinely large arguments payload (e.g. create_word_document
// for a rich, multi-section 2+ page document) got cut off mid-generation --
// the accumulated argument string never became valid JSON. Both streaming
// call sites below used to silently default this to `{}` on a JSON.parse
// failure ("malformed arguments shouldn't crash the turn" -- true, but that
// swallowed the actual signal entirely). `{}` then hit the REAL tool's own
// generic "path is required and was empty" validation, which is technically
// true but tells the model nothing about the actual cause -- the model has
// no way to know its own output was truncated, so it resent the exact same
// (still-truncated) thing, tripping engine.ts's stuck-loop guard on the 3rd
// identical refusal, with real user-visible work never even attempted.
// Surfaced instead as a special `__toolArgsParseError` marker key that
// engine.ts's dispatch loop checks for BEFORE routing to any real tool --
// see its own doc comment for the interception -- so the model is told the
// true cause (a length cutoff, when the finish/stop reason confirms it) and
// an actionable fix (shorter content this call, or split into more calls).
function toolArgsParseErrorMarker(rawArgs: string, likelyTruncated: boolean): Record<string, unknown> {
  // Diagnostics only, best-effort -- real bug found live 2026-08-18: this
  // fired on a genuinely SHORT payload once (472 characters, a 4-item todo
  // list -- far too small to plausibly be a length cutoff), which the
  // original message below wrongly blamed on being "too large" regardless.
  // The log keeps the punctuation at both ends, enough to see what broke the
  // JSON, never the content itself (it can hold emails, files or passwords).
  debugLog(`toolArgsParseError likelyTruncated=${likelyTruncated} len=${rawArgs.length} shape=${argsShape(rawArgs)}`);
  const cause = likelyTruncated
    ? "la réponse du modèle s'est arrêtée avant la fin (limite de longueur de sortie atteinte) en plein milieu de cet appel d'outil"
    : "le JSON généré pour cet appel d'outil est invalide (pas un problème de taille -- vérifie la syntaxe : guillemets, virgules, accolades/crochets bien fermés)";
  const fix = likelyTruncated
    ? "Réessaie avec MOINS de contenu dans cet appel (par exemple, moins de sections à la fois), ou découpe le " +
      "travail en plusieurs appels d'outil plus petits et enchaîne-les."
    : 'Réessaie ce même appel avec un JSON valide -- ce contenu est court, la taille ne peut PAS être la cause.';
  return {
    __toolArgsParseError:
      `Cet appel d'outil n'a pas pu être traité : ${cause} (${rawArgs.length} caractère(s) reçu(s)). Ce n'est PAS un ` +
      `problème d'argument manquant ou mal nommé. ${fix}`
  };
}

// --- OpenAI-compatible: /v1/chat/completions, SSE stream --------------------
// Covers OpenAI itself plus any provider/proxy speaking the same API shape
// (Groq, DeepSeek, Together, OpenRouter, xAI, local llama.cpp servers, ...).
// Our ToolDef is already this exact {type:'function', function:{...}} shape
// (Ollama's native tool format was modeled on it), so tools pass through
// unchanged -- only the message list needs converting.

async function streamOpenAiChat({ provider, baseUrl, model, apiKey, messages, tools, onDelta, abortSignal }: StreamChatArgs): Promise<StreamResult> {
  const url = `${(baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`;

  const wireMessages = messages.map((m) => {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.tool_calls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.function.name, arguments: JSON.stringify(tc.function.arguments) },
          // Required by Gemini 3.x on the NEXT request or it 400s ("Function
          // call is missing a thought_signature") -- see the extraContent
          // doc comment on ChatMessage.tool_calls above. Omitted entirely
          // for providers that never sent one (undefined, not null/{}), so
          // this is a pure no-op everywhere else.
          ...(tc.extraContent !== undefined ? { extra_content: tc.extraContent } : {})
        }))
      };
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
    }
    if (m.role === 'user' && m.images?.length) {
      return {
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.images.map((url) => ({ type: 'image_url', image_url: { url } }))
        ]
      };
    }
    return { role: m.role, content: m.content };
  });

  const response = await axios.post(
    url,
    {
      model,
      messages: wireMessages,
      tools: tools ?? undefined,
      stream: true,
      // Explicit bug found live 2026-08-09: this request never set
      // max_tokens at all, leaving it to whatever the provider defaults to
      // -- fine for OpenAI itself (a generous built-in default), but a real
      // risk for a proxy/aggregator like OpenRouter fronting many different
      // backend models, some of which apply a much smaller default unless
      // told otherwise. Matches streamAnthropicChat's own value for the
      // same reasoning (see its comment) -- the provider clips to its own
      // real ceiling regardless, so a generous requested value is safe.
      // Doubled again 2026-08-18, same reasoning as streamAnthropicChat's own
      // 8192->16384 doubling: real bug found live, a single tool call with a
      // genuinely large arguments payload (a rich 2+ page document -- title,
      // table of contents, several headings/tables/bullet lists, icons, all
      // as one JSON blob) got cut off mid-generation (finish_reason
      // "length"), producing invalid JSON -- see toolArgsParseErrorMarker
      // above for the other half of this fix (surfacing that truncation
      // honestly instead of silently discarding it as "malformed").
      max_tokens: 32768,
      // Explicit user request 2026-08-19 ("chercher une piste différente
      // pour réduire la fréquence" of the recurring corrupted-tool-call-
      // JSON bug this whole session has been reacting to via circuit
      // breakers): researched rather than guessed -- OpenRouter is an
      // aggregator that can route the SAME nominal model (e.g. google/
      // gemma-4-31b-it) to more than one backend host, and its own docs
      // confirm that with the default routing strategy, a backend that
      // doesn't fully honor a request parameter like `tools` is still
      // eligible and just silently ignores or mishandles it -- exactly the
      // class of inconsistency that would produce structurally-invalid
      // tool-call JSON (garbled control-token artifacts bleeding into
      // string values/keys) on SOME requests but not others, which matches
      // every real transcript captured this session (intermittent, not
      // constant). `provider.require_parameters: true` makes OpenRouter
      // skip any backend that can't properly honor `tools` for this
      // request instead of routing to it anyway -- a real, documented
      // lever for exactly this failure class, not a guess. Harmless no-op
      // for every OTHER provider (they never see this field, only sent to
      // OpenRouter specifically).
      ...(provider === 'openrouter' && tools ? { provider: { require_parameters: true } } : {})
    },
    {
      responseType: 'stream',
      timeout: CLOUD_RESPONSE_TIMEOUT_MS,
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      signal: abortSignal
    }
  );

  let fullContent = '';
  let lastFinishReason: string | null = null;
  let rawEventCount = 0;
  // Tool-call arguments arrive as incremental string fragments keyed by
  // index during streaming -- accumulate per index, parse once done. That's
  // true for OpenAI itself, but Gemini's OpenAI-compat shim was found (live)
  // to omit `index` ENTIRELY whenever a response makes 2+ tool calls -- every
  // call then falls back to the same `?? 0` slot and gets concatenated into
  // one garbled call ("ping" + "ping" -> "pingping", both calls' JSON
  // arguments mashed together), silently breaking any turn where Gemini
  // decides to call more than one tool at once. Gemini DOES send a fresh,
  // unique `id` per call even without `index`, so a missing index falls back
  // to a synthetic one derived from `id` instead of the shared `0` -- real
  // indices are always small non-negative ints, synthetic ones start at -1
  // and count down, so the two spaces can never collide.
  const toolCallsByIndex = new Map<number, { name: string; args: string; extraContent?: unknown }>();
  const idToSyntheticIndex = new Map<string, number>();
  let nextSyntheticIndex = -1;

  await new Promise<void>((resolve, reject) => {
    let buffer = '';
    // See streamOllamaChat's decoder comment -- same fix, same reason.
    const decoder = new StringDecoder('utf-8');
    response.data.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          rawEventCount++;
          if (parsed.error) {
            // See ProviderStreamError's doc comment above -- OpenAI-
            // compatible proxies (OpenRouter confirmed live) can send an
            // inline `{"error": {...}}` chunk mid-stream instead of the
            // usual `{"choices": [...]}` shape, then close the connection.
            // Previously fell through every branch here unhandled, silently
            // discarded, reaching engine.ts as a normal-looking empty
            // success. Reject instead so it reaches streamChat's real
            // retry-with-backoff wrapper.
            reject(
              new ProviderStreamError(
                parsed.error.type ?? parsed.error.code ?? 'unknown',
                parsed.error.message ?? 'OpenAI-compatible stream error'
              )
            );
            return;
          }
          const finishReason = parsed.choices?.[0]?.finish_reason;
          if (typeof finishReason === 'string' && finishReason) {
            lastFinishReason = finishReason;
            if (finishReason !== 'stop' && finishReason !== 'tool_calls') {
              // Mirrors streamAnthropicChat's stop_reason diagnostic --
              // "length" here would directly confirm a max_tokens cutoff,
              // "content_filter" a provider-side moderation stop, etc.
              console.warn(`[openai-compat] non-normal finish_reason: ${finishReason} (model=${model})`);
            }
          }
          const delta = parsed.choices?.[0]?.delta;
          if (typeof delta?.content === 'string' && delta.content) {
            fullContent += delta.content;
            onDelta(delta.content);
          }
          if (Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              let idx: number;
              if (typeof tc.index === 'number') {
                idx = tc.index;
              } else if (typeof tc.id === 'string' && tc.id) {
                if (!idToSyntheticIndex.has(tc.id)) idToSyntheticIndex.set(tc.id, nextSyntheticIndex--);
                idx = idToSyntheticIndex.get(tc.id)!;
              } else {
                idx = 0;
              }
              const existing = toolCallsByIndex.get(idx) ?? { name: '', args: '' };
              if (tc.function?.name) existing.name += tc.function.name;
              if (tc.function?.arguments) existing.args += tc.function.arguments;
              // Arrives whole in a single delta (verified live), not
              // fragmented like arguments -- last-write-wins is fine.
              if (tc.extra_content !== undefined) existing.extraContent = tc.extra_content;
              toolCallsByIndex.set(idx, existing);
            }
          }
        } catch {
          // partial line, ignore
        }
      }
    });
    response.data.on('end', () => resolve());
    response.data.on('error', reject);
  });

  const toolCalls: RawToolCall[] = [...toolCallsByIndex.values()]
    .filter((tc) => tc.name)
    .map((tc) => {
      let parsedArgs: Record<string, unknown> = {};
      if (tc.args) {
        try {
          parsedArgs = JSON.parse(tc.args);
        } catch {
          parsedArgs = toolArgsParseErrorMarker(tc.args, lastFinishReason === 'length');
        }
      } else if (lastFinishReason === 'length') {
        parsedArgs = toolArgsParseErrorMarker('', true);
      }
      return { function: { name: tc.name, arguments: parsedArgs }, extraContent: tc.extraContent };
    });

  if (!fullContent && toolCalls.length === 0) {
    // See the matching dump in streamAnthropicChat -- same reasoning, same
    // log file, so either provider's empty-response turns are inspectable
    // after the fact without needing live terminal output.
    debugLog(
      `EMPTY RESPONSE (openai-compat) -- model=${model} lastFinishReason=${lastFinishReason} ` +
        `rawEventCount=${rawEventCount} toolCallSlots=${toolCallsByIndex.size} messageCount=${messages.length} toolCount=${tools?.length ?? 0}`
    );
  }

  return { content: fullContent, toolCalls };
}

// --- Anthropic: /v1/messages, SSE stream ------------------------------------
// Structurally different from the other two: system prompt is a separate
// top-level field (not a message), and tool calls/results are content
// blocks inside user/assistant messages rather than a parallel field.

async function streamAnthropicChat({ baseUrl, model, apiKey, messages, tools, onDelta, abortSignal }: StreamChatArgs): Promise<StreamResult> {
  const url = `${(baseUrl || 'https://api.anthropic.com').replace(/\/$/, '')}/v1/messages`;

  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const wireMessages: Record<string, unknown>[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      if (m.images?.length) {
        // Images before text is Anthropic's own documented recommendation
        // for best results when a message mixes both.
        const blocks: Record<string, unknown>[] = [];
        for (const url of m.images) {
          const parsed = parseDataUrl(url);
          if (parsed) {
            blocks.push({ type: 'image', source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data } });
          }
        }
        if (m.content) blocks.push({ type: 'text', text: m.content });
        wireMessages.push({ role: 'user', content: blocks });
      } else {
        wireMessages.push({ role: 'user', content: m.content });
      }
    } else if (m.role === 'assistant') {
      const blocks: Record<string, unknown>[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.tool_calls ?? []) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: tc.function.arguments });
      }
      wireMessages.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      wireMessages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }]
      });
    }
  }

  const anthropicTools = tools?.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters
  }));

  const response = await axios.post(
    url,
    {
      model,
      // Explicit bug report, root-caused live 2026-08-08: a turn juggling
      // many tool calls in one response (real symptom: a long multi-tool turn
      // going silent with no text and no tool_calls, matching engine.ts's
      // pre-existing MAX_EMPTY_RESPONSE_RETRIES fallback) is consistent
      // with the response getting cut off mid-generation once it hits this
      // cap -- a truncated tool_use block's JSON can fail to parse into a
      // usable call, and a truncation mid-text-block can leave `content`
      // effectively empty depending on where the cut lands. Doubled from
      // 8192 (safe without special beta headers on current Claude models)
      // to give a complex multi-tool-call turn more room before hitting it.
      // Doubled again 2026-08-18 -- same failure, reproduced live with a
      // single large tool call this time (a rich 2+ page document as one
      // create_word_document call): see streamOpenAiChat's matching comment
      // and toolArgsParseErrorMarker for the other half of this fix.
      max_tokens: 32768,
      system: systemText || undefined,
      messages: wireMessages,
      tools: anthropicTools,
      stream: true
    },
    {
      responseType: 'stream',
      timeout: CLOUD_RESPONSE_TIMEOUT_MS,
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(apiKey ? { 'x-api-key': apiKey } : {})
      },
      signal: abortSignal
    }
  );

  let fullContent = '';
  const blocksByIndex = new Map<number, { type: string; name?: string; json: string }>();
  // Diagnostics only, for the debugLog dump below when the response turns
  // out empty -- not read by any decision logic.
  let sawMessageStart = false;
  let lastStopReason: string | null = null;
  let rawEventCount = 0;
  let rawChunkCount = 0;
  let unparsedLineCount = 0;

  await new Promise<void>((resolve, reject) => {
    let buffer = '';
    // See streamOllamaChat's decoder comment -- same fix, same reason.
    const decoder = new StringDecoder('utf-8');
    response.data.on('data', (chunk: Buffer) => {
      rawChunkCount++;
      buffer += decoder.write(chunk);
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload) continue;
        try {
          const evt = JSON.parse(payload);
          rawEventCount++;
          if (evt.type === 'message_start') {
            sawMessageStart = true;
          } else if (evt.type === 'content_block_start') {
            blocksByIndex.set(evt.index, { type: evt.content_block.type, name: evt.content_block.name, json: '' });
          } else if (evt.type === 'content_block_delta') {
            if (evt.delta?.type === 'text_delta') {
              fullContent += evt.delta.text;
              onDelta(evt.delta.text);
            } else if (evt.delta?.type === 'input_json_delta') {
              const existing = blocksByIndex.get(evt.index);
              if (existing) existing.json += evt.delta.partial_json ?? '';
            }
          } else if (evt.type === 'message_delta' && evt.delta?.stop_reason) {
            lastStopReason = evt.delta.stop_reason;
            if (evt.delta.stop_reason !== 'end_turn' && evt.delta.stop_reason !== 'tool_use') {
              // Explicit diagnostic added live 2026-08-08: this app had NO
              // visibility at all into why a turn ever went silent (empty
              // content, empty tool_calls -- engine.ts's pre-existing
              // MAX_EMPTY_RESPONSE_RETRIES fallback, reproduced live on
              // several complex turns with no way to confirm the
              // cause). "max_tokens" here would directly confirm the
              // response got cut off mid-generation instead of the model
              // genuinely choosing to stop -- logged, not thrown, so it
              // doesn't change behavior, just makes the next occurrence
              // diagnosable instead of a silent mystery.
              console.warn(`[anthropic] non-normal stop_reason: ${evt.delta.stop_reason}`);
            }
          } else if (evt.type === 'error') {
            // See ProviderStreamError's doc comment above -- this is the
            // fix: reject instead of silently ignoring, so the failure
            // reaches streamChat's real retry-with-backoff wrapper instead
            // of masquerading as an empty-but-successful response.
            reject(new ProviderStreamError(evt.error?.type ?? 'unknown', evt.error?.message ?? 'Anthropic stream error'));
          }
        } catch {
          // partial line -- SSE frames can legitimately split across chunk
          // boundaries, so this alone isn't an error. Counted (not just
          // silently ignored) so debugLog below can show whether a genuinely
          // empty result coincided with a suspicious number of these.
          unparsedLineCount++;
        }
      }
    });
    response.data.on('end', () => resolve());
    response.data.on('error', reject);
  });

  const toolCalls: RawToolCall[] = [];
  for (const block of blocksByIndex.values()) {
    if (block.type !== 'tool_use') continue;
    let parsedArgs: Record<string, unknown> = {};
    if (block.json) {
      try {
        parsedArgs = JSON.parse(block.json);
      } catch {
        parsedArgs = toolArgsParseErrorMarker(block.json, lastStopReason === 'max_tokens');
      }
    } else if (lastStopReason === 'max_tokens') {
      parsedArgs = toolArgsParseErrorMarker('', true);
    }
    toolCalls.push({ function: { name: block.name ?? '', arguments: parsedArgs } });
  }

  if (!fullContent && toolCalls.length === 0) {
    // The exact condition engine.ts's MAX_EMPTY_RESPONSE_RETRIES reacts to.
    // Full dump so a failure reported well after the fact is still
    // diagnosable from just this file, without needing anyone to have
    // copied live terminal output at the right moment.
    debugLog(
      `EMPTY RESPONSE (anthropic) -- model=${model} sawMessageStart=${sawMessageStart} lastStopReason=${lastStopReason} ` +
        `rawEventCount=${rawEventCount} rawChunkCount=${rawChunkCount} unparsedLineCount=${unparsedLineCount} ` +
        `blockCount=${blocksByIndex.size} blockTypes=${JSON.stringify([...blocksByIndex.values()].map((b) => ({ type: b.type, name: b.name, jsonLen: b.json.length })))} ` +
        `messageCount=${messages.length} toolCount=${tools?.length ?? 0}`
    );
  }

  return { content: fullContent, toolCalls };
}

// --- Local: in-process inference via node-llama-cpp, no Ollama/HTTP -------
// Loads a .gguf file directly into this process (see local-llm.ts) instead
// of calling out to a separately-running server. No native function-calling
// wired up here -- the same fenced ```tool_call block convention engine.ts's
// prompt-based fallback already uses for non-native-tool-calling providers
// (see promptBasedToolInstructions) covers this provider too, since a tool
// call is parsed out of plain generated text rather than needing a
// structured response the provider returns itself. A 'local' LLM profile's
// `model` field is a filesystem path to a .gguf file, not a name/tag.

async function streamLocalChat(args: StreamChatArgs): Promise<StreamResult> {
  // No multimodal projector wired up for in-process gguf inference -- rather
  // than silently dropping an attached image (indistinguishable from it
  // never having been sent, and exactly the kind of gap that previously led
  // the model to guess at a document's contents instead of admitting it
  // couldn't read it), say so in-band so the model tells the person instead
  // of hallucinating a description.
  const localMessages = args.messages.map((m) => ({
    role: m.role,
    content: m.images?.length
      ? `${m.content}\n\n[${m.images.length} image(s) were attached, but this local model has no vision support and cannot see them. Tell the user this directly instead of guessing what the image shows -- suggest describing it in words or switching to a cloud vision-capable model.]`
      : m.content
  }));
  const content = await generateLocalChat(args.model, localMessages, args.onDelta, args.abortSignal, args.conversationId);
  return { content, toolCalls: [] };
}
