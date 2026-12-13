import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AudioDictationRecorder,
  DictationController,
  LiveFluxDictation,
  downsampleToInt16,
  extractSpeechTranscript,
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
});

describe("LiveFluxDictation (real-time WebSocket streaming + EndOfTurn auto-stop)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("downsamples 48kHz Float32 audio cleanly to 16kHz Int16 PCM", () => {
    const input = new Float32Array(480); // 10ms @ 48kHz
    input.fill(0.5);
    const out = downsampleToInt16(input, 48000, 16000);
    expect(out.length).toBe(160); // 10ms @ 16kHz
    expect(out[0]).toBeGreaterThan(16000);
    expect(out[0]).toBeLessThanOrEqual(16384);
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
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: () => { stopTrackCalls++; } }],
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
});
