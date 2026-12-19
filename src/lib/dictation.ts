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

export function supportsLiveStreaming(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined")
    return false;
  const w = window as unknown as Record<string, unknown>;
  return (
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof WebSocket !== "undefined" &&
    Boolean(w.AudioContext || w.webkitAudioContext)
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
    : [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/webm",
        "audio/ogg;codecs=opus",
      ];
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

/**
 * Releases iOS play-and-record telephony routing so Bluetooth headphones (AirPods, etc.)
 * switch cleanly back from mono HFP to high-fidelity stereo A2DP playback.
 */
export function resetIOSAudioSessionAfterMic() {
  setIOSAudioSession("playback");
  setIOSAudioSession("auto");
}

/**
 * Resamples Float32 PCM audio from ANY device/Bluetooth sample rate
 * (including 8kHz Bluetooth HFP SCO, 16kHz mSBC, 24kHz AirPods wideband, 44.1kHz, 48kHz)
 * to 16kHz signed 16-bit little-endian PCM (linear16) for Deepgram Flux.
 */
export function resampleToInt16(
  input: Float32Array,
  inputRate: number,
  targetRate = 16000,
): Int16Array {
  if (!input.length || !Number.isFinite(inputRate) || inputRate <= 0) {
    return new Int16Array(0);
  }
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }
  if (inputRate < targetRate) {
    // Linear interpolation upsampling (critical for 8kHz Bluetooth HFP SCO headsets!)
    const ratio = inputRate / targetRate;
    const outputLength = Math.max(1, Math.round(input.length / ratio));
    const out = new Int16Array(outputLength);
    for (let i = 0; i < outputLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = input[Math.min(idx, input.length - 1)];
      const b = input[Math.min(idx + 1, input.length - 1)];
      const sample = a + (b - a) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      out[i] =
        clamped < 0
          ? Math.round(clamped * 0x8000)
          : Math.round(clamped * 0x7fff);
    }
    return out;
  }
  // Box-average downsampling (48kHz / 44.1kHz / 24kHz -> 16kHz)
  const ratio = inputRate / targetRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outputLength);
  let offsetInput = 0;
  for (let i = 0; i < outputLength; i++) {
    const nextOffset = Math.min(input.length, Math.round((i + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let j = offsetInput; j < nextOffset; j++) {
      accum += input[j];
      count++;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] =
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    offsetInput = nextOffset;
  }
  return out;
}

export const downsampleToInt16 = resampleToInt16;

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

export type FluxTurnMessage = {
  type?: string;
  event?: string;
  turn_index?: number;
  transcript?: string;
  end_of_turn_confidence?: number;
};

export type LiveFluxCallbacks = {
  onPhase: (phase: MicPhase) => void;
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
  onLevel?: (level: number) => void;
  onElapsed?: (seconds: number) => void;
  onMicLabel?: (label: string) => void;
  /** Return true if the current transcript already passes >80% so EndOfTurn stops immediately with zero grace wait. */
  shouldAutoStopImmediately?: (transcript: string) => boolean;
  /** Called if live WebSocket fails, Bluetooth AudioContext is silent, or quota hits so caller falls back to Whisper seamlessly. */
  onFallback?: (reason: string) => void;
};

const WORKLET_PROCESSOR_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length) {
      const copy = new Float32Array(input[0].length);
      copy.set(input[0]);
      this.port.postMessage(copy, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor("engls-pcm-capture", PcmCaptureProcessor);
`;

export type AudioInputDevice = {
  deviceId: string;
  label: string;
};

/**
 * Lists available microphone input devices (labels are populated once mic permission is granted).
 * Returns an empty array on browsers/environments without enumerateDevices.
 */
export async function listAudioInputDevices(): Promise<AudioInputDevice[]> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.enumerateDevices
  ) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const seen = new Set<string>();
    const out: AudioInputDevice[] = [];
    for (const dev of devices) {
      if (dev.kind !== "audioinput" || !dev.deviceId) continue;
      if (seen.has(dev.deviceId)) continue;
      seen.add(dev.deviceId);
      out.push({
        deviceId: dev.deviceId,
        label: dev.label?.trim() || `Microphone ${out.length + 1}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function requestMicStream(deviceId?: string): Promise<MediaStream> {
  // Reset AudioSession before getUserMedia so iOS clears stale playback-only Bluetooth routes.
  setIOSAudioSession("auto");
  const preferredId =
    deviceId && deviceId !== "default" ? { deviceId: { ideal: deviceId } } : {};
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...preferredId,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (firstErr) {
    const name = (firstErr as { name?: string })?.name || "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      throw firstErr;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId && deviceId !== "default" ? { ...preferredId } : true,
      });
    } catch (secondErr) {
      const secondName = (secondErr as { name?: string })?.name || "";
      if (
        secondName === "NotAllowedError" ||
        secondName === "PermissionDeniedError"
      ) {
        throw secondErr;
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
  }
  // Explicitly switch to play-and-record AFTER getUserMedia so iOS routes Bluetooth HFP (AirPods mic) cleanly.
  setIOSAudioSession("play-and-record");
  return stream;
}

/**
 * Real-time live speech-to-text over Cloudflare Workers AI (@cf/deepgram/flux) WebSocket.
 * Bluetooth-safe: acquires mic stream + negotiates HFP route FIRST, creates AudioContext at the
 * device's native hardware sample rate, uses AudioWorklet (with ScriptProcessorNode fallback),
 * resamples any rate (8kHz SCO..48kHz) to 16kHz PCM, and auto-detects silent Bluetooth AudioContext.
 */
export class LiveFluxDictation {
  private readonly callbacks: LiveFluxCallbacks;
  private readonly getWsUrl: () => Promise<string>;
  private readonly maxDurationMs: number;
  private generation = 0;
  private phase: MicPhase = "idle";
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletUrl: string | null = null;
  private silentGain: GainNode | null = null;
  private completedTurns: string[] = [];
  private committedTurnIndices = new Set<number>();
  private latestTranscript = "";
  private startedAt = 0;
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private stalledAudioTimer: ReturnType<typeof setTimeout> | null = null;
  private deadAudioTimer: ReturnType<typeof setTimeout> | null = null;
  private noSpeechTimer: ReturnType<typeof setTimeout> | null = null;
  private eotGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    callbacks: LiveFluxCallbacks,
    getWsUrl: () => Promise<string>,
    maxDurationMs = 25000,
  ) {
    this.callbacks = callbacks;
    this.getWsUrl = getWsUrl;
    this.maxDurationMs = maxDurationMs;
  }

  getPhase(): MicPhase {
    return this.phase;
  }

  private setPhase(next: MicPhase) {
    this.phase = next;
    this.callbacks.onPhase(next);
  }

  private clearTimers() {
    if (this.elapsedTimer !== null) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.stalledAudioTimer !== null) {
      clearTimeout(this.stalledAudioTimer);
      this.stalledAudioTimer = null;
    }
    if (this.deadAudioTimer !== null) {
      clearTimeout(this.deadAudioTimer);
      this.deadAudioTimer = null;
    }
    if (this.noSpeechTimer !== null) {
      clearTimeout(this.noSpeechTimer);
      this.noSpeechTimer = null;
    }
    if (this.eotGraceTimer !== null) {
      clearTimeout(this.eotGraceTimer);
      this.eotGraceTimer = null;
    }
    if (this.maxTimer !== null) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
  }

  private teardown() {
    this.clearTimers();
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        /* ignore */
      }
      this.workletNode = null;
    }
    if (this.workletUrl) {
      try {
        URL.revokeObjectURL(this.workletUrl);
      } catch {
        /* ignore */
      }
      this.workletUrl = null;
    }
    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      try {
        this.processorNode.disconnect();
      } catch {
        /* ignore */
      }
      this.processorNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        /* ignore */
      }
      this.sourceNode = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        /* ignore */
      }
      this.silentGain = null;
    }
    if (this.audioCtx) {
      this.audioCtx.onstatechange = null;
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => {
        track.onunmute = null;
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      });
      this.stream = null;
      resetIOSAudioSessionAfterMic();
    }
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        if (
          sock.readyState === WebSocket.OPEN ||
          sock.readyState === WebSocket.CONNECTING
        ) {
          sock.close(1000, "done");
        }
      } catch {
        /* ignore */
      }
    }
    this.callbacks.onLevel?.(0);
    this.callbacks.onElapsed?.(0);
    this.callbacks.onMicLabel?.("");
  }

  async start(deviceId?: string): Promise<boolean> {
    if (!supportsLiveStreaming()) {
      this.callbacks.onFallback?.("Live streaming is not supported in this browser.");
      return false;
    }

    this.cancel();
    const gen = ++this.generation;
    this.completedTurns = [];
    this.committedTurnIndices.clear();
    this.latestTranscript = "";
    this.callbacks.onError("");
    this.callbacks.onLevel?.(0);
    this.callbacks.onElapsed?.(0);
    this.callbacks.onMicLabel?.("");
    this.setPhase("starting");

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      this.setPhase("idle");
      this.callbacks.onFallback?.("AudioContext unavailable");
      return false;
    }

    // Kick off signed WS ticket request immediately, but DO NOT block AudioContext creation on network RTT.
    // Acquiring mic stream FIRST lets Bluetooth headphones (AirPods / HFP) finish negotiating hardware rate
    // right inside the user gesture before creating the native-rate AudioContext.
    const wsUrlPromise = this.getWsUrl().then(
      (value) => ({ ok: true as const, value }),
      (reason: unknown) => ({ ok: false as const, reason }),
    );

    let stream: MediaStream;
    try {
      stream = await requestMicStream(deviceId);
    } catch (err) {
      if (this.generation !== gen) return false;
      this.teardown();
      this.setPhase("idle");
      const name = (err as { name?: string })?.name || "";
      this.callbacks.onError(
        micErrorMessage(
          name === "NotAllowedError" || name === "PermissionDeniedError"
            ? "not-allowed"
            : "audio-capture",
        ),
      );
      return false;
    }

    if (this.generation !== gen) {
      stream.getTracks().forEach((t) => t.stop());
      resetIOSAudioSessionAfterMic();
      this.teardown();
      return false;
    }

    this.stream = stream;
    const primaryTrack = stream.getAudioTracks?.()[0];
    if (primaryTrack?.label) {
      this.callbacks.onMicLabel?.(primaryTrack.label);
    }

    // Create AudioContext at the hardware's NATIVE sample rate immediately after getUserMedia & play-and-record
    // so AirPods / Bluetooth HFP never hits a sample-rate mismatch or expired user gesture!
    let ctx: AudioContext;
    try {
      ctx = new AudioCtx();
    } catch {
      this.teardown();
      this.setPhase("idle");
      this.callbacks.onFallback?.("Could not create AudioContext.");
      return false;
    }
    this.audioCtx = ctx;
    // Automatically resume if iOS briefly interrupts AudioContext during Bluetooth HFP switch.
    ctx.onstatechange = () => {
      if (this.generation !== gen || this.audioCtx !== ctx) return;
      if (ctx.state === "suspended" || (ctx.state as string) === "interrupted") {
        void ctx.resume().catch(() => {});
      }
    };
    if (primaryTrack) {
      primaryTrack.onunmute = () => {
        if (this.generation === gen && this.audioCtx === ctx) {
          void ctx.resume().catch(() => {});
        }
      };
    }

    // Resume AudioContext & preload AudioWorklet in parallel with the signed WS ticket fetch
    // so ws.onopen can attach the capture graph synchronously with zero dropped initial audio.
    let workletReady = false;
    const workletPrepPromise = (async () => {
      await ctx.resume().catch(() => {});
      if (
        this.generation !== gen ||
        typeof AudioWorkletNode === "undefined" ||
        !ctx.audioWorklet ||
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function"
      ) {
        return;
      }
      try {
        const blob = new Blob([WORKLET_PROCESSOR_CODE], {
          type: "application/javascript",
        });
        const moduleUrl = URL.createObjectURL(blob);
        this.workletUrl = moduleUrl;
        await ctx.audioWorklet.addModule(moduleUrl);
        if (this.generation === gen && this.audioCtx === ctx) {
          workletReady = true;
        }
      } catch {
        workletReady = false;
      }
    })();

    const [wsUrlResult] = await Promise.all([wsUrlPromise, workletPrepPromise]);
    if (this.generation !== gen) {
      this.teardown();
      return false;
    }

    if (!wsUrlResult.ok || !wsUrlResult.value) {
      this.teardown();
      this.setPhase("idle");
      this.callbacks.onFallback?.(
        (!wsUrlResult.ok ? (wsUrlResult.reason as Error)?.message : "") ||
          "Could not prepare live stream.",
      );
      return false;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrlResult.value);
      ws.binaryType = "arraybuffer";
    } catch {
      this.teardown();
      this.setPhase("idle");
      this.callbacks.onFallback?.("Could not open live WebSocket.");
      return false;
    }
    this.ws = ws;

    let opened = false;
    this.connectTimer = setTimeout(() => {
      if (this.generation === gen && !opened) {
        this.teardown();
        this.setPhase("idle");
        this.callbacks.onFallback?.("Live connection timed out.");
      }
    }, 5000);

    ws.onopen = () => {
      if (this.generation !== gen || !this.stream || !this.audioCtx) return;
      opened = true;
      if (this.connectTimer !== null) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }

      if (
        this.audioCtx.state === "suspended" ||
        (this.audioCtx.state as string) === "interrupted"
      ) {
        void this.audioCtx.resume().catch(() => {});
      }

      const source = this.audioCtx.createMediaStreamSource(this.stream);
      const silent = this.audioCtx.createGain();
      silent.gain.value = 0;
      this.sourceNode = source;
      this.silentGain = silent;

      // Buffer ~80ms (1280 samples @ 16kHz = 2560 bytes) chunks for smooth Flux recognition.
      let pending: number[] = [];
      const CHUNK_SAMPLES = 1280;
      let audioFramesReceived = 0;
      let everHeardNonZero = false;

      const handleFloatChunk = (input: Float32Array) => {
        if (
          this.generation !== gen ||
          ws.readyState !== WebSocket.OPEN ||
          !this.audioCtx
        )
          return;
        audioFramesReceived++;
        if (this.stalledAudioTimer !== null) {
          clearTimeout(this.stalledAudioTimer);
          this.stalledAudioTimer = null;
        }
        let peak = 0;
        for (let i = 0; i < input.length; i++) {
          const v = Math.abs(input[i]);
          if (v > peak) peak = v;
        }
        // Threshold 1e-6 distinguishes literal IEEE-754 dead-zero WebAudio buffers from quiet/noise-gated mics.
        if (peak > 1e-6) {
          everHeardNonZero = true;
          if (this.deadAudioTimer !== null) {
            clearTimeout(this.deadAudioTimer);
            this.deadAudioTimer = null;
          }
        }
        this.callbacks.onLevel?.(Math.min(1, peak * 2.8));

        const pcm = resampleToInt16(input, this.audioCtx.sampleRate, 16000);
        for (let i = 0; i < pcm.length; i++) pending.push(pcm[i]);
        while (pending.length >= CHUNK_SAMPLES) {
          const slice = Int16Array.from(pending.splice(0, CHUNK_SAMPLES));
          try {
            ws.send(slice.buffer);
          } catch {
            /* ignore closed socket */
          }
        }
      };

      // Prefer preloaded AudioWorklet (dedicated audio render thread; cleaner with AirPods/Bluetooth),
      // falling back seamlessly to ScriptProcessorNode(4096) where AudioWorklet is unavailable.
      let attachedWorklet = false;
      if (workletReady && typeof AudioWorkletNode !== "undefined") {
        try {
          const worklet = new AudioWorkletNode(
            this.audioCtx,
            "engls-pcm-capture",
          );
          worklet.port.onmessage = (event) => {
            if (event.data instanceof Float32Array) {
              handleFloatChunk(event.data);
            }
          };
          this.workletNode = worklet;
          source.connect(worklet);
          worklet.connect(silent);
          silent.connect(this.audioCtx.destination);
          attachedWorklet = true;
        } catch {
          attachedWorklet = false;
        }
      }

      if (!attachedWorklet) {
        // 4096 buffer size is safer than 2048 on iOS Safari with Bluetooth headsets.
        const processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
        this.processorNode = processor;
        processor.onaudioprocess = (event) => {
          handleFloatChunk(event.inputBuffer.getChannelData(0));
        };
        source.connect(processor);
        processor.connect(silent);
        silent.connect(this.audioCtx.destination);
      }

      this.startedAt = Date.now();
      this.setPhase("listening");

      this.elapsedTimer = setInterval(() => {
        if (this.generation !== gen) return;
        this.callbacks.onElapsed?.(
          Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000)),
        );
      }, 250);

      // Watchdog 1 (2.5s): if AudioContext render thread completely stalled (0 frames fired on Bluetooth switch),
      // immediately fall back to native MediaRecorder + Whisper.
      this.stalledAudioTimer = setTimeout(() => {
        if (
          this.generation === gen &&
          this.phase === "listening" &&
          audioFramesReceived === 0 &&
          !this.latestTranscript
        ) {
          this.teardown();
          this.setPhase("idle");
          this.callbacks.onFallback?.(
            "Headphone AudioContext stalled; switching to native recorder.",
          );
        }
      }, 2500);

      // Watchdog 2 (5.0s): if AudioContext delivers literal all-zero samples for 5s straight
      // (a known AirPods/Bluetooth WebAudio quirk), fall back automatically to native MediaRecorder + Whisper.
      this.deadAudioTimer = setTimeout(() => {
        if (
          this.generation === gen &&
          this.phase === "listening" &&
          !everHeardNonZero &&
          !this.latestTranscript
        ) {
          this.teardown();
          this.setPhase("idle");
          this.callbacks.onFallback?.(
            "Headphone AudioContext received silence; switching to native recorder.",
          );
        }
      }, 5000);

      // Auto-stop if learner stays completely silent for 9s without saying anything.
      this.noSpeechTimer = setTimeout(() => {
        if (
          this.generation === gen &&
          this.phase === "listening" &&
          !this.latestTranscript
        ) {
          this.teardown();
          this.setPhase("idle");
          this.callbacks.onError(micErrorMessage("no-speech"));
        }
      }, 9000);

      this.maxTimer = setTimeout(() => {
        if (this.generation === gen && this.phase === "listening") {
          this.finish();
        }
      }, this.maxDurationMs);
    };

    ws.onmessage = (event) => {
      if (this.generation !== gen || typeof event.data !== "string") return;
      let msg: FluxTurnMessage;
      try {
        msg = JSON.parse(event.data) as FluxTurnMessage;
      } catch {
        return;
      }
      if (msg.type === "Error") {
        const hadText = Boolean(this.latestTranscript);
        this.teardown();
        this.setPhase("idle");
        if (!hadText) {
          this.callbacks.onFallback?.("Live speech service error.");
        }
        return;
      }
      if (msg.type !== "TurnInfo") return;

      const turnText = (msg.transcript || "").trim();
      const turnIdx =
        typeof msg.turn_index === "number" ? msg.turn_index : -1;

      if (msg.event === "StartOfTurn" || msg.event === "TurnResumed") {
        if (this.eotGraceTimer !== null) {
          clearTimeout(this.eotGraceTimer);
          this.eotGraceTimer = null;
        }
      }

      if (turnText) {
        if (this.stalledAudioTimer !== null) {
          clearTimeout(this.stalledAudioTimer);
          this.stalledAudioTimer = null;
        }
        if (this.deadAudioTimer !== null) {
          clearTimeout(this.deadAudioTimer);
          this.deadAudioTimer = null;
        }
        if (this.noSpeechTimer !== null) {
          clearTimeout(this.noSpeechTimer);
          this.noSpeechTimer = null;
        }
        const combined = this.committedTurnIndices.has(turnIdx)
          ? this.completedTurns.join(" ").trim()
          : [...this.completedTurns, turnText].filter(Boolean).join(" ").trim();
        this.latestTranscript = combined;
        this.callbacks.onTranscript(combined);
      }

      if (msg.event === "EndOfTurn" && turnText) {
        if (turnIdx < 0 || !this.committedTurnIndices.has(turnIdx)) {
          if (turnIdx >= 0) this.committedTurnIndices.add(turnIdx);
          this.completedTurns.push(turnText);
        }
        const full = this.completedTurns.join(" ").trim();
        this.latestTranscript = full;
        this.callbacks.onTranscript(full);

        // If already passed (>80%), stop immediately! Otherwise allow a brief 1.1s grace window
        // in case the learner paused mid-line between two sentences.
        if (this.callbacks.shouldAutoStopImmediately?.(full)) {
          this.finish();
        } else {
          if (this.eotGraceTimer !== null) clearTimeout(this.eotGraceTimer);
          this.eotGraceTimer = setTimeout(() => {
            if (this.generation === gen && this.phase === "listening") {
              this.finish();
            }
          }, 1100);
        }
      }
    };

    ws.onerror = () => {
      if (this.generation !== gen) return;
      const hadText = Boolean(this.latestTranscript);
      this.teardown();
      this.setPhase("idle");
      if (!hadText) {
        this.callbacks.onFallback?.("Live connection interrupted.");
      }
    };

    ws.onclose = () => {
      if (this.generation !== gen) return;
      const hadText = Boolean(this.latestTranscript);
      const wasStarting = !opened;
      this.teardown();
      this.setPhase("idle");
      if (wasStarting && !hadText) {
        this.callbacks.onFallback?.("Live connection closed before starting.");
      }
    };

    return true;
  }

  /**
   * Finishes the live stream cleanly, keeping whatever transcript was already received.
   */
  finish() {
    this.generation++;
    this.teardown();
    this.setPhase("idle");
  }

  /**
   * Cancels the live stream immediately and discards any future frames.
   */
  cancel() {
    this.generation++;
    this.teardown();
    if (this.phase !== "idle") {
      this.setPhase("idle");
    }
  }

  dispose() {
    this.cancel();
  }
}

export type RecorderCallbacks = {
  onPhase: (phase: MicPhase) => void;
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
  onLevel?: (level: number) => void;
  onElapsed?: (seconds: number) => void;
  onMicLabel?: (label: string) => void;
};

export type TranscribeFn = (blob: Blob, mimeType: string) => Promise<string>;

export class TranscribeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscribeUnavailableError";
  }
}

/**
 * Fallback MediaRecorder dictation controller backed by Cloudflare Workers AI Whisper,
 * now ALSO enhanced with automatic VAD silence detection (~1.35s) for hands-free auto-stop!
 */
export class AudioDictationRecorder {
  private readonly callbacks: RecorderCallbacks;
  private readonly transcribe: TranscribeFn;
  private readonly maxDurationMs: number;
  private readonly silenceAutoStopMs: number;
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
    silenceAutoStopMs = 1350,
  ) {
    this.callbacks = callbacks;
    this.transcribe = transcribe;
    this.maxDurationMs = maxDurationMs;
    this.silenceAutoStopMs = silenceAutoStopMs;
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
      this.meterContext.onstatechange = null;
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
      resetIOSAudioSessionAfterMic();
    }
    this.callbacks.onLevel?.(0);
    this.callbacks.onMicLabel?.("");
  }

  async start(deviceId?: string): Promise<boolean> {
    if (!supportsAudioRecording()) {
      this.callbacks.onError(
        "Audio recording is not supported in this browser. Tap the text box and use your keyboard 🎙 Dictation.",
      );
      return false;
    }

    this.cancel();
    const gen = ++this.generation;
    this.callbacks.onError("");
    this.callbacks.onElapsed?.(0);
    this.callbacks.onLevel?.(0);
    this.callbacks.onMicLabel?.("");
    this.setPhase("starting");

    let stream: MediaStream;
    try {
      stream = await requestMicStream(deviceId);
    } catch (err) {
      if (this.generation === gen) {
        this.setPhase("idle");
        const name = (err as { name?: string })?.name || "";
        const code =
          name === "NotAllowedError" || name === "PermissionDeniedError"
            ? "not-allowed"
            : "audio-capture";
        this.callbacks.onError(micErrorMessage(code));
      }
      return false;
    }

    if (this.generation !== gen) {
      stream.getTracks().forEach((track) => track.stop());
      resetIOSAudioSessionAfterMic();
      return false;
    }

    this.stream = stream;
    const primaryTrack = stream.getAudioTracks?.()[0];
    if (primaryTrack?.label) {
      this.callbacks.onMicLabel?.(primaryTrack.label);
    }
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

    // Live mic meter + adaptive VAD silence auto-stop
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        this.meterContext = ctx;
        ctx.onstatechange = () => {
          if (this.generation !== gen || this.meterContext !== ctx) return;
          if (
            ctx.state === "suspended" ||
            (ctx.state as string) === "interrupted"
          ) {
            void ctx.resume().catch(() => {});
          }
        };
        void ctx.resume?.().catch(() => {});
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buffer = new Uint8Array(analyser.fftSize);
        let noiseFloor = 0.015;
        let noiseSamples = 0;
        let maxRmsSeen = 0;
        let speechTicks = 0;
        let speechDetected = false;
        let lastSpeechAt = 0;

        this.levelTimer = setInterval(() => {
          if (this.generation !== gen) return;
          analyser.getByteTimeDomainData(buffer);
          let sumSq = 0;
          let peak = 0;
          for (let i = 0; i < buffer.length; i++) {
            const dev = (buffer[i] - 128) / 128;
            sumSq += dev * dev;
            const abs = Math.abs(dev);
            if (abs > peak) peak = abs;
          }
          const rms = Math.sqrt(sumSq / buffer.length);
          if (rms > maxRmsSeen) maxRmsSeen = rms;
          const now = Date.now();
          this.callbacks.onLevel?.(Math.min(1, peak * 2.8));
          this.callbacks.onElapsed?.(
            Math.max(0, Math.floor((now - this.startedAt) / 1000)),
          );

          if (noiseSamples < 4) {
            noiseFloor =
              noiseSamples === 0 ? rms : noiseFloor * 0.6 + rms * 0.4;
            noiseSamples++;
            return;
          }

          const voiceThreshold = Math.max(0.025, noiseFloor * 2.3);
          if (rms >= voiceThreshold) {
            speechTicks++;
            lastSpeechAt = now;
            if (speechTicks >= 2) speechDetected = true;
          } else if (
            speechDetected &&
            this.silenceAutoStopMs > 0 &&
            now - lastSpeechAt >= this.silenceAutoStopMs
          ) {
            void this.finish();
          } else if (
            !speechDetected &&
            maxRmsSeen > 0.0005 &&
            now - this.startedAt >= 7500
          ) {
            // Only auto-cancel for no-speech if WebAudio AnalyserNode actually sees live mic noise floor;
            // on Bluetooth headsets where WebAudio outputs zeros, native MediaRecorder still captures cleanly!
            this.cancel();
            this.callbacks.onError(micErrorMessage("no-speech"));
          }
        }, 80);
      }
    } catch {
      this.levelTimer = setInterval(() => {
        if (this.generation !== gen) return;
        this.callbacks.onElapsed?.(
          Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000)),
        );
      }, 250);
    }

    this.startedAt = Date.now();
    try {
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
        "Recording was too short. Tap Speak, say the full sentence, then pause.",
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
