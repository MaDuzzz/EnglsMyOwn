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

export type MicPhase =
  | "idle"
  | "starting"
  | "listening"
  | "stopping"
  | "transcribing";

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  return (
    (w.SpeechRecognition as SpeechRecognitionCtor | undefined) ||
    (w.webkitSpeechRecognition as SpeechRecognitionCtor | undefined) ||
    null
  );
}

export function supportsAudioRecording(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined"
  );
}

export function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported)
    return "";
  const isApple =
    typeof navigator !== "undefined" &&
    /iPad|iPhone|iPod|Macintosh/i.test(navigator.userAgent) &&
    !/Chrome|CriOS|FxiOS|Edg/i.test(navigator.userAgent);
  const candidates = isApple
    ? ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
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
    if (soFar && piece.toLowerCase().startsWith(soFar.toLowerCase())) {
      parts.length = 0;
    }
    parts.push(piece);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function micErrorMessage(code: string): string {
  if (code === "not-allowed" || code === "service-not-allowed") {
    return "Microphone permission is blocked. Allow microphone in Safari settings, or tap the text box below and use your iPhone keyboard 🎙 Dictation.";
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

/**
 * Browser Web Speech API fallback (used in local dev preview or if server transcription is unavailable).
 * Includes a silent-hang watchdog for iOS Safari's AVAudioSession quirk.
 */
export class DictationController {
  private readonly getCtor: () => SpeechRecognitionCtor | null;
  private readonly callbacks: ControllerCallbacks;
  private active: SpeechRecognitionLike | null = null;
  private generation = 0;
  private phase: MicPhase = "idle";
  private receivedResult = false;
  private startWatchdog: ReturnType<typeof setTimeout> | null = null;
  private listenWatchdog: ReturnType<typeof setTimeout> | null = null;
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
    if (this.listenWatchdog !== null) {
      clearTimeout(this.listenWatchdog);
      this.listenWatchdog = null;
    }
    if (this.stopWatchdog !== null) {
      clearTimeout(this.stopWatchdog);
      this.stopWatchdog = null;
    }
  }

  start(lang = "en-US"): boolean {
    const Ctor = this.getCtor();
    if (!Ctor) {
      this.callbacks.onError(
        "In-app mic is not supported in this browser. Tap the text box and use your keyboard Dictation (🎙).",
      );
      return false;
    }

    if (this.active) {
      this.forceDetachActive(false);
    }

    const gen = ++this.generation;
    this.receivedResult = false;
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
      // iOS Safari silent-hang watchdog: if listening for 7s with zero results, abort cleanly.
      if (this.listenWatchdog !== null) clearTimeout(this.listenWatchdog);
      this.listenWatchdog = setTimeout(() => {
        if (
          this.generation === gen &&
          this.phase === "listening" &&
          !this.receivedResult
        ) {
          this.forceDetachActive(true);
          this.callbacks.onError(
            "Safari stopped sending microphone audio. Tap Speak again or tap the text box to use your keyboard 🎙 Dictation.",
          );
        }
      }, 7000);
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
      this.receivedResult = true;
      if (this.startWatchdog !== null) {
        clearTimeout(this.startWatchdog);
        this.startWatchdog = null;
      }
      if (this.listenWatchdog !== null) {
        clearTimeout(this.listenWatchdog);
        this.listenWatchdog = null;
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
    if (this.listenWatchdog !== null) {
      clearTimeout(this.listenWatchdog);
      this.listenWatchdog = null;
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

  cancel() {
    this.generation++;
    this.clearWatchdogs();
    const rec = this.active;
    if (!rec) {
      this.setPhase("idle");
      return;
    }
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
        rec.abort?.();
      } catch {
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      }
    }
    if (emitIdle) this.setPhase("idle");
  }
}

export type RecorderCallbacks = {
  onPhase: (phase: MicPhase) => void;
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
  onLevel?: (level: number) => void;
  onElapsed?: (seconds: number) => void;
};

export type TranscribeFn = (blob: Blob, mimeType: string) => Promise<string>;

export class TranscribeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscribeUnavailableError";
  }
}

/**
 * iOS-proof MediaRecorder dictation controller backed by Cloudflare Workers AI Whisper.
 * Bypasses WebKit's broken webkitSpeechRecognition AVAudioSession lockup so Attempt 1, 2, 3...
 * work identically every single time on iPhone Safari, Home Screen PWA, and desktop.
 */
export class AudioDictationRecorder {
  private readonly callbacks: RecorderCallbacks;
  private readonly transcribe: TranscribeFn;
  private readonly maxDurationMs: number;
  private generation = 0;
  private phase: MicPhase = "idle";
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private mimeType = "";
  private startedAt = 0;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private meterContext: AudioContext | null = null;

  constructor(
    callbacks: RecorderCallbacks,
    transcribe: TranscribeFn,
    maxDurationMs = 25000,
  ) {
    this.callbacks = callbacks;
    this.transcribe = transcribe;
    this.maxDurationMs = maxDurationMs;
  }

  getPhase(): MicPhase {
    return this.phase;
  }

  private setPhase(next: MicPhase) {
    this.phase = next;
    this.callbacks.onPhase(next);
  }

  private releaseHardware() {
    if (this.levelTimer !== null) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
    if (this.maxTimer !== null) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.meterContext) {
      void this.meterContext.close().catch(() => {});
      this.meterContext = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      });
      this.stream = null;
    }
    this.callbacks.onLevel?.(0);
  }

  async start(): Promise<boolean> {
    if (!supportsAudioRecording()) {
      this.callbacks.onError(
        "Audio recording is not supported in this browser. Tap the text box and use your keyboard 🎙 Dictation.",
      );
      return false;
    }

    // Ensure any previous attempt is cleanly torn down
    this.cancel();
    const gen = ++this.generation;
    this.callbacks.onError("");
    this.callbacks.onElapsed?.(0);
    this.callbacks.onLevel?.(0);
    this.setPhase("starting");

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (firstErr) {
      const name = (firstErr as { name?: string })?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        if (this.generation === gen) {
          this.setPhase("idle");
          this.callbacks.onError(micErrorMessage("not-allowed"));
        }
        return false;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        if (this.generation === gen) {
          this.setPhase("idle");
          const code =
            (err as { name?: string })?.name === "NotAllowedError"
              ? "not-allowed"
              : "audio-capture";
          this.callbacks.onError(micErrorMessage(code));
        }
        return false;
      }
    }

    if (this.generation !== gen) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }

    this.stream = stream;
    this.chunks = [];
    const chosenType = pickRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = chosenType
        ? new MediaRecorder(stream, { mimeType: chosenType })
        : new MediaRecorder(stream);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch {
        this.releaseHardware();
        this.setPhase("idle");
        this.callbacks.onError(
          "Could not start microphone recorder. Tap the text box and use your keyboard 🎙 Dictation.",
        );
        return false;
      }
    }

    this.mimeType = recorder.mimeType || chosenType || "audio/mp4";
    this.recorder = recorder;

    recorder.ondataavailable = (event) => {
      if (this.generation !== gen) return;
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };

    recorder.onerror = () => {
      if (this.generation !== gen) return;
      this.recorder = null;
      this.releaseHardware();
      this.setPhase("idle");
      this.callbacks.onError(
        "Microphone recording stopped unexpectedly. Please tap Speak to try again.",
      );
    };

    // Start live mic amplitude meter so the user immediately sees the mic hearing them
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        this.meterContext = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buffer = new Uint8Array(analyser.fftSize);
        this.levelTimer = setInterval(() => {
          if (this.generation !== gen) return;
          analyser.getByteTimeDomainData(buffer);
          let peak = 0;
          for (let i = 0; i < buffer.length; i++) {
            const dev = Math.abs(buffer[i] - 128) / 128;
            if (dev > peak) peak = dev;
          }
          this.callbacks.onLevel?.(Math.min(1, peak * 2.8));
          this.callbacks.onElapsed?.(
            Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000)),
          );
        }, 90);
      }
    } catch {
      // Meter is purely visual; still update elapsed timer even without Web Audio.
      this.levelTimer = setInterval(() => {
        if (this.generation !== gen) return;
        this.callbacks.onElapsed?.(
          Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000)),
        );
      }, 250);
    }

    this.startedAt = Date.now();
    try {
      // Do NOT pass a tiny timeslice on iOS Safari — single complete MP4 container is safest.
      recorder.start();
    } catch {
      this.recorder = null;
      this.releaseHardware();
      this.setPhase("idle");
      this.callbacks.onError(
        "Could not start recording. Tap Speak to try again.",
      );
      return false;
    }

    this.setPhase("listening");
    this.maxTimer = setTimeout(() => {
      if (this.generation === gen && this.phase === "listening") {
        void this.finish();
      }
    }, this.maxDurationMs);

    return true;
  }

  async finish(): Promise<void> {
    const recorder = this.recorder;
    if (!recorder || this.phase !== "listening") {
      if (this.phase === "starting") {
        this.cancel();
      }
      return;
    }

    const gen = this.generation;
    const elapsedMs = Date.now() - this.startedAt;
    this.setPhase("stopping");

    const blob = await new Promise<Blob>((resolve) => {
      const done = () => {
        const type = this.mimeType || "audio/mp4";
        resolve(new Blob(this.chunks, { type }));
      };
      recorder.onstop = done;
      try {
        if (recorder.state !== "inactive") {
          recorder.stop();
        } else {
          done();
        }
      } catch {
        done();
      }
    });

    this.recorder = null;
    this.releaseHardware();

    if (this.generation !== gen) {
      return;
    }

    if (elapsedMs < 300 || blob.size < 400) {
      this.setPhase("idle");
      this.callbacks.onError(
        "Recording was too short. Tap Speak, say the full sentence, then tap Stop.",
      );
      return;
    }

    this.setPhase("transcribing");
    try {
      const text = (await this.transcribe(blob, this.mimeType)).trim();
      if (this.generation !== gen) return;
      this.setPhase("idle");
      if (!text) {
        this.callbacks.onError(
          "No clear English speech was heard. Speak closer to the mic and try again.",
        );
        return;
      }
      this.callbacks.onTranscript(text);
    } catch (err) {
      if (this.generation !== gen) return;
      this.setPhase("idle");
      if (err instanceof TranscribeUnavailableError) {
        throw err;
      }
      this.callbacks.onError(
        (err as Error).message ||
          "Could not transcribe speech. Please check your connection and try again.",
      );
    }
  }

  cancel() {
    this.generation++;
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        /* ignore */
      }
    }
    this.chunks = [];
    this.releaseHardware();
    this.callbacks.onElapsed?.(0);
    if (this.phase !== "idle") {
      this.setPhase("idle");
    }
  }

  dispose() {
    this.cancel();
  }
}
