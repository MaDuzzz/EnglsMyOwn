import {
  DICTATION_PASS_THRESHOLD,
  extractSelectedPhrase,
  programDuration,
  scoreDictation,
  shadowingPosition,
  tokenizeScriptLine,
  validateShadowingImport,
} from "../src/lib/shadowing";
import { describe, expect, it } from "vitest";

const cues = {
  title: "The Interview Detour",
  warmupDuration: 59.2,
  shadowingDuration: 369.1,
  lines: Array.from({ length: 20 }, (_, index) => ({
    id: index + 1,
    speaker: index % 2 ? "Ben" : "Maya",
    text: `Test sentence ${index + 1}.`,
    translation: `Câu mẫu ${index + 1}.`,
    pauseSeconds: 8,
  })),
  warmupCues: Array.from({ length: 20 }, (_, index) => ({
    line: index + 1, start: index * 2.5, end: index * 2.5 + 2,
  })),
  shadowingCues: Array.from({ length: 20 }, (_, index) => ({
    line: index + 1,
    firstStart: index * 18,
    firstEnd: index * 18 + 4,
    replayStart: index * 18 + 12,
    replayEnd: index * 18 + 16,
  })),
};
const lesson = validateShadowingImport(cues);

describe("shadowing lesson", () => {
  it("rejects a missing or out-of-order cue", () => {
    const damaged = structuredClone(cues);
    damaged.shadowingCues[3].firstStart = 0;
    expect(() => validateShadowingImport(damaged)).toThrow(/Line 4/);
  });

  it("plays warmup once and moves through every selected round", () => {
    const warmup = lesson.warmupDuration;
    const round = lesson.shadowingDuration;
    expect(shadowingPosition(lesson, warmup - 0.1, 3).phase).toBe("warmup");
    expect(shadowingPosition(lesson, warmup, 3)).toMatchObject({
      phase: "practice", round: 1, line: 1,
    });
    expect(shadowingPosition(lesson, warmup + round + 2, 3)).toMatchObject({
      phase: "practice", round: 1, stage: "Next round",
    });
    expect(shadowingPosition(lesson, warmup + round + 5.1, 3)).toMatchObject({
      phase: "practice", round: 2, line: 1,
    });
    expect(programDuration(lesson, 7)).toBeGreaterThan(programDuration(lesson, 5));
  });

  it("shows the eight-second learner pause and normal-speed replay", () => {
    const cue = lesson.shadowingCues[4];
    const base = lesson.warmupDuration;
    expect(shadowingPosition(lesson, base + cue.firstEnd + 0.1, 1)).toMatchObject({
      line: 5, stage: "Your turn",
    });
    expect(shadowingPosition(lesson, base + cue.replayStart + 0.1, 1)).toMatchObject({
      line: 5, stage: "1× Replay",
    });
  });

  it("accepts a new lesson with its own speakers and audio lengths", () => {
    const next = validateShadowingImport({
      ...cues,
      id: "lesson-02",
      title: "A Better Weekend Plan",
      level: "B1",
      summary: "Two friends make a practical plan.",
      betweenRoundsSeconds: 5,
      warmupDuration: 30,
      shadowingDuration: 216,
      programDurations: { "1": 246, "3": 688, "5": 1130, "7": 1572 },
      lines: cues.lines.slice(0, 12).map((line) => ({ ...line, speaker: "Avery" })),
      warmupCues: cues.warmupCues.slice(0, 12),
      shadowingCues: cues.shadowingCues.slice(0, 12).map((cue, index) =>
        index === 11 ? { ...cue, replayEnd: 216 + 5.68e-14 } : cue),
    });
    expect(next.id).toBe("lesson-02");
    expect(next.lines).toHaveLength(12);
    expect(programDuration(next, 7)).toBe(1572);
    expect(shadowingPosition(next, 30 + 216 + 1, 7)).toMatchObject({
      stage: "Next round", line: 12,
    });
  });
});

describe("dictation scoring and script selection", () => {
  it("scores exact and contraction-equivalent dictation at 100%", () => {
    const exact = scoreDictation(
      "I'm sorry, I don't think we can make it at 10.",
      "I am sorry I do not think we can make it at ten",
    );
    expect(exact.score).toBe(100);
    expect(exact.passed).toBe(true);
    expect(exact.words.every((w) => w.matched)).toBe(true);
  });

  it("passes above 80% and rejects at or below 80%", () => {
    const almost = scoreDictation(
      "Give me a quick second to catch my breath before we start.",
      "Give me a second to catch my breath before we start",
    );
    expect(almost.score).toBeGreaterThan(DICTATION_PASS_THRESHOLD);
    expect(almost.passed).toBe(true);

    const low = scoreDictation(
      "Give me a quick second to catch my breath before we start.",
      "Give me a second before we start",
    );
    expect(low.score).toBeLessThanOrEqual(DICTATION_PASS_THRESHOLD);
    expect(low.passed).toBe(false);

    const repeatedCheat = scoreDictation(
      "Thank you so much.",
      "Thank you so much thank you so much",
    );
    expect(repeatedCheat.score).toBeLessThanOrEqual(DICTATION_PASS_THRESHOLD);
    expect(repeatedCheat.passed).toBe(false);
  });

  it("tokenizes script lines and extracts clean single words or phrases", () => {
    const tokens = tokenizeScriptLine("Sorry, I'm running a bit late today!");
    expect(extractSelectedPhrase(tokens, 0, 0)).toBe("Sorry");
    expect(extractSelectedPhrase(tokens, 2, 5)).toBe("running a bit late");
    expect(extractSelectedPhrase(tokens, 6, 6)).toBe("today");
  });
});
