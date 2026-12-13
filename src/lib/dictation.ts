export type SpeechRecognitionEventLike = {
  resultIndex?: number;
  results: ArrayLike<{
    isFinal?: boolean;
    0?: { transcript?: string };
  }>;
};

export type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  onstart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export type MicPhase = "idle" | "starting" | "listening" | "stopping";

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  return (
    (w.SpeechRecognition as SpeechRecognitionCtor | undefined) ||
    (w.webkitSpeechRecognition as SpeechRecognitionCtor | undefined) ||
    null
  );
}

export function setIOSAudioSession(
  mode: "playback" | "play-and-record" | "auto",
) {
  try {
    const nav = navigator as unknown as {
      audioSession?: { type: string };
    };
    if (nav.audioSession && nav.audioSession.type !== mode) {
      nav.audioSession.type = mode;
    }
  } catch {
    // Ignore on browsers without Safari AudioSession API.
  }
}

export function extractSpeechTranscript(
  event: SpeechRecognitionEventLike,
): string {
  const parts: string[] = [];
  for (let i = 0; i < event.results.length; i++) {
    const piece = event.results[i]?.[0]?.transcript?.trim();
    if (!piece) continue;
    const soFar = parts.join(" ");
    if (
      soFar &&
      piece.toLowerCase().startsWith(soFar.toLowerCase())
    ) {
      parts.length = 0;
    }
    parts.push(piece);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function micErrorMessage(code: string): string {
  if (code === "not-allowed" || code === "service-not-allowed") {
    return "Microphone or Speech Recognition permission is blocked. Allow microphone in Safari settings, or tap the text box below and use your iPhone keyboard 🎙 Dictation.";
  }
  if (code === "audio-capture") {
    return "No microphone was detected or another app is using it. Try again or use your keyboard 🎙 Dictation.";
  }
  if (code === "no-speech") {
    return "No speech was heard. Speak closer to the mic, or tap the text box and use your keyboard 🎙 Dictation.";
  }
  if (code === "network") {
    return "Speech recognition needs an active connection. Check your network or use your keyboard 🎙 Dictation.";
  }
  return "In-app dictation could not capture speech. Tap again or use your keyboard 🎙 Dictation.";
}

type ControllerCallbacks = {
  onPhase: (phase: MicPhase) => void;
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
};

export class DictationController {
  private readonly getCtor: () => SpeechRecognitionCtor | null;
  private readonly callbacks: ControllerCallbacks;
  private active: SpeechRecognitionLike | null = null;
  private generation = 0;
  private phase: MicPhase = "idle";
  private startWatchdog: ReturnType<typeof setTimeout> | null = null;
  private stopWatchdog: ReturnType<typeof setTimeout> | null = null;

  constructor(
    callbacks: ControllerCallbacks,
    getCtor: () => SpeechRecognitionCtor | null = getSpeechRecognitionCtor,
  ) {
    this.callbacks = callbacks;
    this.getCtor = getCtor;
  }

  getPhase(): MicPhase {
    return this.phase;
  }

  private setPhase(next: MicPhase) {
    this.phase = next;
    this.callbacks.onPhase(next);
  }

  private clearWatchdogs() {
    if (this.startWatchdog !== null) {
      clearTimeout(this.startWatchdog);
      this.startWatchdog = null;
    }
    if (this.stopWatchdog !== null) {
      clearTimeout(this.stopWatchdog);
      this.stopWatchdog = null;
    }
  }

  /**
   * Starts a fresh recognition session synchronously (required for iOS Safari user gesture).
   */
  start(lang = "en-US"): boolean {
    const Ctor = this.getCtor();
    if (!Ctor) {
      this.callbacks.onError(
        "In-app mic is not supported in this browser. Tap the text box and use your keyboard Dictation (🎙).",
      );
      return false;
    }

    // If an old session is still hanging around, detach it quietly before starting fresh.
    if (this.active) {
      this.forceDetachActive(false);
    }

    const gen = ++this.generation;
    this.clearWatchdogs();
    this.callbacks.onError("");

    let recognition: SpeechRecognitionLike;
    try {
      recognition = new Ctor();
    } catch {
      this.setPhase("idle");
      this.callbacks.onError(
        "Could not initialize microphone. Tap the text box to use your keyboard Dictation (🎙).",
      );
      return false;
    }

    recognition.lang = lang;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      if (this.generation !== gen) return;
      if (this.startWatchdog !== null) {
        clearTimeout(this.startWatchdog);
        this.startWatchdog = null;
      }
      if (this.phase === "starting") {
        this.setPhase("listening");
      }
    };

    recognition.onspeechstart = () => {
      if (this.generation !== gen) return;
      if (this.startWatchdog !== null) {
        clearTimeout(this.startWatchdog);
        this.startWatchdog = null;
      }
      if (this.phase === "starting") {
        this.setPhase("listening");
      }
    };

    recognition.onresult = (event) => {
      if (this.generation !== gen) return;
      if (this.startWatchdog !== null) {
        clearTimeout(this.startWatchdog);
        this.startWatchdog = null;
      }
      if (this.phase === "starting") {
        this.setPhase("listening");
      }
      const transcript = extractSpeechTranscript(event);
      if (transcript) {
        this.callbacks.onTranscript(transcript);
      }
    };

    recognition.onerror = (event) => {
      if (this.active === recognition) {
        this.active = null;
      }
      if (this.generation !== gen) {
        this.clearWatchdogs();
        if (this.phase !== "idle") this.setPhase("idle");
        return;
      }
      this.clearWatchdogs();
      this.setPhase("idle");
      const code = event.error || "";
      if (code && code !== "aborted") {
        this.callbacks.onError(micErrorMessage(code));
      }
    };

    recognition.onend = () => {
      if (this.active === recognition) {
        this.active = null;
      }
      this.clearWatchdogs();
      if (this.generation === gen || this.phase === "stopping") {
        this.setPhase("idle");
      }
    };

    this.active = recognition;
    this.setPhase("starting");

    try {
      recognition.start();
    } catch {
      this.active = null;
      this.clearWatchdogs();
      this.setPhase("idle");
      this.callbacks.onError(
        "Could not start in-app mic. Tap again or use your keyboard Dictation (🎙).",
      );
      return false;
    }

    // Watchdog: if iOS Safari never fires onstart/onresult/onerror/onend, recover instead of hanging.
    this.startWatchdog = setTimeout(() => {
      if (this.generation === gen && this.phase === "starting") {
        this.cancel();
        this.callbacks.onError(
          "Microphone did not respond. Tap Speak again or tap the text box to use your keyboard 🎙 Dictation.",
        );
      }
    }, 3500);

    return true;
  }

  /**
   * Stops listening while keeping onresult alive so Safari can flush the final transcript.
   */
  finish() {
    const rec = this.active;
    if (!rec) {
      this.clearWatchdogs();
      this.setPhase("idle");
      return;
    }
    if (this.startWatchdog !== null) {
      clearTimeout(this.startWatchdog);
      this.startWatchdog = null;
    }
    const gen = this.generation;
    this.setPhase("stopping");
    try {
      rec.stop();
    } catch {
      this.forceDetachActive(true);
      return;
    }
    this.stopWatchdog = setTimeout(() => {
      if (this.generation === gen && this.phase === "stopping") {
        this.forceDetachActive(true);
      }
    }, 1500);
  }

  /**
   * Cancels the current session gracefully (used on Clear, line change, or focusing keyboard dictation).
   * Increments generation so late results are ignored, and calls stop() rather than abort() so iOS
   * WebKit's SFSpeechRecognizer tears down cleanly and allows immediate subsequent attempts.
   */
  cancel() {
    this.generation++;
    this.clearWatchdogs();
    const rec = this.active;
    if (!rec) {
      this.setPhase("idle");
      return;
    }
    // Keep onend wired so we know when native teardown finishes; detach onresult/onerror.
    rec.onstart = null;
    rec.onspeechstart = null;
    rec.onresult = null;
    rec.onerror = null;
    this.setPhase("stopping");
    try {
      rec.stop();
    } catch {
      this.active = null;
      this.setPhase("idle");
      return;
    }
    this.stopWatchdog = setTimeout(() => {
      if (this.active === rec) {
        this.active = null;
      }
      if (this.phase === "stopping") {
        this.setPhase("idle");
      }
    }, 600);
  }

  /**
   * Hard cleanup on component unmount.
   */
  dispose() {
    this.generation++;
    this.clearWatchdogs();
    this.forceDetachActive(false);
  }

  private forceDetachActive(emitIdle: boolean) {
    const rec = this.active;
    this.active = null;
    if (rec) {
      rec.onstart = null;
      rec.onspeechstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        try {
          rec.abort?.();
        } catch {
          /* ignore */
        }
      }
    }
    if (emitIdle) this.setPhase("idle");
  }
}
