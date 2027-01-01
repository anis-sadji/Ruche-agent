<script lang="ts">
	import { tick, untrack, onMount, onDestroy } from 'svelte';
	import { _, locale } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import Icon from '$lib/components/Icon.svelte';
	import DrawModal from '$lib/components/DrawModal.svelte';
	import Select from '$lib/components/Select.svelte';
	import ConversationEvent from '$lib/components/ConversationEvent.svelte';
	import ActionGroup from '$lib/components/ActionGroup.svelte';
	import ModeSelector from '$lib/components/ModeSelector.svelte';
	import OrchestrationSelector from '$lib/components/OrchestrationSelector.svelte';
	import {
		getConversation,
		getConversationEvents,
		switchConversationProfile,
		switchConversationMode,
		switchConversationOrchestration,
		respondToConfirmation,
		respondToQuestion,
		conversationExportUrl,
		deleteConversation,
		type Conversation,
		type ConversationMode,
		type OrchestrationMode
	} from '$lib/api/conversation';
	import { interruptConversation, imageToDataUrl, uploadFile } from '$lib/api/runtime';
	import { getLlmProfiles, type LlmProfile } from '$lib/api/llm-profiles';
	import { ConversationSocket } from '$lib/conversation-socket.svelte';
	import {
		buildRenderItems,
		groupRenderItems,
		latestPendingAction,
		reviewOfAction,
		actionThought,
		actionDetails,
		actionSummary,
		iconForAction,
		isActionEvent,
		isMessageEvent,
		messageRole,
		pendingQuestion,
		type ProjetYEvent,
		type ExecutionStatus
	} from '$lib/conversation-events';
	import { displayErrorToast } from '$lib/toast.svelte';
	import { infoCache, eventsCache } from '$lib/session-cache';
	import { VoiceDictation, isVoiceDictationSupported } from '$lib/voice-dictation.svelte';
	import { listCache } from '$lib/session-cache';

	let { id }: { id: string } = $props();

	let conversation = $state<Conversation | null>(null);
	let socket = $state<ConversationSocket | null>(null);

	onDestroy(() => {
		// Clean up abandoned draft when the user navigates away
		const eventCount = socket?.events.length || historyEvents.length;
		if (eventCount === 0) {
			deleteConversation(id).then(() => {
				// Remove it from the list cache so it doesn't flash on the ConversationsScreen
				if (listCache.conversations) {
					listCache.conversations = listCache.conversations.filter(c => c.id !== id);
				}
			}).catch(() => {});
		}
	});

	// Explicit request: a long tool call (an MCP server, a slow skill...) used
	// to sit behind a static "thinking" label or bare bouncing dots the whole
	// time, which reads as stuck even though it isn't. Two rejected attempts
	// before this one: a plain timed rotation through unrelated words ("must
	// not display randomly, according to context"), then alternating the
	// contextual word with "Réflexion…" on a timer ("not logical" -- live-
	// reproduced complaint: flip-flopping between two labels mid-tool-call
	// looks erratic, not alive, since the agent isn't actually alternating
	// between two states). No timer at all now -- the word only changes when
	// something REAL changes (a new tool call event arrives), which Svelte's
	// own reactivity already handles; the existing pulse/bounce-dot CSS
	// animations are what carry the "still alive" signal, not the word.
	//
	// Scanning the WHOLE event history for the most recent tool call was
	// also wrong on its own: after the user's newest message, before this
	// turn's first tool call has happened, it would show the *previous*
	// turn's last action as if it were happening right now -- stale, not
	// current. `send()` (conversation-socket.svelte.ts) always echoes the
	// outgoing user message into `events` immediately, so its index is this
	// turn's real start line -- only actions after that line count; nothing
	// found yet this turn genuinely means "still deciding", i.e. Réflexion.
	function currentToolCategory(events: ProjetYEvent[]): string {
		let turnStart = -1;
		for (let i = events.length - 1; i >= 0; i--) {
			if (isMessageEvent(events[i]) && messageRole(events[i]) === 'user') {
				turnStart = i;
				break;
			}
		}
		for (let i = events.length - 1; i > turnStart; i--) {
			const e = events[i];
			if (!isActionEvent(e)) continue;
			const wireName = String(e.tool_name ?? '').toLowerCase();
			if (!wireName) continue;
			// MCP tool names are wire-prefixed as "<server-slug>__<real-name>"
			// (see agent/mcp.ts's wireName) -- matching against the raw wire
			// name meant startsWith('read'/'write'/'create') could never fire
			// for an MCP tool (it starts with the server's slug instead), so
			// literally every MCP call fell through to the generic bucket --
			// verified live. Strip the slug back off first so a Notion/GitHub/
			// filesystem MCP tool named e.g. "read_page" categorizes the same
			// as the built-in read_file would.
			const name = wireName.includes('__') ? wireName.split('__').pop()! : wireName;
			if (name.startsWith('read') || name.includes('search') || name.includes('query') || name.includes('list')) {
				return 'APP$AGENT_ANALYZING';
			}
			if (
				name.startsWith('write') ||
				name.startsWith('create') ||
				name.includes('edit') ||
				name.includes('update') ||
				name.includes('manage') ||
				name.includes('rename') ||
				name.includes('set_') ||
				name.includes('toggle') ||
				name.includes('delete') ||
				name.includes('apply_')
			) {
				return 'APP$AGENT_WRITING';
			}
			return 'APP$AGENT_PROCESSING';
		}
		return 'APP$AGENT_THINKING';
	}
	const thinkingWord = $derived(socket?.isThinking ? 'APP$AGENT_THINKING' : currentToolCategory(socket?.events ?? []));

	let draft = $state('');
	let scrollEl = $state<HTMLDivElement>();
	// Opening an old conversation used to paint the message list at its
	// natural scroll-to-top position for one visible frame before the scroll
	// effect below caught up and jumped it to the bottom -- a real, reported
	// flash of "start of the conversation" before landing on "end of the
	// conversation" (verified: not theoretical, it's what re-opening any past
	// conversation looked like). The list stays invisible until the first
	// scroll for THIS conversation has actually been applied, then reveals
	// already sitting at the bottom -- reset to false whenever `id` changes
	// (below), flipped true once per conversation by the scroll effect.
	let scrollReady = $state(false);
	// Explicit bug report: the effect below used to re-scroll to the bottom
	// on every single new token/event unconditionally -- `hasNewContent`
	// checked whether there WAS content, not whether the person had
	// scrolled away from the bottom to reread something earlier, so a new
	// step completing while scrolled up yanked the view back down mid-read
	// every time. Tracks whether the person is currently following along at
	// the bottom (the normal case) vs. deliberately scrolled up -- only the
	// former re-scrolls automatically now.
	let stickToBottom = $state(true);
	const STICK_THRESHOLD_PX = 80;
	function onScroll() {
		if (!scrollEl) return;
		const distanceFromBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
		stickToBottom = distanceFromBottom <= STICK_THRESHOLD_PX;
	}
	let profiles = $state<LlmProfile[]>([]);
	let switchingProfile = $state(false);

	// Persisted history (SQLite read, always available) -- shown immediately
	// while the socket connects, and again instantly on revisit from
	// session-cache (RAM only, cleared when the app closes).
	let historyEvents = $state<ProjetYEvent[]>([]);
	let loading = $state(true);
	// Set when the initial fetch fails (e.g. the backend was mid-restart,
	// or a real network blip) -- without this the screen was stuck on the
	// loading spinner forever with no way out: `loading` never flips back to
	// false on a rejected Promise.all, and there was nothing in the template
	// for a failure state anyway, so it just looked hung with no error and
	// no retry short of navigating away and back.
	let loadError = $state(false);

	// Explicit follow-up request: "la to do revient en cours de discussion un
	// peu comme toi tu fais" -- it used to only live inside the ActionGroup of
	// whichever single turn last called update_todo_list (see that
	// component's own former todoSnapshot), so it visibly disappeared the
	// moment a later turn's messages scrolled it out of view, even though the
	// task itself was still ongoing across several turns. Scanning the WHOLE
	// conversation for the most recent update_todo_list call instead, and
	// rendering it pinned above the input (see the template below) rather
	// than inline in message history, keeps exactly one live, current
	// checklist visible for the length of the task -- the same idea as this
	// tool's own todo widget.
	//
	// Explicit follow-up bug report: it stayed pinned even after a fully
	// completed task's final answer (a 4/4 checklist glued under "Mission
	// accomplie!" with nothing left to track) -- the template's guard below
	// now also hides it once the agent is done AND every item is completed,
	// while still showing a genuinely unfinished list (interrupted/stuck
	// mid-task) so that case isn't silently hidden either.
	type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed' };
	const conversationTodos = $derived<Todo[] | null>(
		(() => {
			const events = socket?.events ?? historyEvents;
			for (let i = events.length - 1; i >= 0; i--) {
				const e = events[i];
				if (!isActionEvent(e) || e.tool_name !== 'update_todo_list') continue;
				const action = e.action as Record<string, unknown> | undefined;
				const raw = action?.todos;
				if (!Array.isArray(raw)) return null;
				return raw
					.map((t): Todo | null => {
						const obj = t as Record<string, unknown>;
						const status = obj.status === 'in_progress' || obj.status === 'completed' ? obj.status : 'pending';
						const content = typeof obj.content === 'string' ? obj.content : '';
						return content ? { content, status } : null;
					})
					.filter((t): t is Todo => t !== null);
			}
			return null;
		})()
	);

	let pendingImages = $state<File[]>([]);
	let pendingFiles = $state<File[]>([]);
	let attaching = $state(false);
	let showDrawModal = $state(false);
	let fileInputEl = $state<HTMLInputElement>();
	let textareaEl = $state<HTMLTextAreaElement>();

	// Grows the input with its content (up to max-h-52, then it scrolls
	// internally) instead of staying pinned at one line -- writing more than
	// a short sentence shouldn't mean scrolling inside a tiny box.
	function autoGrowTextarea() {
		if (!textareaEl) return;
		textareaEl.style.height = 'auto';
		textareaEl.style.height = `${textareaEl.scrollHeight}px`;
	}

	// Dictation lives here, in the actual per-turn message box -- not on the
	// pre-conversation screen, where there's no model/mode/orchestration
	// chosen yet to send a message to (explicit correction).
	const dictation = new VoiceDictation();
	const voiceSupported = isVoiceDictationSupported();
	let dictationBaseText = '';

	function toggleDictation() {
		if (dictation.transcribing) return;
		if (dictation.listening) {
			dictation.stop();
			return;
		}
		dictationBaseText = draft ? `${draft} ` : '';
		// Used to also fire a background request to flip the Windows privacy
		// switch itself (see backend-node/system/routes.ts's history) -- tried
		// and reverted: launching powershell.exe from here, even hidden,
		// still visibly flashed a window on this machine, and there's no way
		// to give a browser tab a real native-app OS permission grant anyway.
		// The actual "ask once, never again" experience the person wants
		// comes from Chrome's own per-site mic permission (an in-page prompt,
		// not a spawned process) once the OS-level switch is on -- see
		// APP$VOICE_DICTATION_ERROR_DENIED for the one-time manual step.
		dictation.start($locale ?? 'fr');
	}

	// A permission/device failure used to be a silent no-op -- the button
	// flicked back off with nothing else visible, which read as "I clicked
	// it and nothing happened" (verified live: exactly that report). This is
	// the one place that error becomes something the person can actually
	// see and act on. 'network' itself is no longer a dead end here -- the
	// dictation class now recovers from it automatically by switching to the
	// local offline transcriber, so it never reaches this effect anymore;
	// 'offline-failed' is that fallback path's own failure mode (upload or
	// local transcription itself failed) once it's already been tried.
	$effect(() => {
		if (!dictation.error) return;
		const key =
			dictation.error === 'not-allowed'
				? 'APP$VOICE_DICTATION_ERROR_DENIED'
				: dictation.error === 'audio-capture'
					? 'APP$VOICE_DICTATION_ERROR_NO_MIC'
					: dictation.error === 'offline-failed'
						? 'APP$VOICE_DICTATION_ERROR_OFFLINE_FAILED'
						: 'APP$VOICE_DICTATION_ERROR_GENERIC';
		displayErrorToast($_(key));
	});

	// No `if (!dictation.listening) return` guard here on purpose -- the
	// offline (Whisper) path flips `listening` back to false the instant
	// stop() is called, synchronously, while the actual transcript only
	// arrives seconds later from the async upload+transcribe round-trip.
	// Gating on `listening` meant that final transcript update landed after
	// the guard had already gone stale and silently dropped it (verified
	// live: dictating offline transcribed correctly server-side but never
	// reached the prompt box). `transcript`/`interim` only ever change while
	// a session is genuinely producing text (see voice-dictation.svelte.ts),
	// so mirroring them unconditionally is safe -- nothing else mutates them
	// between sessions, and starting a new one always re-captures
	// `dictationBaseText` from the current draft first.
	$effect(() => {
		draft = dictationBaseText + dictation.transcript + dictation.interim;
		tick().then(autoGrowTextarea);
	});

	async function loadConversation(conversationId: string) {
		loadError = false;
		const cachedInfo = infoCache.get(conversationId);
		const cachedEvents = eventsCache.get(conversationId);
		if (cachedInfo && cachedEvents) {
			conversation = cachedInfo;
			historyEvents = cachedEvents;
			loading = false;
		}

		let conv: Conversation;
		let events: unknown[];
		try {
			[conv, events] = await Promise.all([getConversation(conversationId), getConversationEvents(conversationId)]);
		} catch {
			loading = false;
			// A cached copy is already on screen -- this was a background
			// refresh that failed, not worth interrupting over (the socket
			// below still connects and picks up from there).
			if (!cachedInfo || !cachedEvents) loadError = true;
			return;
		}
		conversation = conv;
		historyEvents = events as ProjetYEvent[];
		loading = false;

		socket = new ConversationSocket(conversationId, historyEvents, conv.execution_status as ExecutionStatus);
	}

	onMount(async () => {
		try {
			const res = await getLlmProfiles();
			profiles = res.profiles;
		} catch {
			// Non-critical -- the profile switcher just stays hidden/empty.
		}
	});

	async function handleSwitchProfile(profileName: string) {
		if (!conversation || profileName === conversation.llm_profile) return;
		switchingProfile = true;
		try {
			conversation = await switchConversationProfile(conversation.id, profileName);
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			switchingProfile = false;
		}
	}

	let switchingMode = $state(false);
	async function handleSwitchMode(mode: ConversationMode) {
		if (!conversation || mode === conversation.mode) return;
		switchingMode = true;
		try {
			conversation = await switchConversationMode(conversation.id, mode);
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			switchingMode = false;
		}
	}

	let switchingOrchestration = $state(false);
	async function handleSwitchOrchestration(orchestration: OrchestrationMode) {
		if (!conversation || orchestration === conversation.orchestration) return;
		switchingOrchestration = true;
		try {
			conversation = await switchConversationOrchestration(conversation.id, orchestration);
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			switchingOrchestration = false;
		}
	}

	let respondingConfirmation = $state(false);
	async function handleConfirmation(accept: boolean, actionId: string, always = false) {
		if (!conversation || respondingConfirmation) return;
		respondingConfirmation = true;
		try {
			await respondToConfirmation(conversation.id, accept, { actionId, always });
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			respondingConfirmation = false;
		}
	}

	// Single-select answers submit immediately on click; multi-select
	// accumulates picks in questionSelection until the person hits Confirm
	// (mirrors this app's own AskUserQuestion UX).
	let respondingQuestion = $state(false);
	let questionSelection = $state<string[]>([]);
	// Explicit bug report: the agent's question UI only ever offered its own
	// fixed options, no way to type something else entirely when none of them
	// fit -- a real dead end, not just a missing nicety. "Autre" reveals a
	// plain text field; submitting it answers with that typed text exactly
	// like picking a real option would (single-select) or adds it to the
	// running multi-select picks (same as toggleQuestionOption below).
	let showOtherInput = $state(false);
	let otherText = $state('');
	async function handleQuestionAnswer(answer: string[]) {
		if (!conversation || respondingQuestion || answer.length === 0) return;
		respondingQuestion = true;
		try {
			await respondToQuestion(conversation.id, answer);
			questionSelection = [];
			showOtherInput = false;
			otherText = '';
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			respondingQuestion = false;
		}
	}
	function toggleQuestionOption(label: string) {
		questionSelection = questionSelection.includes(label)
			? questionSelection.filter((l) => l !== label)
			: [...questionSelection, label];
	}
	function submitOtherAnswer(multiSelect: boolean) {
		const trimmed = otherText.trim();
		if (!trimmed) return;
		if (multiSelect) {
			if (!questionSelection.includes(trimmed)) questionSelection = [...questionSelection, trimmed];
			showOtherInput = false;
			otherText = '';
		} else {
			handleQuestionAnswer([trimmed]);
		}
	}

	// This screen stays mounted while `id` changes (switching between
	// conversations doesn't remount it, unlike SvelteKit route navigation
	// used to) -- re-run the whole load/connect flow whenever it does, and
	// tear down the previous conversation's socket first.
	//
	// BUG THIS FIXES: reading `socket` directly here made it a tracked
	// dependency of this same effect. loadConversation() later assigns
	// `socket = new ConversationSocket(...)` from an async continuation
	// (outside this effect's synchronous run) -- Svelte sees that write to a
	// dependency and reruns the effect, which immediately closes the socket
	// it just opened and restarts loadConversation from scratch. Forever.
	// That infinite loop is exactly "the screen locks up when I open a
	// conversation" -- untrack() reads socket without registering it as a
	// dependency, so the effect only reacts to `id` actually changing.
	$effect(() => {
		const conversationId = id;
		untrack(() => {
			conversation = null;
			historyEvents = [];
			loading = true;
			scrollReady = false;
			stickToBottom = true;
			socket?.close();
			socket = null;
		});
		loadConversation(conversationId);
		return () => {
			untrack(() => {
				if (socket && conversation) {
					eventsCache.set(conversation.id, socket.events);
					infoCache.set(conversation.id, conversation);
				}
				socket?.close();
			});
		};
	});

	$effect(() => {
		if (!scrollEl) return;
		const hasNewContent =
			socket?.events.length || historyEvents.length || socket?.streamingText || socket?.streamingReasoning;
		// Explicit bug found live 2026-08-10: a previous attempt here added an
		// extra "is the pane CURRENTLY at the bottom" re-check computed from
		// scrollEl's state at this exact moment -- but that state is read
		// AFTER the new content has already been added to the DOM and BEFORE
		// any scroll adjustment, so the instant something genuinely new and
		// tall arrives (e.g. the person's own long message), the OLD scroll
		// position is, almost by definition, no longer "near the bottom" of
		// the NOW-taller content -- that check was false almost every time
		// new content actually showed up, which silently broke normal
		// following-along entirely (reported live: sending a message left the
		// view pinned at its OLD position, showing the TOP of the message
		// just sent instead of scrolling to it). Reverted back to trusting
		// `stickToBottom` alone (updated by onScroll below from the person's
		// own scroll gesture) -- the simpler, previously-working signal.
		//
		// Before the first reveal for this conversation, scroll (and reveal)
		// unconditionally, even with zero events -- a brand-new conversation
		// has nothing to scroll to, but still needs `scrollReady` to flip so
		// its (empty) pane isn't left permanently hidden. After that, only
		// re-scroll when there's actually new content and the person is
		// following along at the bottom (not deliberately scrolled up
		// rereading something earlier).
		if (!scrollReady || (hasNewContent && stickToBottom)) {
			// tick() only guarantees Svelte's own reactive DOM patch has been
			// applied (the message elements exist) -- it does NOT guarantee
			// the browser has actually run layout for them yet, so
			// `scrollHeight` read immediately after can under-report a long
			// history's true height. requestAnimationFrame runs after the
			// browser's next layout/paint pass, so scrollHeight is accurate
			// by the time this reads it -- the list is still `visibility:
			// hidden` for the whole wait, so however many frames this takes
			// is invisible, not a flash of the wrong position.
			tick().then(() => {
				requestAnimationFrame(() => {
					scrollEl?.scrollTo({ top: scrollEl.scrollHeight });
					scrollReady = true;
				});
			});
		}
	});

	function onFilesPicked(e: Event) {
		const picked = Array.from((e.target as HTMLInputElement).files ?? []);
		pendingImages = [...pendingImages, ...picked.filter((f) => f.type.startsWith('image/'))];
		pendingFiles = [...pendingFiles, ...picked.filter((f) => !f.type.startsWith('image/'))];
		if (fileInputEl) fileInputEl.value = '';
	}

	function handlePaste(e: ClipboardEvent) {
		const items = e.clipboardData?.items;
		if (!items) return;
		
		const pastedFiles: File[] = [];
		for (const item of Array.from(items)) {
			if (item.kind === 'file') {
				const file = item.getAsFile();
				if (file) pastedFiles.push(file);
			}
		}
		
		if (pastedFiles.length > 0) {
			pendingImages = [...pendingImages, ...pastedFiles.filter((f) => f.type.startsWith('image/'))];
			pendingFiles = [...pendingFiles, ...pastedFiles.filter((f) => !f.type.startsWith('image/'))];
		}
	}

	function removePendingImage(i: number) {
		pendingImages = pendingImages.filter((_, idx) => idx !== i);
	}

	function removePendingFile(i: number) {
		pendingFiles = pendingFiles.filter((_, idx) => idx !== i);
	}

	async function handleSend(e: Event) {
		e.preventDefault();
		const text = draft.trim();
		if ((!text && pendingImages.length === 0 && pendingFiles.length === 0) || !socket) return;
		// Explicit bug report: nothing stopped a second message from being
		// sent (Enter key or the button) while the agent was still mid-turn
		// on the first one -- both landed on the backend at once, a real,
		// confirmed bug (not just a UX nicety). The Stop button already
		// covers "I want to interrupt and redirect it" -- typing ahead while
		// it works is still fine, only the actual send is held back until
		// it's done.
		if (socket.status === 'running' || socket.awaitingResponse) return;

		attaching = true;
		try {
			const imageDataUrls = await Promise.all(pendingImages.map(imageToDataUrl));

			// Kept as a separate structured attachment (see conversation-events.ts's
			// messageFiles) instead of glued onto `text` -- explicit bug report:
			// gluing a raw "NOUVEAUX FICHIERS AJOUTÉS: <path>" line onto the
			// person's own typed text made it show up verbatim inside their own
			// chat bubble. `text` stays exactly what they typed; the model still
			// gets told about the file server-side (see manager.ts).
			const fileAttachments = await Promise.all(
				pendingFiles.map(async (f) => ({ path: await uploadFile(id, f), name: f.name }))
			);

			draft = '';
			pendingImages = [];
			pendingFiles = [];
			// 2026-08-20, explicit follow-up request, reversing the 2026-08-09
			// decision described below: that change made ALL scroll position
			// (including on send) the person's alone to control, but reported
			// live as itself now the wrong default -- sending a message while
			// scrolled up left the view pinned at its old spot instead of
			// showing the message just sent, same as every other chat app gets
			// this wrong the other way. Sending your OWN message is exactly the
			// "take me to what's new" gesture stickToBottom exists to detect
			// from scroll position alone elsewhere -- forcing it true here
			// makes an explicit send behave the same as if the person had
			// already been at the bottom, without touching how passive
			// incoming content (the assistant's own streaming reply) is
			// handled, which is the scenario the 2026-08-09 fix was actually
			// about and remains unchanged.
			stickToBottom = true;
			await tick();
			autoGrowTextarea();
			await socket.send(text, imageDataUrls, fileAttachments);
		} catch {
			displayErrorToast($_('APP$ATTACHMENT_FAILED'));
		} finally {
			attaching = false;
		}
	}

	let stopping = $state(false);
	async function handleStop() {
		if (!conversation || stopping) return;
		stopping = true;
		// Clear the typing indicator immediately -- don't wait on the network
		// round trip just to tell the person the thing they clicked worked.
		socket?.stopWaiting();
		try {
			await interruptConversation(conversation.id);
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			stopping = false;
		}
	}

	function getItemDate(item: import('$lib/conversation-events').GroupedRenderItem): Date {
		if (item.kind === 'action-group') {
			return new Date(item.actions[0].event.timestamp as string);
		}
		return new Date(item.event.timestamp as string);
	}

	function getDateLabel(item: import('$lib/conversation-events').GroupedRenderItem, prevItem: import('$lib/conversation-events').GroupedRenderItem | null, currentLocale: string | null): string | null {
		const msgDate = getItemDate(item);
		if (!msgDate || isNaN(msgDate.getTime())) return null;

		if (prevItem) {
			const prevDate = getItemDate(prevItem);
			if (prevDate && !isNaN(prevDate.getTime()) && msgDate.toDateString() === prevDate.toDateString()) {
				return null; // Same day, no divider needed
			}
		}

		const today = new Date();
		const yesterday = new Date(today);
		yesterday.setDate(yesterday.getDate() - 1);
		
		const loc = currentLocale || 'fr';

		if (msgDate.toDateString() === today.toDateString()) {
			try {
				const rtf = new Intl.RelativeTimeFormat(loc, { numeric: 'auto' });
				const formatted = rtf.format(0, 'day'); // "aujourd'hui"
				return formatted.charAt(0).toUpperCase() + formatted.slice(1);
			} catch (e) { return 'Aujourd\'hui'; }
		}
		
		if (msgDate.toDateString() === yesterday.toDateString()) {
			try {
				const rtf = new Intl.RelativeTimeFormat(loc, { numeric: 'auto' });
				const formatted = rtf.format(-1, 'day'); // "hier"
				return formatted.charAt(0).toUpperCase() + formatted.slice(1);
			} catch (e) { return 'Hier'; }
		}

		const diffTime = today.getTime() - msgDate.getTime();
		const diffDays = diffTime / (1000 * 3600 * 24);

		if (diffDays < 7) {
			try {
				const dtf = new Intl.DateTimeFormat(loc, { weekday: 'long' });
				const formatted = dtf.format(msgDate);
				return formatted.charAt(0).toUpperCase() + formatted.slice(1);
			} catch (e) { }
		}

		if (msgDate.getFullYear() === today.getFullYear()) {
			try {
				return new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long' }).format(msgDate);
			} catch (e) {}
		}

		try {
			return new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', year: 'numeric' }).format(msgDate);
		} catch (e) {}
		
		return msgDate.toLocaleDateString();
	}
</script>

<div class="flex h-full flex-col">
	{#if loadError}
			<div class="flex h-full flex-col items-center justify-center gap-3">
				<p class="text-sm" style="color: var(--color-muted-foreground);">{$_('APP$CONVERSATION_RESUME_ERROR')}</p>
				<button
					type="button"
					onclick={() => loadConversation(id)}
					class="interactive-primary rounded-lg px-4 py-2 text-sm font-medium"
				>
					{$_('BUTTON$REFRESH')}
				</button>
			</div>
		{:else if !conversation && loading}
			<div class="flex h-full items-center justify-center">
				<div
					class="h-8 w-8 animate-spin rounded-full border-2"
					style="border-color: var(--color-border); border-top-"
				></div>
			</div>
		{:else}
			{@const status = socket?.status ?? 'idle'}
			<div
				class="flex items-center justify-between border-b px-4 py-3"
				style="border-color: var(--color-border);"
			>
				<h1 class="min-w-0 truncate text-sm font-medium">
					{conversation?.title || $_('APP$CONVERSATION_FALLBACK_TITLE')}
				</h1>
				<div class="flex items-center gap-3">
					{#if conversation}
						<ModeSelector mode={conversation.mode} disabled={switchingMode} onchange={handleSwitchMode} />
						<OrchestrationSelector
							orchestration={conversation.orchestration}
							disabled={switchingOrchestration}
							onchange={handleSwitchOrchestration}
						/>
					{/if}
					{#if profiles.length > 0}
						<div class="w-40">
							<Select
								value={conversation?.llm_profile ?? ''}
								disabled={switchingProfile}
								onchange={handleSwitchProfile}
								options={profiles.map((p) => ({ value: p.name, label: p.name }))}
								ariaLabel={$_('APP$SWITCH_MODEL_TOOLTIP')}
							/>
						</div>
					{/if}
					<a
						href={conversationExportUrl(id)}
						download
						class="interactive-surface rounded-lg p-1.5"
						style="color: var(--color-muted-foreground);"
						aria-label={$_('BUTTON$EXPORT_CONVERSATION')}
						use:tooltip={$_('BUTTON$EXPORT_CONVERSATION')}
					>
						<Icon name="download" size={16} />
					</a>
				</div>
			</div>

			{@const items = buildRenderItems(socket?.events ?? historyEvents)}
			{@const groupedItems = groupRenderItems(items)}
			<div
				bind:this={scrollEl}
				onscroll={onScroll}
				class="flex-1 space-y-4 overflow-y-auto p-4"
				style="visibility: {scrollReady ? 'visible' : 'hidden'};"
			>
				{#each groupedItems as item, index (item.kind === 'action-group' ? item.id : item.event.id)}
					{@const prevItem = index > 0 ? groupedItems[index - 1] : null}
					{@const dateLabel = getDateLabel(item, prevItem, $locale)}
					{#if dateLabel}
						<div class="date-divider my-4 flex items-center justify-center">
							<span class="rounded-full px-3 py-1 text-xs font-medium bg-card border border-border text-muted-foreground shadow-sm">
								{dateLabel}
							</span>
						</div>
					{/if}
					{#if item.kind === 'action-group'}
						<ActionGroup actions={item.actions} conversationId={id} />
					{:else}
						<ConversationEvent {item} conversationId={id} />
					{/if}
				{/each}
				<!-- Explicit bug report: this used to also render a live preview
				bubble (socket.streamingDisplayText) whenever text arrived mid-turn,
				including the model's own lead-in text before a tool call ("Je vais
				vérifier le dossier...") -- since that text is never persisted as its
				own message (only the true final answer is), it looked like a real
				reply that then vanished the instant the next tool call started a
				fresh streaming round. Only a generic "working" indicator shows now,
				for the whole turn; the real answer appears once, already complete,
				via the normal event list above when its MessageEvent actually lands. -->
				{#if socket?.isThinking}
					<div class="flex gap-2.5">
						<div
							class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
							style="background-color: var(--color-primary); color: var(--color-primary-foreground);"
						>
							<Icon name="ruche" size={14} />
						</div>
						<div
							class="flex items-center gap-2 rounded-2xl rounded-tl-sm px-4 py-3 text-sm"
							style="background-color: var(--color-card); border: 1px solid var(--color-border); color: var(--color-muted-foreground);"
						>
							<span class="animate-pulse">{$_(thinkingWord)}</span>
						</div>
					</div>
				{:else if socket?.awaitingResponse || socket?.status === 'running'}
					<div class="flex gap-2.5">
						<div
							class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
							style="background-color: var(--color-primary); color: var(--color-primary-foreground);"
						>
							<Icon name="ruche" size={14} />
						</div>
						<div
							class="flex items-center gap-2 rounded-2xl rounded-tl-sm px-4 py-3 text-sm"
							style="background-color: var(--color-card); border: 1px solid var(--color-border); color: var(--color-muted-foreground);"
						>
							<span class="animate-pulse">{$_(thinkingWord)}</span>
							<span class="flex items-center gap-1">
								{#each [0, 1, 2] as dot (dot)}
									<span
										class="h-1.5 w-1.5 animate-bounce rounded-full"
										style="background-color: var(--color-muted-foreground); animation-delay: {dot * 120}ms;"
									></span>
								{/each}
							</span>
						</div>
					</div>
				{:else if status === 'waiting_for_confirmation'}
					{@const pending = latestPendingAction(socket?.events ?? historyEvents)}
					{@const review = pending ? reviewOfAction(socket?.events ?? historyEvents, pending.id) : null}
					{#if pending}
						<div class="flex gap-2.5">
							<div
								class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
								style="background-color: var(--color-primary); color: var(--color-primary-foreground);"
							>
								<Icon name="ruche" size={14} />
							</div>
							<div
								class="flex max-w-[85%] flex-col gap-2 rounded-2xl rounded-tl-sm border px-4 py-3"
								style="background-color: var(--color-card); border-"
							>
								<p class="text-xs font-medium" style="">
									{$_('CONVERSATION$PENDING_ACTION_TITLE')}
								</p>
								{#if review}
									<p class="text-sm" style="color: var(--color-muted-foreground);">
										{$_('REVIEW$ASKS_YOU')}{review.reason ? ` : ${review.reason}` : ''}
									</p>
								{/if}
								{#if actionThought(pending)}
									<p class="text-sm italic" style="color: var(--color-muted-foreground);">{actionThought(pending)}</p>
								{/if}
								<div class="flex items-start gap-2 text-xs font-mono" style="color: var(--color-foreground);">
									<span class="mt-0.5 shrink-0"><Icon name={iconForAction(pending)} size={14} /></span>
									<span class="min-w-0 break-words">{actionSummary(pending)}</span>
								</div>
								{#if actionDetails(pending).length > 0}
									<dl
										class="max-h-48 overflow-auto rounded-lg border p-2 text-xs"
										style="border-color: var(--color-border);"
									>
										{#each actionDetails(pending) as detail (detail.name)}
											<div class="break-words whitespace-pre-wrap">
												<dt class="inline font-medium">{detail.name} :</dt>
												<dd class="inline" style="color: var(--color-muted-foreground);">{detail.value}</dd>
											</div>
										{/each}
									</dl>
								{/if}
								<div class="flex flex-wrap gap-2">
									<button
										type="button"
										disabled={respondingConfirmation}
										onclick={() => handleConfirmation(true, pending.id)}
										class="interactive-primary rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
									>
										{$_('BUTTON$ACCEPT')}
									</button>
									{#if pending.can_always_allow}
										<button
											type="button"
											disabled={respondingConfirmation}
											onclick={() => handleConfirmation(true, pending.id, true)}
											class="interactive-surface rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
											style="border-color: var(--color-border); color: var(--color-foreground);"
										>
											{$_('BUTTON$ALWAYS_ALLOW')}
										</button>
									{/if}
									<button
										type="button"
										disabled={respondingConfirmation}
										onclick={() => handleConfirmation(false, pending.id)}
										class="interactive-surface rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
										style="border-color: var(--color-border); color: var(--color-foreground);"
									>
										{$_('BUTTON$REJECT')}
									</button>
								</div>
							</div>
						</div>
					{/if}
				{:else if status === 'waiting_for_answer'}
					{@const pending = latestPendingAction(socket?.events ?? historyEvents)}
					{@const question = pending ? pendingQuestion(pending) : null}
					{#if question}
						<div class="flex gap-2.5">
							<div
								class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
								style="background-color: var(--color-primary); color: var(--color-primary-foreground);"
							>
								<Icon name="ruche" size={14} />
							</div>
							<div
								class="flex max-w-[85%] flex-col gap-2.5 rounded-2xl rounded-tl-sm border px-4 py-3"
								style="background-color: var(--color-card); border-"
							>
								<p class="text-sm font-medium">{question.question}</p>
								<div class="flex flex-col gap-1.5">
									{#each question.options as option (option.label)}
										{@const selected = questionSelection.includes(option.label)}
										<button
											type="button"
											disabled={respondingQuestion}
											onclick={() =>
												question.multiSelect
													? toggleQuestionOption(option.label)
													: handleQuestionAnswer([option.label])}
											class="question-option flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left disabled:opacity-50"
											style="border-color: {selected
												? 'var(--color-primary)'
												: 'var(--color-border)'}; {selected
												? 'background-color: color-mix(in srgb, var(--color-primary) 10%, transparent);'
												: ''}"
										>
											<span class="text-sm font-medium">{option.label}</span>
											{#if option.description}
												<span class="text-xs" style="color: var(--color-muted-foreground);"
													>{option.description}</span
												>
											{/if}
										</button>
									{/each}
									{#if !showOtherInput}
										<button
											type="button"
											disabled={respondingQuestion}
											onclick={() => (showOtherInput = true)}
											class="question-option flex items-center gap-1.5 rounded-lg border px-3 py-2 text-left disabled:opacity-50"
											style="border-color: var(--color-border);"
										>
											<Icon name="plus" size={13} />
											<span class="text-sm font-medium">{$_('QUESTION$OTHER_OPTION')}</span>
										</button>
									{:else}
										<div class="flex flex-col gap-1.5">
											<div class="flex gap-1.5">
												<input
													type="text"
													bind:value={otherText}
													placeholder={$_('QUESTION$OTHER_PLACEHOLDER')}
													disabled={respondingQuestion}
													onkeydown={(e) => {
														if (e.key === 'Enter') {
															e.preventDefault();
															submitOtherAnswer(!!question.multiSelect);
														}
													}}
													class="flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
													style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
												/>
												<button
													type="button"
													disabled={respondingQuestion || !otherText.trim()}
													onclick={() => submitOtherAnswer(!!question.multiSelect)}
													class="interactive-primary rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
												>
													{$_('BUTTON$CONFIRM')}
												</button>
											</div>
										</div>
									{/if}
									{#each questionSelection.filter((s) => !question.options.some((o) => o.label === s)) as custom (custom)}
										<span
											class="flex w-fit items-center gap-1.5 rounded-full py-1 pr-2 pl-3 text-xs"
											style="background-color: color-mix(in srgb, var(--color-primary) 10%, transparent); "
										>
											{custom}
											<button
												type="button"
												onclick={() => toggleQuestionOption(custom)}
												aria-label={$_('APP$REMOVE')}
											>
												<Icon name="x" size={10} />
											</button>
										</span>
									{/each}
								</div>
								{#if question.multiSelect}
									<button
										type="button"
										disabled={respondingQuestion || questionSelection.length === 0}
										onclick={() => handleQuestionAnswer(questionSelection)}
										class="interactive-primary self-start rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
									>
										{$_('BUTTON$CONFIRM')}
									</button>
								{/if}
							</div>
						</div>
					{/if}
				{/if}
				{#if items.length === 0 && status !== 'running' && !socket?.awaitingResponse}
					<div class="flex h-full items-center justify-center">
						<p class="text-sm" style="color: var(--color-muted-foreground);">
							{$_('APP$CONVERSATION_EMPTY')}
						</p>
					</div>
				{/if}
				{#if conversationTodos && conversationTodos.length > 0 && (status === 'running' || conversationTodos.some((t) => t.status !== 'completed'))}
					<div class="pinned-todo-checklist">
						<div class="pinned-todo-checklist-header">
							<Icon name="list-checks" size={13} />
							<span>{conversationTodos.filter((t) => t.status === 'completed').length}/{conversationTodos.length}</span>
						</div>
						<ul>
							{#each conversationTodos as todo, i (i)}
								<li>
									{#if todo.status === 'completed'}
										<Icon name="check" size={13} class="pinned-todo-icon-done" />
									{:else if todo.status === 'in_progress'}
										<Icon
											name="loader"
											size={13}
											class="pinned-todo-icon-active {status === 'running' ? 'animate-spin' : ''}"
										/>
									{:else}
										<span class="pinned-todo-pending-dot"></span>
									{/if}
									<span class={todo.status === 'completed' ? 'pinned-todo-done-text' : ''}>{todo.content}</span>
								</li>
							{/each}
						</ul>
					</div>
				{/if}
			</div>

			<form
				onsubmit={handleSend}
				class="flex flex-col gap-2 border-t p-3"
				style="border-color: var(--color-border);"
			>
				{#if pendingImages.length > 0 || pendingFiles.length > 0}
					<div class="flex flex-wrap gap-1.5">
						{#each pendingImages as img, i (i)}
							<span
								class="flex items-center gap-1.5 rounded-full py-1 pr-2 pl-1 text-xs"
								style="background-color: var(--color-card); border: 1px solid var(--color-border);"
							>
								<Icon name="image" size={12} />
								{img.name}
								<button type="button" onclick={() => removePendingImage(i)} aria-label={$_('APP$REMOVE')}>
									<Icon name="x" size={10} />
								</button>
							</span>
						{/each}
						{#each pendingFiles as file, i (i)}
							<span
								class="flex items-center gap-1.5 rounded-full py-1 pr-2 pl-1 text-xs"
								style="background-color: var(--color-card); border: 1px solid var(--color-border);"
							>
								<Icon name="file" size={12} />
								{file.name}
								<button type="button" onclick={() => removePendingFile(i)} aria-label={$_('APP$REMOVE')}>
									<Icon name="x" size={10} />
								</button>
							</span>
						{/each}
					</div>
				{/if}
				<div class="flex items-end gap-2">
					<input bind:this={fileInputEl} type="file" multiple class="hidden" onchange={onFilesPicked} />
					<button
						type="button"
						onclick={() => fileInputEl?.click()}
						class="interactive-surface flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
						style="color: var(--color-muted-foreground);"
						aria-label={$_('APP$ATTACH_FILE')}
						use:tooltip={$_('APP$ATTACH_FILE')}
					>
						<Icon name="paperclip" size={16} />
					</button>
					<button
						type="button"
						onclick={() => (showDrawModal = true)}
						class="interactive-surface flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
						style="color: var(--color-muted-foreground);"
						aria-label={$_('DRAW$TITLE')}
						use:tooltip={$_('DRAW$TITLE')}
					>
						<Icon name="palette" size={16} />
					</button>
					<textarea
						bind:this={textareaEl}
						bind:value={draft}
						rows="1"
						placeholder={$_('CHAT_INTERFACE$INPUT_PLACEHOLDER')}
						class="max-h-52 min-h-[52px] flex-1 resize-none rounded-xl border px-3 py-3 text-sm outline-none"
						style="border-color: var(--color-border); background-color: var(--color-card); color: var(--color-foreground);"
						oninput={autoGrowTextarea}
						onpaste={handlePaste}
						onkeydown={(e) => {
							if (e.key === 'Enter' && !e.shiftKey) {
								e.preventDefault();
								handleSend(e);
							}
						}}
					></textarea>
					{#if voiceSupported}
						<button
							type="button"
							onclick={toggleDictation}
							disabled={dictation.transcribing}
							class="interactive-surface flex h-10 w-10 shrink-0 items-center justify-center rounded-xl disabled:opacity-60"
							style="color: {dictation.listening || dictation.transcribing
								? 'var(--color-primary)'
								: 'var(--color-muted-foreground)'};"
							aria-pressed={dictation.listening}
							aria-label={$_('APP$VOICE_DICTATION')}
							use:tooltip={dictation.transcribing
								? $_('APP$VOICE_DICTATION_TRANSCRIBING')
								: dictation.listening
									? $_('APP$VOICE_DICTATION_LISTENING')
									: $_('APP$VOICE_DICTATION')}
						>
							<Icon name={dictation.transcribing ? 'loader' : 'mic'} size={16} class={dictation.transcribing ? 'animate-spin' : ''} />
						</button>
					{/if}
					{#if status === 'running'}
						<button
							type="button"
							disabled={stopping}
							onclick={handleStop}
							class="stop-button flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white disabled:opacity-60"
							aria-label={$_('BUTTON$STOP')}
							use:tooltip={$_('BUTTON$STOP')}
						>
							<Icon name="stop" size={14} />
						</button>
					{:else}
						<button
							type="submit"
							disabled={attaching ||
								!socket ||
								(!draft.trim() && pendingImages.length === 0 && pendingFiles.length === 0)}
							class="interactive-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-xl disabled:opacity-40"
							aria-label={$_('CHAT_INTERFACE$TOOLTIP_SEND_MESSAGE')}
						>
							<Icon name="send" size={16} />
						</button>
					{/if}
				</div>
			</form>
	{/if}
</div>

<DrawModal bind:open={showDrawModal} onAdd={(file) => (pendingImages = [...pendingImages, file])} />

<style>
	/* Deliberately its own class, not .interactive-surface's generic
	   neutral-tinted hover -- explicit request that a clickable choice card
	   light up in the theme's actual accent color on hover, not a plain
	   gray tint. */
	.question-option:hover {
		background-color: color-mix(in srgb, var(--color-primary) 10%, transparent);
	}
	.question-option:active {
		background-color: color-mix(in srgb, var(--color-primary) 16%, transparent);
	}

	/* Live checklist reflecting the most recent update_todo_list call across
	   the WHOLE conversation (not just the current turn's own action group)
	   -- explicit request: "la to do revient en cours de discussion un peu
	   comme toi tu fais". Rendered as the last item inside the scrolling
	   message list (moves with history, same as any other message) rather
	   than pinned outside it -- an earlier pinned-outside-scroll version was
	   tried and explicitly rejected as feeling "figé" while scrolling
	   through older messages. */
	.pinned-todo-checklist {
		max-width: 24rem;
		margin: 0 0.75rem;
		padding: 0.6em 0.75em;
		border-radius: 0.6em;
		background-color: color-mix(in srgb, var(--color-foreground) 4%, transparent);
		border: 1px solid var(--color-border);
		font-size: 0.8rem;
	}
	.pinned-todo-checklist-header {
		display: flex;
		align-items: center;
		gap: 0.4em;
		margin-bottom: 0.35em;
		color: var(--color-muted-foreground);
		font-weight: 600;
	}
	.pinned-todo-checklist ul {
		display: flex;
		flex-direction: column;
		gap: 0.3em;
		list-style: none;
	}
	.pinned-todo-checklist li {
		display: flex;
		align-items: flex-start;
		gap: 0.45em;
		color: var(--color-foreground);
	}
	.pinned-todo-checklist li :global(svg) {
		flex-shrink: 0;
		margin-top: 0.15em;
		color: var(--color-muted-foreground);
	}
	.pinned-todo-checklist li :global(.pinned-todo-icon-done) {
		}
	.pinned-todo-checklist li :global(.pinned-todo-icon-active) {
		color: var(--color-foreground);
	}
	.pinned-todo-pending-dot {
		flex-shrink: 0;
		width: 0.7em;
		height: 0.7em;
		margin: 0.25em 0.05em;
		border-radius: 50%;
		border: 1.5px solid var(--color-muted-foreground);
	}
	.pinned-todo-done-text {
		color: var(--color-muted-foreground);
		text-decoration: line-through;
	}
</style>
