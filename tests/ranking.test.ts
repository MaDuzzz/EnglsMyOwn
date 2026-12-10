import { describe, expect, it } from "vitest";
import {
  emptyLearning,
  type BatchRecord,
  type LibraryReviewRecord,
  type SavedVocabNote,
  type ShadowingRecord,
} from "../src/lib/model";
import {
  bestStreakOf,
  currentStreakOf,
  metricValue,
  rankedEntries,
  rankingEntry,
  weekStart,
  weeklyLessonsOf,
  weeklyWordsOf,
} from "../src/lib/ranking";

function shadowingDone(day: string, lessonId = "lesson-02"): ShadowingRecord {
  return {
    id: `shadowing:${day}:${lessonId}`,
    lessonId,
    lessonTitle: "The Rain Check",
    day,
    repeats: 1,
    seconds: 420,
    completedAt: `${day}T12:00:00+07:00`,
    avgDictationScore: 92,
  };
}

function libReviewDone(day: string): LibraryReviewRecord {
  return {
    id: `libreview:${day}:0:note-1`,
    day,
    noteIds: ["note-1"],
    seconds: 120,
    completedAt: `${day}T11:30:00+07:00`,
  };
}

function savedNote(id: string, day: string): SavedVocabNote {
  return {
    id,
    text: `phrase ${id}`,
    meaningVi: `nghĩa ${id}`,
    lessonId: "lesson-02",
    lessonTitle: "The Rain Check",
    lineId: 1,
    exampleEn: `This is phrase ${id} in context.`,
    exampleVi: `Đây là cụm ${id}.`,
    savedDay: day,
    createdAt: 1000,
  };
}

function legacyCompleted(day: string, mode: "learn" | "review"): BatchRecord {
  return {
    id: `${mode}:${day}`,
    mode,
    day,
    wordIds: Array.from(
      { length: 10 },
      (_, index) => `${day}-${mode}-${index}`,
    ),
    seconds: 120,
    completedAt: `${day}T12:00:00+07:00`,
  };
}

describe("ranking summaries", () => {
  it("counts Shadowing lessons and Library reviews in Vietnam's Monday week and calendar month", () => {
    const learning = emptyLearning();
    learning.shadowingRecords = [
      shadowingDone("2026-10-31", "pilot-01"),
      shadowingDone("2026-11-01", "lesson-02"),
      shadowingDone("2026-11-02", "lesson-03"),
      shadowingDone("2026-11-04", "lesson-04"),
    ];
    learning.libraryReviews = [libReviewDone("2026-11-04")];
    learning.library = [
      savedNote("n1", "2026-11-01"),
      savedNote("n2", "2026-11-02"),
      savedNote("n3", "2026-11-04"),
    ];
    // Mark n1 & n2 reviewed so they don't block 2026-11-02 / 2026-11-04
    learning.libraryReviews.push({
      id: "libreview:2026-11-02:0:n1",
      day: "2026-11-02",
      noteIds: ["n1"],
      seconds: 60,
      completedAt: "2026-11-02T10:00:00+07:00",
    });
    learning.libraryReviews.push({
      id: "libreview:2026-11-04:1:n2",
      day: "2026-11-04",
      noteIds: ["n2"],
      seconds: 60,
      completedAt: "2026-11-04T10:00:00+07:00",
    });
    const entry = rankingEntry("learner", "Dung", learning, "2026-11-05");
    expect(weekStart("2026-11-01")).toBe("2026-10-26");
    expect(entry).toMatchObject({
      petName: "Mochi",
      petAgeDays: 6,
      petStage: 0,
      weekKey: "2026-11-02",
      // 2 shadowing lessons (50) + 3 library reviews (30) = 80
      weekPoints: 80,
      weekDays: 2,
      weekLessons: 2,
      weekWords: 2,
      monthKey: "2026-11",
      monthLessons: 3,
      monthWords: 3,
      bestStreak: 3,
      currentStreak: 1,
      lastGoalDay: "2026-11-04",
    });
    expect(bestStreakOf(learning, "2026-11-05").best).toBe(3);
    expect(metricValue(entry, "lessons", "2026-12-01")).toBe(0);
    expect(metricValue(entry, "points", "2026-11-09")).toBe(0);
    expect(metricValue(entry, "streak", "2026-12-01")).toBe(3);
    expect(weeklyLessonsOf(entry, "2026-11-09")).toBe(0);
    expect(weeklyWordsOf(entry, "2026-11-09")).toBe(0);
    expect(currentStreakOf(entry, "2026-11-06")).toBe(0);
  });

  it("publishes pet identity and calendar age independently of streak", () => {
    const learning = emptyLearning();
    learning.pet = { name: "  Zu zù  ", gender: "female", species: "lion" };
    learning.shadowingRecords = [shadowingDone("2026-01-01", "pilot-01")];
    const entry = rankingEntry("learner", "Dung", learning, "2026-11-11");
    expect(entry.appearance).toBe("lioness");
    expect(entry.petName).toBe("Zu zù");
    expect(entry.petAgeDays).toBe(315);
    expect(entry.bestStreak).toBe(1);
    expect(entry.currentStreak).toBe(0);
  });

  it("preserves legacy historical streak and gives equal scores the same rank", () => {
    const learning = emptyLearning();
    const days = ["2026-11-01", "2026-11-02", "2026-11-03"];
    learning.records = days.map((day) => legacyCompleted(day, "learn"));
    days.forEach((day) => {
      learning.plans[day] = [];
    });
    const a = rankingEntry("a", "A", learning, "2026-11-10");
    const b = { ...a, uid: "b", displayName: "B" };
    const c = { ...a, uid: "c", displayName: "C", bestStreak: 1 };
    expect(a.bestStreak).toBe(3);
    expect(a.currentStreak).toBe(0);
    expect(
      rankedEntries([c, b, a], "streak", "2026-11-10").map(
        (entry) => entry.rank,
      ),
    ).toEqual([1, 1, 3]);
  });
});
