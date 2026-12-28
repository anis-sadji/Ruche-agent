// Minimal ambient types for the Web Speech API (SpeechRecognition) -- not
// part of TypeScript's standard DOM lib, only implemented by Chromium
// browsers (as the prefixed `webkitSpeechRecognition`) as of writing.
// Declared here rather than pulling in a whole @types package for a
// handful of fields this app actually touches.
interface SpeechRecognitionResultLike {
	readonly [index: number]: { transcript: string };
	readonly isFinal: boolean;
}
interface SpeechRecognitionEventLike extends Event {
	readonly resultIndex: number;
	readonly results: { readonly length: number; [index: number]: SpeechRecognitionResultLike };
}
interface SpeechRecognitionLike extends EventTarget {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	start(): void;
	stop(): void;
	onresult: ((event: SpeechRecognitionEventLike) => void) | null;
	onerror: ((event: Event) => void) | null;
	onend: (() => void) | null;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
	if (typeof window === 'undefined') return null;
	const w = window as unknown as {
		SpeechRecognition?: new () => SpeechRecognitionLike;
		webkitSpeechRecognition?: new () => SpeechRecognitionLike;
	};
	return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isVoiceDictationSupported(): boolean {
	return getSpeechRecognitionCtor() !== null;
}

// Maps this app's own locale codes (svelte-i18n, e.g. "fr", "en", "zh-CN")
// to a BCP-47 tag the browser's recognizer expects -- a bare "fr"/"en"
// still mostly works, but the region-qualified form recognizes noticeably
// better in practice for the languages this app ships translations for.
const LOCALE_TO_SPEECH_LANG: Record<string, string> = {
	fr: 'fr-FR',
	en: 'en-US',
	es: 'es-ES',
	de: 'de-DE',
	it: 'it-IT',
	pt: 'pt-PT',
	ja: 'ja-JP',
	'ko-KR': 'ko-KR',
	ar: 'ar-SA',
	tr: 'tr-TR',
	uk: 'uk-UA',
	no: 'nb-NO',
	ca: 'ca-ES',
	'zh-CN': 'zh-CN',
	'zh-TW': 'zh-TW'
};

// The offline Whisper fallback (backend-node/voice/routes.ts) takes a plain
// language name, not a BCP-47 tag -- this is what @huggingface/transformers'
// underlying whisper.cpp-style pipeline expects (verified live: 'french',
// not 'fr' or 'fr-FR'). Left unmapped locales fall back to Whisper's own
// auto-detection (omitting the option entirely) rather than guessing wrong.
const LOCALE_TO_WHISPER_LANGUAGE: Record<string, string> = {
	fr: 'french',
	en: 'english',
	es: 'spanish',
	de: 'german',
	it: 'italian',
	pt: 'portuguese',
	ja: 'japanese',
	'ko-KR': 'korean',
	ar: 'arabic',
	tr: 'turkish',
	uk: 'ukrainian',
	no: 'norwegian',
	ca: 'catalan',
	'zh-CN': 'chinese',
	'zh-TW': 'chinese'
};

// First MediaRecorder MIME type the running browser actually supports, in
// preference order -- Chrome/Edge offer opus-in-webm, Safari only speaks
// mp4/aac. The backend transcodes whatever comes in via ffmpeg regardless,
// so this only needs to be something the browser can actually record.
function pickRecorderMimeType(): string | undefined {
	if (typeof MediaRecorder === 'undefined') return undefined;
	const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
	return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

// Owns one live dictation session. `transcript` accumulates finalized
// speech; `interim` is the recognizer's current in-progress guess for the
// phrase it hasn't committed to yet (replaced whole on every event, not
// appended -- that's how the browser API itself reports it). A caller
// renders `baseText + transcript + interim` as the live textarea value;
// this class never touches the textarea directly, so it works the same way
// whether it's backing a fresh prompt box or an existing draft.
export class VoiceDictation {
	listening = $state(false);
	transcript = $state('');
	interim = $state('');
	// True only during the offline path's upload+inference round-trip after
	// the person has already clicked stop -- there's no live interim text in
	// that mode (unlike the streaming online recognizer), so the UI needs its
	// own signal that a transcript is still coming rather than looking like
	// dictation silently produced nothing.
	transcribing = $state(false);
	// Was silently swallowed before -- a permission denial (the single most
	// likely real-world failure: mic blocked for this origin, no mic
	// device, etc.) produced no visible sign at all beyond the button
	// flicking back off, which reads as "I clicked it and nothing
	// happened." Callers should surface this (a toast, etc.) instead of
	// leaving it as a silent no-op.
	error = $state<string | null>(null);

	#recognition: SpeechRecognitionLike | null = null;
	#locale = 'en';
	// True only once stop() is actually called by the person -- verified
	// live that the recognizer ends itself after roughly one sentence even
	// with continuous=true (a known Web Speech API quirk, not this app's
	// bug: "clicking the mic worked, but it turned itself off at the end of
	// the phrase"). onend restarts a fresh recognition automatically unless
	// this flag says the person meant to stop, which is what actually makes
	// it feel like one continuous dictation instead of one sentence.
	#userStopped = true;
	// Bumped on every start()/stop() -- recognition.stop() is asynchronous
	// (its onend fires later, not immediately), so calling stop() then
	// start() right after (exactly what start() itself does, to clear any
	// previous session first) leaves the OLD instance's onend still pending.
	// By the time it fires, #userStopped has already been reset to false by
	// the new start() call, so without this guard the stale callback reads
	// that as "should auto-restart" and spins up a second, competing
	// recognition instance behind the new one's back -- verified live this
	// was real, not theoretical: it's what made the mic look like it needed
	// permission every time and then stopped responding to clicks at all.
	// Each closure captures the generation it was created for and checks it
	// against the current one before acting.
	#generation = 0;
	// Chrome's SpeechRecognition has no on-device engine -- it streams audio
	// to Google's servers and errors with "network" if that's unreachable
	// (corporate proxy, offline machine, DNS block, etc). That error was
	// previously NOT in the fatal list below, so onend's auto-restart kicked
	// in immediately, which itself instantly re-errored -- a silent infinite
	// restart loop with zero visible sign anything was wrong (looked exactly
	// like "I click the mic and nothing happens"). This counter catches that
	// pattern generically: any run of restarts that never once produced a
	// result is a stuck loop, not routine mid-dictation noise, regardless of
	// which specific error code caused it.
	#restartsSinceLastResult = 0;

	// Offline fallback state -- entered when the online recognizer reports
	// 'network' (verified live as Chrome's actual behavior with no route to
	// Google's speech backend, not a bug). Recording swaps from
	// SpeechRecognition to a plain MediaRecorder capture. Whisper has no
	// true streaming mode, but re-transcribing the growing clip every few
	// seconds while still recording (into `interim`, exactly like the online
	// path's live partial text) reads as real-time dictation even though
	// each pass is really a fresh one-shot transcription of everything
	// captured so far -- explicit request, since silence until stop() felt
	// broken by comparison with the online experience.
	#offlineMode = false;
	#mediaRecorder: MediaRecorder | null = null;
	#mediaStream: MediaStream | null = null;
	#audioChunks: Blob[] = [];
	#interimTimer: ReturnType<typeof setInterval> | null = null;
	// Guards against a slow transcription pass (whisper-base on CPU can take
	// longer than the interval below) piling up a second overlapping request
	// before the first one's even back.
	#interimInFlight = false;

	start(locale: string): boolean {
		if (!getSpeechRecognitionCtor()) {
			this.error = 'unsupported';
			return false;
		}
		this.stop();
		this.#locale = locale;
		this.#userStopped = false;
		this.transcript = '';
		this.interim = '';
		this.error = null;
		this.transcribing = false;
		this.#restartsSinceLastResult = 0;
		this.#startRecognition();
		return true;
	}

	#startRecognition() {
		const Ctor = getSpeechRecognitionCtor();
		if (!Ctor) return;
		const generation = ++this.#generation;
		const recognition = new Ctor();
		recognition.lang = LOCALE_TO_SPEECH_LANG[this.#locale] ?? 'en-US';
		recognition.continuous = true;
		recognition.interimResults = true;
		recognition.onresult = (event) => {
			if (generation !== this.#generation) return;
			this.#restartsSinceLastResult = 0;
			let interimText = '';
			for (let i = event.resultIndex; i < event.results.length; i++) {
				const result = event.results[i];
				if (result.isFinal) this.transcript += `${result[0].transcript} `;
				else interimText += result[0].transcript;
			}
			this.interim = interimText;
		};
		recognition.onerror = (event) => {
			if (generation !== this.#generation) return;
			const error = (event as unknown as { error?: string }).error;
			// 'network' specifically means "no route to Google's speech
			// backend" (verified live), not "something is broken" -- that's
			// recoverable by switching to the local Whisper fallback instead
			// of just failing outright, so it's handled separately from the
			// other three, which really are dead ends (retrying asks for
			// something that isn't going to change: permission denied, no
			// microphone, or the recognition service itself refusing).
			if (error === 'network') {
				this.#userStopped = true;
				this.#recognition = null;
				this.#startOfflineRecording();
				return;
			}
			if (error === 'not-allowed' || error === 'audio-capture' || error === 'service-not-allowed') {
				this.#userStopped = true;
				this.error = error;
			}
		};
		recognition.onend = () => {
			if (generation !== this.#generation) return;
			if (this.#userStopped) {
				this.listening = false;
				this.#recognition = null;
				return;
			}
			this.#restartsSinceLastResult++;
			// Belt-and-suspenders for any failure mode that doesn't surface
			// through onerror at all (some browsers fire onend directly with
			// no error event on certain failures) -- five silent restarts in a
			// row with not one transcript word means it's stuck, not just a
			// quiet moment.
			if (this.#restartsSinceLastResult >= 5) {
				this.#userStopped = true;
				this.listening = false;
				this.#recognition = null;
				this.error = 'generic';
				return;
			}
			this.#startRecognition();
		};
		recognition.start();
		this.#recognition = recognition;
		this.listening = true;
	}

	// Requests the mic directly (bypassing the browser's speech-recognition
	// service entirely) and records raw audio locally. Async because
	// getUserMedia is itself a promise (a permission prompt on first use) --
	// generation is captured up front and re-checked after the await so a
	// stop() that lands while that prompt is still pending doesn't leave a
	// dangling recorder no one will ever stop.
	async #startOfflineRecording() {
		const generation = ++this.#generation;
		this.#offlineMode = true;
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (generation !== this.#generation) {
				stream.getTracks().forEach((track) => track.stop());
				return;
			}
			const mimeType = pickRecorderMimeType();
			const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
			this.#audioChunks = [];
			recorder.ondataavailable = (event) => {
				if (event.data.size > 0) this.#audioChunks.push(event.data);
				// Fires once per requestData() call below (a growing-clip
				// snapshot), plus once more from recorder.stop() itself on the
				// way out -- #stopOfflineRecording clears the timer and does
				// its own final pass before that last one could double-fire
				// this, but the generation check makes it harmless either way.
				this.#transcribeInterim(recorder, generation);
			};
			recorder.start();
			this.#mediaRecorder = recorder;
			this.#mediaStream = stream;
			this.error = null;
			this.listening = true;
			// requestData() flushes the buffered-so-far audio out through
			// ondataavailable above without stopping the recording -- doesn't
			// fire on its own otherwise (no timeslice was passed to start()).
			// Each pass re-transcribes the WHOLE clip from scratch (see
			// #transcribeInterim), and re-decoding a longer clip can shift how
			// Whisper reads the earlier words too, not just add new ones --
			// too short an interval means the visible text keeps rewriting
			// itself before anyone can read it (user-reported, verified: "it
			// writes a sentence then changes it 3 times"). 4.5s: still feels
			// live, but noticeably calmer than every 3s.
			this.#interimTimer = setInterval(() => recorder.requestData(), 4500);
		} catch {
			// No mic, permission denied, or no MediaDevices support at all --
			// same user-facing message as the online path's equivalent
			// failures, since from their perspective it's the same problem
			// ("the mic button doesn't work").
			this.#offlineMode = false;
			this.listening = false;
			this.error = 'audio-capture';
		}
	}

	// Shared by both the periodic interim pass and the final one on stop() --
	// just the HTTP round-trip, no state writes, so each caller decides what
	// to do with the result (interim vs. final) and whether a failure here
	// is even worth surfacing (a dropped interim update isn't, a dropped
	// final one is). Same model for both, deliberately -- see
	// voice/routes.ts's getTranscriber doc comment: a faster model for the
	// interim pass was tried and reverted, its wording was visibly less
	// stable pass-to-pass on the same growing clip (user-reported, verified:
	// "it writes a sentence then changes it 3 times").
	async #transcribeBlob(blob: Blob): Promise<string> {
		const formData = new FormData();
		formData.append('audio', blob, 'dictation.webm');
		const language = LOCALE_TO_WHISPER_LANGUAGE[this.#locale];
		if (language) formData.append('language', language);
		const res = await fetch('/api/voice/transcribe', { method: 'POST', body: formData });
		if (!res.ok) throw new Error('transcription request failed');
		const data = (await res.json()) as { text?: string };
		return data.text ?? '';
	}

	// Fires on every ondataavailable while still recording -- re-transcribes
	// everything captured so far and shows it as `interim`, the same field
	// (and the same "not final yet" meaning) the online path uses for its
	// own live partial text. A failure here just means no gains between the
	// LAST successful pass and the final one on stop(), not worth an error
	// toast for.
	async #transcribeInterim(recorder: MediaRecorder, generation: number) {
		if (this.#interimInFlight || generation !== this.#generation || this.#audioChunks.length === 0) return;
		this.#interimInFlight = true;
		try {
			const blob = new Blob(this.#audioChunks, { type: recorder.mimeType || 'audio/webm' });
			const text = await this.#transcribeBlob(blob);
			if (generation === this.#generation) this.interim = text;
		} catch {
			// Silent -- see doc comment above.
		} finally {
			this.#interimInFlight = false;
		}
	}

	// Stops the recorder, uploads everything captured to the local Whisper
	// endpoint one last time, and moves the result from `interim` into the
	// final `transcript`.
	#stopOfflineRecording() {
		const generation = this.#generation;
		const recorder = this.#mediaRecorder;
		const stream = this.#mediaStream;
		this.#mediaRecorder = null;
		this.#mediaStream = null;
		this.#offlineMode = false;
		this.listening = false;
		if (this.#interimTimer) {
			clearInterval(this.#interimTimer);
			this.#interimTimer = null;
		}
		if (!recorder || recorder.state === 'inactive') {
			stream?.getTracks().forEach((track) => track.stop());
			return;
		}
		recorder.onstop = () => {
			stream?.getTracks().forEach((track) => track.stop());
			const blob = new Blob(this.#audioChunks, { type: recorder.mimeType || 'audio/webm' });
			this.#audioChunks = [];
			this.#transcribeFinal(blob, generation);
		};
		recorder.stop();
	}

	// `generation` pins this call to the recording session that produced
	// `blob` -- if the person has already started a NEW dictation by the
	// time this (multi-second: upload + model inference) round-trip
	// resolves, its result belongs to a session that's no longer on screen
	// and must not clobber whatever the new one has produced since.
	async #transcribeFinal(blob: Blob, generation: number) {
		if (blob.size === 0) return;
		this.transcribing = true;
		try {
			const text = await this.#transcribeBlob(blob);
			if (generation === this.#generation) {
				this.transcript = text;
				this.interim = '';
			}
		} catch {
			if (generation === this.#generation) this.error = 'offline-failed';
		} finally {
			if (generation === this.#generation) this.transcribing = false;
		}
	}

	stop() {
		this.#userStopped = true;
		this.#generation++;
		if (this.#offlineMode) {
			this.#stopOfflineRecording();
			return;
		}
		this.#recognition?.stop();
		this.#recognition = null;
		this.listening = false;
	}
}
