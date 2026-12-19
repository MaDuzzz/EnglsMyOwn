import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AudioDictationRecorder,
  DictationController,
  LiveFluxDictation,
  downsampleToInt16,
  extractSpeechTranscript,
  resampleToInt16,
  type MicPhase,
  type SpeechRecognitionEventLike,
  type SpeechRecognitionLike,
} from "../src/lib/dictation";

class FakeSpeechRecognition implements SpeechRecognitionLike {
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;

  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
  abort() {
    this.aborted = true;
  }
  emitStart() {
    this.onstart?.();
  }
  emitResult(transcripts: string[]) {
    const results = transcripts.map((transcript) => ({
      isFinal: true,
      0: { transcript },
    }));
    this.onresult?.({ results });
  }
  emitError(error: string) {
    this.onerror?.({ error });
  }
  emitEnd() {
    this.onend?.();
  }
}

describe("DictationController multi-attempt lifecycle", () => {
  it("captures Attempt 1, clears cleanly, and captures Attempt 2 and Attempt 3", () => {
    const instances: FakeSpeechRecognition[] = [];
    const phases: MicPhase[] = [];
    const transcripts: string[] = [];
    const errors: string[] = [];

    const controller = new DictationController(
      {
        onPhase: (p) => phases.push(p),
        onTranscript: (t) => transcripts.push(t),
        onError: (e) => errors.push(e),
      },
      () => {
        return class extends FakeSpeechRecognition {
          constructor() {
            super();
            instances.push(this);
          }
        };
      },
    );

    // Attempt 1
    expect(controller.start("en-US")).toBe(true);
    expect(controller.getPhase()).toBe("starting");
    const rec1 = instances[0];
    rec1.emitStart();
    expect(controller.getPhase()).toBe("listening");
    rec1.emitResult(["I saw that"]);
    expect(transcripts).toEqual(["I saw that"]);

    // User taps Stop -> Safari flushes final result AFTER stop() is called
    controller.finish();
    expect(rec1.stopped).toBe(true);
    expect(rec1.aborted).toBe(false);
    expect(controller.getPhase()).toBe("stopping");
    rec1.emitResult(["I saw that too"]);
    expect(transcripts).toEqual(["I saw that", "I saw that too"]);
    rec1.emitEnd();
    expect(controller.getPhase()).toBe("idle");

    // User presses Clear while idle
    controller.cancel();
    expect(controller.getPhase()).toBe("idle");

    // Attempt 2 right after Clear
    expect(controller.start("en-US")).toBe(true);
    const rec2 = instances[1];
    expect(rec2).not.toBe(rec1);
    rec2.emitStart();
    expect(controller.getPhase()).toBe("listening");
    rec2.emitResult(["The rain is supposed to start before lunch"]);
    expect(transcripts[transcripts.length - 1]).toBe(
      "The rain is supposed to start before lunch",
    );

    // User presses Clear MID-RECORDING (without tapping Stop first!)
    controller.cancel();
    expect(rec2.stopped).toBe(true);
    expect(rec2.aborted).toBe(false); // Never calls buggy Safari abort()!
    expect(controller.getPhase()).toBe("stopping");

    // Any late transcript from cancelled rec2 MUST be ignored
    rec2.emitResult(["stale text that must not appear"]);
    expect(transcripts[transcripts.length - 1]).toBe(
      "The rain is supposed to start before lunch",
    );

    // Native teardown finishes
    rec2.emitEnd();
    expect(controller.getPhase()).toBe("idle");

    // Attempt 3 works immediately
    expect(controller.start("en-US")).toBe(true);
    const rec3 = instances[2];
    rec3.emitStart();
    rec3.emitResult(["Attempt three works cleanly"]);
    expect(transcripts[transcripts.length - 1]).toBe(
      "Attempt three works cleanly",
    );
    rec3.emitEnd();
    expect(controller.getPhase()).toBe("idle");
    expect(errors.filter(Boolean)).toEqual([]);
  });

  it("recovers via watchdog if Safari hangs on cancel or start", () => {
    vi.useFakeTimers();
    try {
      const instances: FakeSpeechRecognition[] = [];
      const errors: string[] = [];
      const controller = new DictationController(
        {
          onPhase: () => {},
          onTranscript: () => {},
          onError: (e) => errors.push(e),
        },
        () =>
          class extends FakeSpeechRecognition {
            constructor() {
              super();
              instances.push(this);
            }
          },
      );

      // Safari hangs without firing onstart
      controller.start();
      expect(controller.getPhase()).toBe("starting");
      vi.advanceTimersByTime(3600);
      expect(errors.some((e) => e.includes("did not respond"))).toBe(true);

      // Safari also hangs without firing onend after cancel()
      vi.advanceTimersByTime(700);
      expect(controller.getPhase()).toBe("idle");

      // Next attempt still works!
      expect(controller.start()).toBe(true);
      instances[1].emitStart();
      expect(controller.getPhase()).toBe("listening");
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("deduplicates cumulative Safari transcripts while joining separate segments cleanly", () => {
    // Separate Chrome/Safari chunks
    expect(
      extractSpeechTranscript({
        results: [
          { isFinal: true, 0: { transcript: "I saw that too." } },
          { isFinal: false, 0: { transcript: "The rain is supposed to start." } },
        ],
      }),
    ).toBe("I saw that too. The rain is supposed to start.");

    // Cumulative Safari iOS chunks where result[1] repeats result[0]
    expect(
      extractSpeechTranscript({
        results: [
          { isFinal: false, 0: { transcript: "I saw that" } },
          { isFinal: true, 0: { transcript: "I saw that too" } },
        ],
      }),
    ).toBe("I saw that too");
  });
});

describe("AudioDictationRecorder (MediaRecorder + Whisper)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("records, transcribes, releases mic tracks, clears, and works identically on attempt 2", async () => {
    let stopCalls = 0;
    const fakeStream = {
      getTracks: () => [
        {
          stop: () => {
            stopCalls++;
          },
        },
      ],
    } as unknown as MediaStream;

    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      mimeType = "audio/mp4";
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({
          data: new Blob([new Uint8Array(1024)], { type: "audio/mp4" }),
        });
        this.onstop?.();
      }
    }

    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", {
      userAgent: "iPhone Safari",
      mediaDevices: {
        getUserMedia: vi.fn(async () => fakeStream),
      },
    });
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);

    let attempt = 0;
    const transcripts: string[] = [];
    const errors: string[] = [];
    const phases: MicPhase[] = [];

    const recorder = new AudioDictationRecorder(
      {
        onPhase: (p) => phases.push(p),
        onTranscript: (t) => transcripts.push(t),
        onError: (e) => errors.push(e),
      },
      async () => {
        attempt++;
        return attempt === 1
          ? "First attempt transcript"
          : "Second attempt transcript after clear";
      },
    );

    vi.useFakeTimers();

    // Attempt 1
    expect(await recorder.start()).toBe(true);
    expect(recorder.getPhase()).toBe("listening");
    vi.advanceTimersByTime(1500);
    await recorder.finish();
    expect(recorder.getPhase()).toBe("idle");
    expect(stopCalls).toBe(1);
    expect(transcripts).toEqual(["First attempt transcript"]);

    // Clear
    recorder.cancel();

    // Attempt 2
    expect(await recorder.start()).toBe(true);
    expect(recorder.getPhase()).toBe("listening");
    vi.advanceTimersByTime(1500);
    await recorder.finish();
    expect(recorder.getPhase()).toBe("idle");
    expect(stopCalls).toBe(2);
    expect(transcripts).toEqual([
      "First attempt transcript",
      "Second attempt transcript after clear",
    ]);
    expect(errors.filter(Boolean)).toEqual([]);
  });

  it("does not abort on Bluetooth zero-filled AnalyserNode and still lets learner finish and transcribe", async () => {
    const fakeTrack = { label: "AirPods Pro", stop: vi.fn() };
    const fakeStream = {
      getTracks: () => [fakeTrack],
      getAudioTracks: () => [fakeTrack],
    } as unknown as MediaStream;

    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      mimeType = "audio/mp4";
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({
          data: new Blob([new Uint8Array(2048)], { type: "audio/mp4" }),
        });
        this.onstop?.();
      }
    }

    class ZeroAnalyserAudioCtx {
      state = "running";
      onstatechange: (() => void) | null = null;
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaStreamSource = () => ({ connect: () => {} });
      createAnalyser = () => ({
        fftSize: 256,
        getByteTimeDomainData: (buf: Uint8Array) => {
          buf.fill(128); // exact 0.0 PCM in unsigned 8-bit
        },
      });
    }

    const sessionHistory: string[] = [];
    const audioSession = {
      _type: "auto",
      get type() {
        return this._type;
      },
      set type(val: string) {
        this._type = val;
        sessionHistory.push(val);
      },
    };

    vi.stubGlobal("window", { AudioContext: ZeroAnalyserAudioCtx });
    vi.stubGlobal("navigator", {
      userAgent: "iPhone Safari",
      audioSession,
      mediaDevices: {
        getUserMedia: vi.fn(async () => fakeStream),
      },
    });
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);

    vi.useFakeTimers();
    const transcripts: string[] = [];
    const errors: string[] = [];
    const labels: string[] = [];
    const recorder = new AudioDictationRecorder(
      {
        onPhase: () => {},
        onTranscript: (t) => transcripts.push(t),
        onError: (e) => errors.push(e),
        onMicLabel: (l) => labels.push(l),
      },
      async () => "AirPods recording succeeded",
    );

    expect(await recorder.start()).toBe(true);
    expect(labels).toContain("AirPods Pro");

    // Advance past 7.5s — must NOT cancel because AnalyserNode is reading exact zeros!
    vi.advanceTimersByTime(8500);
    expect(recorder.getPhase()).toBe("listening");
    expect(errors.filter(Boolean)).toEqual([]);

    await recorder.finish();
    expect(recorder.getPhase()).toBe("idle");
    expect(transcripts).toEqual(["AirPods recording succeeded"]);
    expect(sessionHistory).toEqual(["play-and-record", "playback", "auto"]);
  });
});

describe("LiveFluxDictation (real-time WebSocket streaming + EndOfTurn auto-stop)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("resamples 48kHz, 24kHz AirPods wideband, 16kHz, and 8kHz Bluetooth HFP SCO cleanly to 16kHz Int16 PCM", () => {
    // 48kHz -> 16kHz downsampling
    const input48 = new Float32Array(480); // 10ms @ 48kHz
    input48.fill(0.5);
    const out48 = downsampleToInt16(input48, 48000, 16000);
    expect(out48.length).toBe(160);
    expect(out48[0]).toBeGreaterThan(16000);
    expect(out48[0]).toBeLessThanOrEqual(16384);

    // 8kHz Bluetooth HFP SCO -> 16kHz linear interpolation upsampling
    const input8 = new Float32Array(80); // 10ms @ 8kHz
    for (let i = 0; i < input8.length; i++) input8[i] = i / 80;
    const out8 = resampleToInt16(input8, 8000, 16000);
    expect(out8.length).toBe(160); // 10ms @ 16kHz
    // Mid-sample between input8[0]=0 and input8[1]=1/80 should be ~0.5/80 * 32767 ≈ 205
    expect(out8[0]).toBe(0);
    expect(out8[1]).toBeGreaterThan(180);
    expect(out8[1]).toBeLessThan(230);

    // 24kHz AirPods wideband -> 16kHz
    const input24 = new Float32Array(240);
    input24.fill(-0.25);
    const out24 = resampleToInt16(input24, 24000, 16000);
    expect(out24.length).toBe(160);
    expect(out24[0]).toBeLessThan(-8000);
    expect(out24[0]).toBeGreaterThanOrEqual(-8200);

    // 16kHz native passthrough
    const input16 = new Float32Array(160);
    input16.fill(0.25);
    const out16 = resampleToInt16(input16, 16000, 16000);
    expect(out16.length).toBe(160);
    expect(out16[0]).toBeGreaterThan(8100);
  });

  it("streams live transcripts, combines two sentences across pause, and auto-stops immediately when passing", async () => {
    let stopTrackCalls = 0;
    const sockets: FakeWS[] = [];

    class FakeWS {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      binaryType = "blob";
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      sent: ArrayBuffer[] = [];
      closed = false;
      constructor(public url: string) {
        sockets.push(this);
      }
      send(buf: ArrayBuffer) {
        this.sent.push(buf);
      }
      close() {
        this.closed = true;
        this.readyState = 3;
      }
      openNow() {
        this.readyState = 1;
        this.onopen?.();
      }
      receive(obj: unknown) {
        this.onmessage?.({ data: JSON.stringify(obj) });
      }
    }

    class FakeAudioCtx {
      state = "running";
      onstatechange: (() => void) | null = null;
      sampleRate = 48000;
      destination = {};
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} });
      createScriptProcessor = () => ({
        onaudioprocess: null,
        connect: () => {},
        disconnect: () => {},
      });
      createGain = () => ({ gain: { value: 1 }, connect: () => {}, disconnect: () => {} });
    }

    vi.stubGlobal("window", { AudioContext: FakeAudioCtx });
    vi.stubGlobal("WebSocket", FakeWS);
    const fakeTrack = {
      label: "Built-in Microphone",
      onunmute: null,
      stop: () => {
        stopTrackCalls++;
      },
    };
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [fakeTrack],
          getAudioTracks: () => [fakeTrack],
        })),
      },
    });

    vi.useFakeTimers();
    const transcripts: string[] = [];
    const fallbacks: string[] = [];
    const live = new LiveFluxDictation(
      {
        onPhase: () => {},
        onTranscript: (t) => transcripts.push(t),
        onError: () => {},
        shouldAutoStopImmediately: (t) => t.includes("before lunch"),
        onFallback: (r) => fallbacks.push(r),
      },
      async () => "wss://shadow.example.workers.dev/v1/live?exp=9999999999&sig=ok",
    );

    expect(await live.start()).toBe(true);
    const ws = sockets[0];
    ws.openNow();
    expect(live.getPhase()).toBe("listening");

    // Live partial words
    ws.receive({ type: "TurnInfo", event: "StartOfTurn", turn_index: 0, transcript: "I saw" });
    ws.receive({ type: "TurnInfo", event: "Update", turn_index: 0, transcript: "I saw that too" });
    expect(transcripts[transcripts.length - 1]).toBe("I saw that too");

    // End of first sentence (not yet passed -> grace window stays open!)
    ws.receive({ type: "TurnInfo", event: "EndOfTurn", turn_index: 0, transcript: "I saw that too." });
    expect(live.getPhase()).toBe("listening");

    // Learner continues second sentence within 600ms
    vi.advanceTimersByTime(600);
    ws.receive({
      type: "TurnInfo",
      event: "StartOfTurn",
      turn_index: 1,
      transcript: "The rain is supposed to start before lunch.",
    });
    ws.receive({
      type: "TurnInfo",
      event: "EndOfTurn",
      turn_index: 1,
      transcript: "The rain is supposed to start before lunch.",
    });

    // Passed immediately -> auto-stopped with 0ms wait and released mic track!
    expect(transcripts[transcripts.length - 1]).toBe(
      "I saw that too. The rain is supposed to start before lunch.",
    );
    expect(live.getPhase()).toBe("idle");
    expect(ws.closed).toBe(true);
    expect(stopTrackCalls).toBe(1);
    expect(fallbacks).toEqual([]);
  });

  it("sequences iOS Bluetooth AudioSession, creates native-rate AudioContext AFTER getUserMedia, and falls back on silent Bluetooth buffers", async () => {
    const events: string[] = [];
    const sockets: FakeWS[] = [];
    let scriptProcessor: {
      onaudioprocess: ((e: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) | null;
      connect: () => void;
      disconnect: () => void;
    } | null = null;

    class FakeWS {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      binaryType = "blob";
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public url: string) {
        sockets.push(this);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
      openNow() {
        this.readyState = 1;
        this.onopen?.();
      }
    }

    class FakeAudioCtx {
      state = "running";
      onstatechange: (() => void) | null = null;
      sampleRate = 8000; // Bluetooth HFP SCO hardware rate
      destination = {};
      constructor(opts?: AudioContextOptions) {
        events.push(`AudioContext(${opts ? JSON.stringify(opts) : "native"})`);
      }
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} });
      createScriptProcessor = () => {
        scriptProcessor = {
          onaudioprocess: null,
          connect: () => {},
          disconnect: () => {},
        };
        return scriptProcessor;
      };
      createGain = () => ({ gain: { value: 1 }, connect: () => {}, disconnect: () => {} });
    }

    const audioSession = {
      _type: "playback",
      get type() {
        return this._type;
      },
      set type(val: string) {
        this._type = val;
        events.push(`session:${val}`);
      },
    };

    const btTrack = { label: "AirPods Pro", onunmute: null, stop: vi.fn() };
    vi.stubGlobal("window", { AudioContext: FakeAudioCtx });
    vi.stubGlobal("WebSocket", FakeWS);
    vi.stubGlobal("navigator", {
      audioSession,
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          events.push("getUserMedia");
          return {
            getTracks: () => [btTrack],
            getAudioTracks: () => [btTrack],
          };
        }),
      },
    });

    vi.useFakeTimers();
    const fallbacks: string[] = [];
    const labels: string[] = [];
    const live = new LiveFluxDictation(
      {
        onPhase: () => {},
        onTranscript: () => {},
        onError: () => {},
        onMicLabel: (l) => labels.push(l),
        onFallback: (r) => fallbacks.push(r),
      },
      async () => "wss://shadow.example.workers.dev/v1/live?exp=9999999999&sig=ok",
    );

    expect(await live.start()).toBe(true);
    // Critical Bluetooth ordering: auto -> getUserMedia -> play-and-record -> AudioContext(native)
    expect(events).toEqual([
      "session:auto",
      "getUserMedia",
      "session:play-and-record",
      "AudioContext(native)",
    ]);
    expect(labels).toContain("AirPods Pro");

    sockets[0].openNow();
    expect(live.getPhase()).toBe("listening");

    // Simulate Bluetooth headset delivering all-zero buffers (frames arrive, so 2.5s stall timer clears,
    // but samples stay literal 0.0 -> 5s deadAudioTimer must trigger Whisper fallback!)
    const zeroBuf = new Float32Array(4096);
    scriptProcessor?.onaudioprocess?.({
      inputBuffer: { getChannelData: () => zeroBuf },
    });
    vi.advanceTimersByTime(3000);
    expect(fallbacks).toEqual([]); // Still listening at 3s
    vi.advanceTimersByTime(2200);
    expect(fallbacks.length).toBe(1);
    expect(fallbacks[0]).toMatch(/silence/i);
    expect(live.getPhase()).toBe("idle");
    // Session cleanly reset back through playback -> auto on teardown
    expect(events.slice(-2)).toEqual(["session:playback", "session:auto"]);
  });
});
