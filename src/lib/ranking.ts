import {
  completedGoalDays,
  libraryNotesOf,
  libraryReviewsOf,
  petGrowth,
  previousDay,
  shadowingRecordsOf,
  streak,
  type Learning,
} from "./model";
import { appearanceOf, growthStage } from "./pets";

export type RankingMetric = "points" | "streak" | "lessons";
export type RankingEntry = {
  uid: string;
  displayName: string;
  appearance: "cat" | "dog" | "lion" | "lioness" | "tiger";
  petStage: number;
  petName?: string;
  petAgeDays?: number;
  weekKey: string;
  weekPoints: number;
  weekDays: number;
  weekWords: number;
  weekLessons?: number;
  monthKey: string;
  monthWords: number;
  monthLessons?: number;
  bestStreak: number;
  currentStreak: number;
  lastGoalDay: string;
  updatedDay: string;
};

export function weekStart(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

export function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export function bestStreakOf(
  data: Learning,
  today?: string,
): {
  best: number;
  lastGoalDay: string;
} {
  const days = completedGoalDays(data, today);
  let best = 0;
  let run = 0;
  let previous = "";
  for (const day of days) {
    run = previous === previousDay(day) ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return { best, lastGoalDay: previous };
}

export function rankingEntry(
  uid: string,
  displayName: string,
  data: Learning,
  today: string,
): RankingEntry {
  const weekKey = weekStart(today);
  const monthKey = today.slice(0, 7);
  const uniqueShadowing = [
    ...new Map(
      shadowingRecordsOf(data).map((record) => [record.id, record]),
    ).values(),
  ];
  const uniqueLibReviews = [
    ...new Map(
      libraryReviewsOf(data).map((record) => [record.id, record]),
    ).values(),
  ];
  const weeklyShadowing = uniqueShadowing.filter(
    (record) => record.day >= weekKey && record.day <= today,
  );
  const monthlyShadowing = uniqueShadowing.filter(
    (record) => record.day.startsWith(monthKey) && record.day <= today,
  );
  const weeklyLibReviews = uniqueLibReviews.filter(
    (record) => record.day >= weekKey && record.day <= today,
  );
  const notes = libraryNotesOf(data);
  const weeklyNotes = notes.filter(
    (note) => note.savedDay >= weekKey && note.savedDay <= today,
  );
  const monthlyNotes = notes.filter(
    (note) => note.savedDay.startsWith(monthKey) && note.savedDay <= today,
  );
  const { best, lastGoalDay } = bestStreakOf(data, today);
  const growth = petGrowth(data, today);
  const weekDays = new Set([
    ...weeklyShadowing.map((record) => record.day),
    ...weeklyLibReviews.map((record) => record.day),
  ]).size;
  return {
    uid,
    displayName: displayName.trim().slice(0, 40) || "Learner",
    appearance: appearanceOf(data.pet),
    petStage: growthStage(growth.points).index,
    petName: data.pet.name.trim().slice(0, 24) || "Mochi",
    petAgeDays: growth.ageDays,
    weekKey,
    weekPoints: weeklyShadowing.length * 25 + weeklyLibReviews.length * 10,
    weekDays,
    weekWords: weeklyNotes.length,
    weekLessons: weeklyShadowing.length,
    monthKey,
    monthWords: monthlyNotes.length,
    monthLessons: monthlyShadowing.length,
    bestStreak: best,
    currentStreak: streak(data, today),
    lastGoalDay,
    updatedDay: today,
  };
}

export function metricValue(
  entry: RankingEntry,
  metric: RankingMetric,
  today: string,
): number {
  if (metric === "streak") return entry.bestStreak;
  if (metric === "lessons")
    return entry.monthKey === today.slice(0, 7) ? entry.monthLessons || 0 : 0;
  return entry.weekKey === weekStart(today) ? entry.weekPoints : 0;
}

export function currentStreakOf(entry: RankingEntry, today: string): number {
  return entry.lastGoalDay === today || entry.lastGoalDay === previousDay(today)
    ? entry.currentStreak
    : 0;
}

export function weeklyLessonsOf(entry: RankingEntry, today: string): number {
  return entry.weekKey === weekStart(today) ? entry.weekLessons || 0 : 0;
}

export function weeklyWordsOf(entry: RankingEntry, today: string): number {
  return entry.weekKey === weekStart(today) ? entry.weekWords : 0;
}

export function rankedEntries(
  entries: RankingEntry[],
  metric: RankingMetric,
  today: string,
) {
  const ordered = [...entries].sort(
    (a, b) =>
      metricValue(b, metric, today) - metricValue(a, metric, today) ||
      a.displayName.localeCompare(b.displayName) ||
      a.uid.localeCompare(b.uid),
  );
  return ordered.map((entry, index) => ({
    ...entry,
    rank:
      index > 0 &&
      metricValue(entry, metric, today) ===
        metricValue(ordered[index - 1], metric, today)
        ? ordered.findIndex(
            (candidate) =>
              metricValue(candidate, metric, today) ===
              metricValue(entry, metric, today),
          ) + 1
        : index + 1,
  }));
}
