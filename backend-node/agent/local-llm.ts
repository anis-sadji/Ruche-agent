// node-llama-cpp is ESM-only and uses top-level await internally; this
// project is CommonJS (see package.json's "type"), and Node cannot
// require() an ESM module built with top-level await (throws
// ERR_REQUIRE_ASYNC_MODULE). A plain `await import(...)` looks like the
// fix, but isn't one: TypeScript, when emitting for "module": "commonjs"
// (this project's setting), rewrites dynamic import() into a
// require()-wrapped-in-a-Promise -- so it hits the exact same error at
// runtime despite compiling cleanly. The `new Function(...)` indirection
// below is the standard workaround (used by chalk, node-fetch, and others
// in this exact CJS-consuming-ESM situation): it hides the import() call
// from TypeScript's compiler entirely, so Node's own module loader handles
// it as a genuine native dynamic import. Type-only imports are unaffected
// (erased at compile time, never actually require()'d).
// @ts-ignore -- not installed by the light install, see scripts/install-light.js
import type { Llama, LlamaModel, LlamaContext, LlamaContextSequence, ChatHistoryItem, LlamaChat } from 'node-llama-cpp';

// @ts-ignore -- not installed by the light install, see scripts/install-light.js
const importNodeLlamaCpp = new Function('return import("node-llama-cpp")') as () => Promise<typeof import('node-llama-cpp')>;

// True in-process inference: no Ollama, no external server, no HTTP hop --
// this loads the .gguf file straight into this Node process (GPU-accelerated
// automatically via node-llama-cpp's "auto" gpuLayers when a compatible GPU
// is present, e.g. Vulkan on this machine's Intel iGPU). "model" on a
// 'local' LLM profile is a filesystem path to a .gguf file, not a name/tag.
//
// Loading a model is expensive (seconds, scales with model size) -- caching
// the loaded model/context/chat here, keyed by path, means only the first
// message after switching (or the app starting) pays that cost.
let cached: {
  modelPath: string;
  llama: Llama;
  model: LlamaModel;
  context: LlamaContext;
  sequence: LlamaContextSequence;
  chat: LlamaChat;
} | null = null;

// Per-conversation "where did the last evaluation leave the context sequence"
// snapshot -- see generateLocalChat below for why this exists. Cleared
// whenever the underlying model/sequence is swapped (a new model means the
// sequence's actual token state no longer corresponds to any of these).
const lastEvaluationByConversation = new Map<string, ChatHistoryItem[]>();

async function getChat(modelPath: string): Promise<LlamaChat> {
  if (cached && cached.modelPath === modelPath) return cached.chat;
  if (cached) {
    cached.context.dispose();
    await cached.model.dispose();
  }
  lastEvaluationByConversation.clear();
  const { getLlama, LlamaChat: LlamaChatCtor } = await importNodeLlamaCpp();
  const llama = await getLlama();
  const model = await llama.loadModel({ modelPath });
  // Explicit, bounded context size -- verified live this is the actual fix
  // for the local engine being unusably slow (tens of seconds for a single
  // short reply): with no contextSize given, createContext() sized the KV
  // cache for the MODEL's full trained context window (131072 tokens for
  // this one), not anything we actually need. That's gigabytes of buffer
  // node-llama-cpp then has to allocate -- on this machine's iGPU that blew
  // past available Vulkan-visible memory and fell back to slow retries
  // (`ggml_vulkan: Failed to allocate pinned memory`), and even on CPU it
  // was multiple gigabytes of pointless allocation. 8192 tokens is plenty
  // for a desktop-assistant conversation turn and dropped context-create +
  // first-generation time from 55s+ to ~11s in direct measurement.
  //
  // A second, real bug was chasing the SAME "local model never responds"
  // symptom for a while: this app's own prompt-based tool instructions
  // (engine.ts's promptBasedToolInstructions, sent to every non-native-
  // tool-calling provider, which 'local' always is) had grown to ~6,700
  // tokens for the full tool set, on top of the base system prompt --
  // leaving the model's context already full before a single reply token
  // could be generated. Raising contextSize was tried first and made it
  // WORSE, not better (verified live: a bigger KV cache allocation on this
  // same iGPU, then a genuine stall -- the backend process's own CPU time
  // sat completely flat for 8+ minutes, not slowly grinding). The actual
  // fix was shrinking the prompt itself (promptBasedToolInstructions now
  // emits terse parameter names + a one-line summary instead of full JSON
  // schemas + full descriptions, ~1,090 tokens for the same tool set) --
  // confirmed live afterward: this app's own real "t'es la ?" turn, which
  // previously never returned anything, now completes normally back at
  // this original, VRAM-safe 8192 value.
  const context = await model.createContext({ contextSize: 8192 });
  const sequence = context.getSequence();
  const chat = new LlamaChatCtor({ contextSequence: sequence });
  cached = { modelPath, llama, model, context, sequence, chat };
  return chat;
}

export type LocalChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string };

// No native function-calling here (see providers.ts's streamLocalGgufChat
// doc comment for why) -- messages map onto node-llama-cpp's plain
// system/user/model history shape, with 'tool' results folded into a
// labeled user turn the same way engine.ts's prompt-based fallback already
// asks non-native-tool-calling models to read a fenced ```tool_call block.
function toLocalHistory(messages: LocalChatMessage[]): ChatHistoryItem[] {
  return messages.map((m): ChatHistoryItem => {
    if (m.role === 'system') return { type: 'system', text: m.content };
    if (m.role === 'assistant') return { type: 'model', response: [m.content] };
    return { type: 'user', text: m.role === 'tool' ? `Tool result:\n${m.content}` : m.content };
  });
}

export async function generateLocalChat(
  modelPath: string,
  messages: LocalChatMessage[],
  onDelta: (text: string) => void,
  abortSignal?: AbortSignal,
  conversationId?: string
): Promise<string> {
  if (abortSignal?.aborted) throw new Error('Aborted by user');
  const chat = await getChat(modelPath);
  const history = toLocalHistory(messages);

  // Without this, every single message re-evaluates the ENTIRE conversation
  // history from scratch (confirmed by reading node-llama-cpp's own source:
  // the token-diffing fast path in getContextWindow() is only reachable when
  // `lastEvaluationContextWindow` is passed in) even though the model/context
  // sequence are already cached and warm. Feeding back the context window
  // snapshot from this conversation's own previous turn lets it diff against
  // the sequence's actual token state and only evaluate the new suffix
  // (typically just the latest user message) instead of replaying everything
  // said so far. If the sequence has since moved on (model swapped, or this
  // is actually a different conversation), compareContextTokens() inside the
  // library safely falls back to a full re-evaluation -- passing a stale
  // snapshot only costs a cache miss, never correctness.
  const lastEvaluationContextWindow = conversationId ? lastEvaluationByConversation.get(conversationId) : undefined;
  // A real, live-observed failure mode, not a defensive guess: sent
  // "t'es la ?" over a real websocket connection to this app's own backend
  // and watched the model (a small local one) spiral into reciting
  // BASE_SYSTEM_PROMPT's own capability list back almost verbatim instead of
  // just answering -- still generating, no stop token reached, 60+ seconds
  // and ~120 tokens in when the test gave up. On hardware this slow per
  // token, an unbounded ramble like that reads as "never responds" even
  // though it would eventually stop on its own. maxTokens doesn't fix the
  // model's tendency to ramble (nothing server-side can), but it guarantees
  // every turn resolves within a bounded, known worst case instead of
  // possibly running for minutes. 512 is generous for a normal reply
  // (roughly 350-400 words) while keeping that worst case sane.
  const generation = chat.generateResponse(history, {
    onTextChunk: onDelta,
    signal: abortSignal,
    maxTokens: 512,
    ...(lastEvaluationContextWindow
      ? { lastEvaluationContextWindow: { history: lastEvaluationContextWindow, minimumOverlapPercentageToPreventContextShift: 0.5 } }
      : {})
  });

  const remember = (contextWindow: ChatHistoryItem[]) => {
    if (conversationId) lastEvaluationByConversation.set(conversationId, contextWindow);
  };

  if (!abortSignal) {
    const result = await generation;
    remember(result.lastEvaluation.contextWindow);
    return result.response;
  }

  try {
    // Verified live: node-llama-cpp's own promise does not reliably settle
    // once `signal` fires -- CPU usage drops back to idle (the native
    // generation really did stop) but the awaited call just hangs forever,
    // which would otherwise leave Stop doing nothing from the user's
    // perspective (the conversation never leaves "running"). Racing it
    // against the abort event itself guarantees this function always
    // returns/throws promptly regardless of whether the library's promise
    // ever does.
    const result = await Promise.race([
      generation,
      new Promise<never>((_, reject) => {
        abortSignal.addEventListener('abort', () => reject(new Error('Aborted by user')), { once: true });
      })
    ]);
    remember(result.lastEvaluation.contextWindow);
    return result.response;
  } catch (e) {
    if (abortSignal.aborted) {
      // The hung promise likely still holds node-llama-cpp's internal
      // per-chat evaluation lock forever -- reusing this cached instance
      // for the next message would then hang too, and the one after that,
      // permanently wedging the local engine after a single Stop click.
      // Dropping the cache costs one reload on the next message but
      // guarantees a clean instance instead of an inherited stuck one.
      const stale = cached;
      cached = null;
      lastEvaluationByConversation.clear();
      // Merely dropping the reference above (the original fix) stops the
      // *promise* from wedging the conversation, but verified live: the
      // abandoned native generation keeps running in the background
      // afterwards, burning CPU indefinitely and leaking the whole
      // model+context (never disposed) -- and since a Stop always nulls
      // `cached`, the *next* message loads a brand new instance instead of
      // reusing one, so repeated Stops pile up multiple simultaneous zombie
      // generations competing for the same CPU/GPU, each one making
      // everything (including the next real reply) progressively slower
      // until the model appears to stop responding entirely. Disposing the
      // stale context actually frees it instead of leaking it. Not awaited
      // -- this must not delay Stop's own response, and any error here (the
      // native side may not love being disposed mid-evaluation) is merely
      // logged, since there's nothing more useful to do with it.
      stale?.context
        .dispose()
        .catch((disposeErr: unknown) => console.error('Failed to dispose abandoned local model context:', disposeErr));
    }
    throw e;
  }
}
