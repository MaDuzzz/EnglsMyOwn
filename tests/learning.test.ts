import { describe, it, expect } from "vitest";
import {
  advance,
  createSession,
  selectLearningBatch,
  learningGroupOf,
  makeSessionDraft,
  restoreSession,
  checkpointSession,
  nextIntroduction,
  introduceWord,
  grade,
  dayKey,
  emptyLearning,
  planFor,
  pendingReview,
  addLibraryNote,
  updateLibraryNote,
  removeLibraryNote,
  pendingLibraryNotes,
  pendingLibraryBatches,
  noteToWord,
  commitBatch,
  commitLibraryReview,
  commitShadowingRecord,
  completedRecordFromDraft,
  preserveCompletedBatches,
  dailyStats,
  tasksFor,
  petGrowth,
  streak,
  shuffledTokens,
} from "../src/lib/model";
import { words } from "../src/data/demo";
import { validateImport } from "../src/lib/content";
import canonicalDraft from "../docs/content/vocabulary.example.json";
const batch = words.slice(0, 10);
describe("word sessions", () => {
  it("recovers a 40/40 batch from its local draft without loading words", () => {
    const draft = makeSessionDraft(
      {
        ...createSession(batch, "review", "review:recover", "2026-11-09"),
        queue: [],
        completed: tasksFor(batch).map((task) => task.id),
        round: 4,
      },
      { answer: "", tokens: [], feedback: null, seconds: 230 },
    );
    expect(completedRecordFromDraft(draft)).toMatchObject({
      id: "review:recover",
      wordIds: batch.map((word) => word.id),
      seconds: 230,
    });
    expect(
      completedRecordFromDraft({
        ...draft,
        completed: draft.completed.slice(1),
      }),
    ).toBeNull();
  });
  it("keeps imported files in their word groups for a new batch", () => {
    const verbs = Array.from({ length: 12 }, (_, index) => ({
      ...batch[0],
      id: `verb-${index}`,
      itemType: "word" as const,
      partOfSpeech: "verb",
    }));
    const collocation = {
      ...batch[0],
      id: "colloc-099",
      itemType: "idiom" as const,
      partOfSpeech: "noun",
    };
    expect(learningGroupOf(collocation)).toBe("collocations");
    expect(learningGroupOf(verbs[0])).toBe("verbs");
    expect(learningGroupOf({ ...collocation, id: "noun-157" })).toBe("nouns");
    expect(learningGroupOf({ ...collocation, id: "sales-001" })).toBe("sales");
    expect(learningGroupOf({ ...collocation, id: "it-001" })).toBe("it");
    expect(learningGroupOf({ ...collocation, id: "toeic-001" })).toBe("toeic");
    expect(learningGroupOf({ ...collocation, id: "toeic500-001" })).toBe("toeic500");
    expect(learningGroupOf({ ...collocation, id: "phrase-001" })).toBe(
      "linking",
    );
    const pool = [...verbs, collocation];
    const selected = selectLearningBatch(
      pool.filter((word) => learningGroupOf(word) === "verbs"),
      "2026-11-08",
    );
    expect(selected).toHaveLength(10);
    expect(selected.every((word) => learningGroupOf(word) === "verbs")).toBe(
      true,
    );
    expect(new Set(selected.map((word) => word.id)).size).toBe(10);
  });
  it("keeps the second completed review when an older progress snapshot arrives", () => {
    const day = "2026-11-08";
    const wordIds = batch.map((word) => word.id);
    const first = {
      id: "review:first",
      mode: "review" as const,
      day,
      wordIds,
      seconds: 180,
      completedAt: "2026-11-08T08:00:00+07:00",
    };
    const second = {
      ...first,
      id: "review:second",
      completedAt: "2026-11-08T09:00:00+07:00",
    };
    const finishedDraft = makeSessionDraft(
      {
        ...createSession(batch, "review", second.id, day),
        queue: [],
        completed: tasksFor(batch).map((task) => task.id),
        round: 4,
      },
      { answer: "", tokens: [], feedback: null, seconds: 180 },
    );
    const old = {
      ...emptyLearning(),
      records: [first],
      activeSession: finishedDraft,
      plans: {
        [day]: [
          { id: first.id, sourceId: "learn:first", wordIds },
          { id: second.id, sourceId: "learn:second", wordIds },
        ],
      },
    };
    const committed = commitBatch(old, second);
    expect(committed.activeSession).toBeNull();
    expect(preserveCompletedBatches(committed, old)).toBe(committed);
    expect(preserveCompletedBatches(old, committed)).toBe(committed);
    expect(pendingReview(committed, day)).toHaveLength(0);
  });
  it("mixes available word types without depending on import order", () => {
    const pool = ["adjective", "verb", "collocation"].flatMap((kind) =>
      Array.from({ length: 12 }, (_, i) => ({
        ...batch[0],
        id: `${kind}-${i}`,
        itemType:
          kind === "collocation" ? ("collocation" as const) : ("word" as const),
        partOfSpeech: kind === "collocation" ? "verb" : kind,
      })),
    );
    const selected = selectLearningBatch(pool, "2026-11-07");
    expect(selected).toHaveLength(10);
    expect(new Set(selected.map((word) => word.id)).size).toBe(10);
    expect(new Set(selected.map((word) => word.id.split("-")[0])).size).toBe(3);
    expect(
      selectLearningBatch([...pool].reverse(), "2026-11-07").map((w) => w.id),
    ).toEqual(selected.map((word) => word.id));
    expect(selectLearningBatch(pool.slice(0, 10), "2026-11-07")).toHaveLength(
      10,
    );
  });
  it("restores the exact question, introduction and typed answer", () => {
    let session = createSession(batch, "learn", "unfinished");
    session = introduceWord(introduceWord(session));
    const draft = makeSessionDraft(
      session,
      { answer: "take", tokens: [2, 0], feedback: false, seconds: 137 },
      1234,
    );
    expect(restoreSession(draft, batch)).toEqual({ ...session, seconds: 137 });
    expect(draft).toMatchObject({
      answer: "take",
      tokens: [2, 0],
      feedback: false,
    });
    expect(restoreSession(draft, batch.slice(1))).toBeNull();
    expect(
      restoreSession(
        { ...draft, queue: [null] } as unknown as typeof draft,
        batch,
      ),
    ).toBeNull();
    expect(restoreSession({ ...draft, updatedAt: NaN }, batch)).toBeNull();
    const saved = checkpointSession(emptyLearning(), draft);
    expect(checkpointSession(saved, { ...draft, updatedAt: 1200 })).toBe(saved);
    expect(
      checkpointSession(
        { ...emptyLearning(), blockedSessionId: draft.attemptId },
        { ...draft, updatedAt: 9999 },
      ).activeSession,
    ).toBeNull();
    expect(
      checkpointSession(
        { ...emptyLearning(), blockedSessionId: draft.attemptId },
        makeSessionDraft(createSession(batch, "learn", "unfinished"), {
          answer: "",
          tokens: [],
          feedback: null,
          seconds: 0,
        }),
      ).activeSession,
    ).not.toBeNull();
    expect(
      commitBatch(saved, {
        id: "unfinished",
        mode: "learn",
        day: "2026-11-07",
        wordIds: batch.map((word) => word.id),
        seconds: 137,
        completedAt: "",
      }).activeSession,
    ).toBeNull();
  });
  it("scrambles seven-word sentences without losing or duplicating tokens", () => {
    const order = shuffledTokens(7, "demo_helpful");
    expect(order).not.toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect([...order].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it("varies the correct meaning's position across same-length word IDs", () => {
    const positions = Array.from({ length: 10 }, (_, index) =>
      shuffledTokens(
        4,
        `batch:adj-${String(index + 1).padStart(3, "0")}:2`,
      ).indexOf(0),
    );
    expect(new Set(positions).size).toBeGreaterThan(1);
    expect(positions.every((position) => position >= 0 && position < 4)).toBe(
      true,
    );
  });
  it("assigns 40 distinct tasks and exactly five of each sentence subtype", () => {
    const tasks = tasksFor(batch);
    expect(new Set(tasks.map((t) => t.id)).size).toBe(40);
    expect(tasks.filter((t) => t.kind === "gap")).toHaveLength(5);
    expect(tasks.filter((t) => t.kind === "arrange")).toHaveLength(5);
  });
  it("keeps a wrong task in the same round after two other questions", () => {
    let s = createSession(batch, "review", "r");
    const id = s.queue[0].id;
    s = advance(s, false);
    expect(s.completed).toHaveLength(0);
    expect(s.queue[2].id).toBe(id);
    expect(s.queue[2].attempt).toBe(1);
    expect(s.round).toBe(1);
  });
  it("refreshes at the tail instead of advancing rounds or creating tasks", () => {
    let s = createSession(batch, "review", "r");
    for (let i = 0; i < 9; i++) s = advance(s, true);
    const id = s.queue[0].id;
    s = advance(s, false);
    expect(s.round).toBe(1);
    expect(s.queue[0]).toMatchObject({ id, refresher: true, attempt: 1 });
    expect(s.completed).toHaveLength(9);
    s = advance(s, true);
    expect(s.round).toBe(2);
    expect(s.queue).toHaveLength(10);
  });
  it("finishes only after all forty tasks and gives no duplicate credit", () => {
    let s = createSession(batch, "review", "r");
    for (let i = 0; i < 40; i++) s = advance(s, true);
    expect(s.completed).toHaveLength(40);
    expect(s.queue).toHaveLength(0);
    expect(advance(s, true).completed).toHaveLength(40);
  });
  it("introduces all ten words before any practice task earns progress", () => {
    let s = createSession(batch, "learn", "l");
    expect(s.queue).toHaveLength(10);
    expect(s.queue.map((task) => task.wordId)).toEqual(batch.map((w) => w.id));
    expect(s.queue.every((task) => task.kind === "listen")).toBe(true);
    for (const word of batch) {
      expect(nextIntroduction(s)?.id).toBe(word.id);
      s = introduceWord(s);
      expect(s.queue[0].wordId).toBe(batch[0].id);
      expect(s.completed).toHaveLength(0);
    }
    expect(nextIntroduction(s)).toBeUndefined();
    expect(introduceWord(s)).toBe(s);
    s = advance(s, true);
    expect(s.completed).toHaveLength(1);
  });
  it("practises new words in four skill rounds without repeating a word immediately", () => {
    let s = createSession(batch, "learn", "l");
    for (let round = 1; round <= 4; round++) {
      expect(s.round).toBe(round);
      expect(s.queue).toHaveLength(10);
      expect(s.queue.map((task) => task.wordId)).toEqual(
        batch.map((word) => word.id),
      );
      expect(s.queue.every((task) => task.round === round)).toBe(true);
      for (let i = 0; i < 10; i++) s = advance(s, true);
    }
    expect(s.completed).toHaveLength(40);
    expect(s.queue).toHaveLength(0);
  });
  it("keeps wrong new-word answers within their skill round", () => {
    let s = createSession(batch, "learn", "l");
    const wrong = s.queue[0].id;
    s = advance(s, false);
    expect(s.queue[2].id).toBe(wrong);
    for (let i = 0; i < 9; i++) s = advance(s, true);
    expect(s.round).toBe(1);
    expect(s.completed).toHaveLength(9);
    expect(s.queue).toHaveLength(1);
    s = advance(s, true);
    expect(s.round).toBe(2);
    expect(s.completed).toHaveLength(10);
  });
  it("migrates an old per-word learning queue while preserving the current answer", () => {
    const oldQueue = tasksFor(batch);
    const oldSession = {
      ...createSession(batch, "learn", "legacy"),
      queue: oldQueue.slice(2),
      completed: oldQueue.slice(0, 2).map((task) => task.id),
      introduced: batch.map((word) => word.id),
    };
    const draft = makeSessionDraft(oldSession, {
      answer: "partial",
      tokens: [],
      feedback: null,
      seconds: 30,
    });
    const restored = restoreSession(draft, batch)!;
    expect(restored.queue[0].id).toBe(oldQueue[2].id);
    expect(restored.completed).toEqual(oldSession.completed);
    expect(restored.queue.slice(1).every((task) => task.round === 1)).toBe(
      true,
    );
    const next = advance(restored, true);
    expect(next.round).toBe(1);
    expect(next.queue[0].round).toBe(1);
    expect(draft.answer).toBe("partial");
    let retried = advance(restored, false);
    expect(retried.queue.every((task) => task.round === 1)).toBe(true);
    for (let i = 0; i < 9; i++) retried = advance(retried, true);
    expect(retried.round).toBe(2);
    for (let i = 0; i < 9; i++) retried = advance(retried, true);
    expect(retried.round).toBe(3);
    expect(retried.queue.some((task) => task.id === oldQueue[2].id)).toBe(true);
  });
  it("starts a saved legacy introduction with the new listening round", () => {
    const legacy = {
      ...createSession(batch, "learn", "old-intro"),
      queue: tasksFor(batch),
    };
    const draft = makeSessionDraft(legacy, {
      answer: "",
      tokens: [],
      feedback: null,
      seconds: 5,
    });
    const restored = restoreSession(draft, batch)!;
    expect(restored.queue).toHaveLength(10);
    expect(restored.queue.every((task) => task.round === 1)).toBe(true);
    expect(nextIntroduction(restored)?.id).toBe(batch[0].id);
  });
  it("review begins directly with listening questions", () => {
    const s = createSession(batch, "review", "r");
    expect(nextIntroduction(s)).toBeUndefined();
    expect(s.queue[0].kind).toBe("listen");
    expect(s.completed).toHaveLength(0);
  });
  it("normalizes case and whitespace, but rejects spelling errors", () => {
    const t = tasksFor(batch)[0];
    expect(grade(batch[0], t, "  PATIENT  ")).toBe(true);
    expect(grade(batch[0], t, "paitent")).toBe(false);
  });
  it("has Vietnam midnight boundaries", () => {
    expect(dayKey(new Date("2026-10-30T16:59:59Z"))).toBe("2026-10-30");
    expect(dayKey(new Date("2026-10-30T17:00:00Z"))).toBe("2026-10-31");
  });
});
describe("assignment, gating and rewards", () => {
  it("does not award new-word credit twice when two tabs finish the same words", () => {
    const record = {
      id: "tab-a",
      mode: "learn" as const,
      day: "2026-10-30",
      wordIds: batch.map((w) => w.id),
      seconds: 100,
      completedAt: "",
    };
    const once = commitBatch(emptyLearning(), record);
    expect(commitBatch(once, record)).toBe(once);
    expect(() => commitBatch(once, { ...record, id: "tab-b" })).toThrow(
      "already completed",
    );
  });
  const day = "2026-10-30";
  const source = {
    id: "old",
    mode: "learn" as const,
    day: "2026-10-28",
    wordIds: batch.map((w) => w.id),
    seconds: 400,
    completedAt: "",
  };
  it("allows optional vocabulary learning freely without blocking on old review", () => {
    const s = { ...emptyLearning(), records: [source] };
    expect(pendingReview(s, day)).toHaveLength(1);
    const next = commitBatch(s, {
      ...source,
      id: "new",
      day,
      wordIds: words.slice(10).map((w) => w.id),
    });
    expect(next.records).toHaveLength(2);
  });
  it("carries unfinished review forward without duplicate source batches", () => {
    let s = { ...emptyLearning(), records: [source] };
    s.plans["2026-10-29"] = planFor(s, "2026-10-29");
    expect(planFor(s, day)).toHaveLength(1);
    expect(planFor(s, day)[0].id).toContain("2026-10-29");
  });
  it("runs daily task via Library review + 4-step Shadowing and feeds pet automatically", () => {
    const yesterday = "2026-12-09";
    const today = "2026-12-10";
    let s = emptyLearning();
    // Save 3 notes during yesterday's Shadowing lesson
    for (let i = 1; i <= 3; i++) {
      s = addLibraryNote(s, {
        id: `note-${i}`,
        text: i === 1 ? batch[0].headword : `phrase ${i}`,
        meaningVi: `nghĩa ${i}`,
        lessonId: "pilot-01",
        lessonTitle: "The Interview Detour",
        lineId: i,
        exampleEn: `We should use ${i === 1 ? batch[0].headword : `phrase ${i}`} in this conversation.`,
        exampleVi: `Chúng ta nên dùng cụm ${i} trong hội thoại này.`,
        savedDay: yesterday,
        createdAt: i * 1000,
      });
    }
    expect(pendingLibraryNotes(s, today)).toHaveLength(3);
    const batches = pendingLibraryBatches(s, today);
    expect(batches).toHaveLength(1);
    expect(batches[0].noteIds).toHaveLength(3);
    expect(dailyStats(s, today, today)).toMatchObject({
      total: 3,
      reviewed: 0,
      tickets: 0,
      required: 2,
      meal: false,
    });

    // Convert notes to practice Words and run a 3-word (12-task) library review session
    const noteWords = pendingLibraryNotes(s, today).map((n) =>
      noteToWord(n, words, s.library || []),
    );
    expect(noteWords[0].bundledAudioId).toBe(batch[0].id);
    expect(noteWords[0].gapTemplate).toContain("{{blank}}");
    expect(noteWords[0].meaningDistractorsVi).toHaveLength(3);

    let libSession = createSession(noteWords, "library-review", batches[0].id, today);
    let safety = 0;
    while (libSession.queue.length && safety++ < 20) {
      libSession = advance(libSession, true);
    }
    expect(libSession.completed).toHaveLength(12);
    const libDraft = makeSessionDraft(libSession, {
      answer: "",
      tokens: [],
      feedback: null,
      seconds: 90,
    });
    expect(restoreSession(libDraft, noteWords)?.words).toHaveLength(3);
    expect(completedRecordFromDraft(libDraft)?.wordIds).toHaveLength(3);

    // Commit library review -> 1/2 tickets, not fed yet
    s = commitLibraryReview(s, {
      id: batches[0].id,
      day: today,
      noteIds: batches[0].noteIds,
      seconds: 90,
      completedAt: `${today}T09:00:00+07:00`,
    });
    expect(pendingLibraryNotes(s, today)).toHaveLength(0);
    expect(dailyStats(s, today, today)).toMatchObject({
      total: 3,
      reviewed: 3,
      tickets: 1,
      required: 2,
      meal: false,
    });

    // Complete 4-step Shadowing -> 2/2 tickets, meal earned, streak = 1
    const afterShadow = commitShadowingRecord(s, {
      id: `shadowing:${today}:lesson-02`,
      lessonId: "lesson-02",
      lessonTitle: "The Rain Check",
      day: today,
      repeats: 1,
      seconds: 480,
      completedAt: `${today}T09:20:00+07:00`,
      avgDictationScore: 91,
    });
    expect(preserveCompletedBatches(afterShadow, s)).toBe(afterShadow);
    expect(dailyStats(afterShadow, today, today)).toMatchObject({
      tickets: 2,
      required: 2,
      meal: true,
      shadowingDone: 1,
    });
    expect(streak(afterShadow, today)).toBe(1);
    expect(petGrowth(afterShadow, today).points).toBeGreaterThanOrEqual(23);

    // Edit & delete library notes safely
    const edited = updateLibraryNote(afterShadow, "note-2", {
      meaningVi: "nghĩa mới",
    });
    expect(edited.library?.find((n) => n.id === "note-2")?.meaningVi).toBe(
      "nghĩa mới",
    );
    const removed = removeLibraryNote(edited, "note-3");
    expect(removed.library).toHaveLength(2);
  });
  it("unlocks Shadowing immediately when there are zero pending library notes", () => {
    const today = "2026-12-10";
    expect(pendingLibraryNotes(emptyLearning(), today)).toHaveLength(0);
    expect(dailyStats(emptyLearning(), today, today)).toMatchObject({
      total: 0,
      required: 1,
      tickets: 0,
      meal: false,
    });
  });
});
describe("publishing validation", () => {
  it("accepts the agreed nested collection format without inventing a CEFR level", () => {
    const result = validateImport({ words: [canonicalDraft], lessons: [] });
    expect(result.words[0].headword).toBe("get along");
    expect(result.words[0].gapAnswers).toEqual(["get along"]);
    expect(result.words[0].cefrLevel).toBe("Unverified");
    expect(result.words[0].status).toBe("draft");
  });
  it("rejects sample content and malformed gap tasks", () => {
    expect(() => validateImport({ words: [words[0]], lessons: [] })).toThrow(
      "Sample",
    );
    expect(() =>
      validateImport({
        words: [
          { ...words[0], id: "real", status: "draft", gapTemplate: "no gap" },
        ],
        lessons: [],
      }),
    ).toThrow("exactly one");
  });
  it("requires a real audio source and distinct distractors", () => {
    expect(() =>
      validateImport({ words: [{ ...words[0], id: "real" }], lessons: [] }),
    ).toThrow("audio source");
    expect(() =>
      validateImport({
        words: [
          {
            ...words[0],
            id: "real",
            meaningDistractorsVi: [words[0].meaningVi, "a", "b"],
          },
        ],
        lessons: [],
      }),
    ).toThrow("distinct");
  });
});
describe("gradual pet growth", () => {
  it("rewards extra effort but cannot reach a milestone in one day", () => {
    const record = {
      id: "a",
      mode: "learn" as const,
      day: "2026-10-30",
      wordIds: batch.map((w) => w.id),
      seconds: 600,
      completedAt: "",
    };
    const first = { ...emptyLearning(), records: [record] };
    const more = { ...first, records: [record, { ...record, id: "b" }] };
    expect(petGrowth(more, record.day).points).toBeGreaterThan(
      petGrowth(first, record.day).points,
    );
    const marathon = {
      ...first,
      records: Array.from({ length: 100 }, (_, i) => ({
        ...record,
        id: String(i),
      })),
    };
    expect(petGrowth(marathon, record.day).milestone).toBe(1);
    expect(petGrowth(marathon, record.day).points).toBe(25);
  });
});
