import programs from "../../design/shadowing/pilot-01-audio/programs.json";

export const shadowingLessonId = "pilot-01";
export const repeatChoices = [1, 3, 5, 7] as const;
export type RepeatCount = (typeof repeatChoices)[number];

export type ShadowingLine = {
  id: number;
  speaker: string;
  text: string;
  translation: string;
  pauseSeconds: number;
};
export type ShadowingLesson = {
  id: string;
  status: "published";
  title: string;
  level: string;
  summary: string;
  warmupDuration: number;
  shadowingDuration: number;
  betweenRoundsSeconds: number;
  programDurations?: Record<"1" | "3" | "5" | "7", number>;
  lines: ShadowingLine[];
  warmupCues: { line: number; start: number; end: number }[];
  shadowingCues: {
    line: number;
    firstStart: number;
    firstEnd: number;
    replayStart: number;
    replayEnd: number;
  }[];
};

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function validateShadowingImport(value: unknown): ShadowingLesson {
  if (!value || typeof value !== "object") throw Error("Choose a Shadowing cues.json file.");
  const source = value as Record<string, unknown>;
  const pilot = source.title === "The Interview Detour" && !source.id;
  const id = pilot ? shadowingLessonId : source.id;
  const level = pilot ? "B1" : source.level;
  const summary = pilot ? "A wrong train before a job interview." : source.summary;
  const betweenRoundsSeconds = pilot ? programs.gapSeconds : source.betweenRoundsSeconds;
  const programDurations = pilot
    ? Object.fromEntries(repeatChoices.map((count) => [String(count),
        programs.programs[String(count) as keyof typeof programs.programs].duration]))
    : source.programDurations;
  const lines = source.lines as ShadowingLine[];
  const warmupCues = source.warmupCues as ShadowingLesson["warmupCues"];
  const shadowingCues = source.shadowingCues as ShadowingLesson["shadowingCues"];
  if (
    typeof id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 64 ||
    typeof source.title !== "string" || !source.title.trim() || source.title.length > 100 ||
    typeof level !== "string" || !/^(A2|B1|B2|C1)$/.test(level) ||
    typeof summary !== "string" || !summary.trim() || summary.length > 180 ||
    !positive(source.warmupDuration) ||
    !positive(source.shadowingDuration) ||
    !positive(betweenRoundsSeconds) || betweenRoundsSeconds > 20 ||
    !programDurations || typeof programDurations !== "object" ||
    !repeatChoices.every((count) => positive(
      (programDurations as Record<string, unknown>)[String(count)])) ||
    !Array.isArray(lines) || lines.length < 8 || lines.length > 40 ||
    !Array.isArray(warmupCues) || warmupCues.length !== lines.length ||
    !Array.isArray(shadowingCues) || shadowingCues.length !== lines.length
  ) throw Error("The Shadowing lesson or timing data is incomplete.");
  for (const count of repeatChoices) {
    const expected = (source.warmupDuration as number) + count * (source.shadowingDuration as number)
      + (count - 1) * (betweenRoundsSeconds as number);
    if (Math.abs((programDurations as Record<string, number>)[String(count)] - expected) > 2)
      throw Error(`The ${count}× audio duration does not match its timing map.`);
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const warmup = warmupCues[index];
    const practice = shadowingCues[index];
    if (
      line?.id !== index + 1 ||
      typeof line.speaker !== "string" ||
      !/^[A-Za-z][A-Za-z '\-]{0,40}$/.test(line.speaker) ||
      typeof line.text !== "string" || !line.text.trim() ||
      typeof line.translation !== "string" || !line.translation.trim() ||
      line.text.length > 300 || line.translation.length > 400 ||
      !positive(line.pauseSeconds) ||
      warmup?.line !== line.id ||
      !positive(warmup.start) || !positive(warmup.end) ||
      warmup.end <= warmup.start || warmup.end > (source.warmupDuration as number) + 0.05 ||
      (index > 0 && warmup.start < warmupCues[index - 1].start) ||
      practice?.line !== line.id ||
      !positive(practice.firstStart) || !positive(practice.firstEnd) ||
      !positive(practice.replayStart) || !positive(practice.replayEnd) ||
      !(practice.firstStart < practice.firstEnd &&
        practice.firstEnd < practice.replayStart &&
        practice.replayStart < practice.replayEnd) ||
      practice.replayEnd > (source.shadowingDuration as number) + 0.05 ||
      (index > 0 && practice.firstStart < shadowingCues[index - 1].replayEnd)
    ) throw Error(`Line ${index + 1} is missing valid text or audio cues.`);
  }
  return {
    id: id as string,
    status: "published",
    title: source.title,
    level: level as string,
    summary: summary as string,
    warmupDuration: source.warmupDuration as number,
    shadowingDuration: source.shadowingDuration as number,
    betweenRoundsSeconds: betweenRoundsSeconds as number,
    programDurations: programDurations as ShadowingLesson["programDurations"],
    lines: lines.map(({ id, speaker, text, translation, pauseSeconds }) => ({
      id, speaker, text, translation, pauseSeconds,
    })),
    warmupCues,
    shadowingCues,
  };
}

export function programDuration(lesson: ShadowingLesson, repeats: RepeatCount) {
  return lesson.programDurations?.[String(repeats) as "1" | "3" | "5" | "7"]
    ?? (lesson.id === shadowingLessonId
      ? programs.programs[String(repeats) as keyof typeof programs.programs].duration
      : lesson.warmupDuration + repeats * lesson.shadowingDuration
        + (repeats - 1) * lesson.betweenRoundsSeconds);
}

export function formatAudioTime(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function shadowingPosition(
  lesson: ShadowingLesson,
  time: number,
  repeats: RepeatCount,
) {
  const clamped = Math.max(0, Math.min(time, programDuration(lesson, repeats)));
  if (clamped < lesson.warmupDuration) {
    const cue = [...lesson.warmupCues].reverse().find((item) => item.start <= clamped);
    return { phase: "warmup" as const, round: 0, line: cue?.line || 1,
      stage: "Listen to the full conversation", remaining: 0 };
  }
  const length = lesson.shadowingDuration + lesson.betweenRoundsSeconds;
  const elapsed = clamped - lesson.warmupDuration;
  const round = Math.min(repeats, Math.floor(elapsed / length) + 1);
  const inside = elapsed - (round - 1) * length;
  if (inside >= lesson.shadowingDuration) {
    return { phase: "practice" as const, round, line: lesson.lines.length,
      stage: "Next round", remaining: Math.max(0, length - inside) };
  }
  const cue = [...lesson.shadowingCues].reverse().find((item) => item.firstStart <= inside)
    || lesson.shadowingCues[0];
  if (inside < cue.firstEnd)
    return { phase: "practice" as const, round, line: cue.line,
      stage: "0.75× Listen", remaining: 0 };
  if (inside < cue.replayStart)
    return { phase: "practice" as const, round, line: cue.line,
      stage: "Your turn", remaining: cue.replayStart - inside };
  if (inside < cue.replayEnd)
    return { phase: "practice" as const, round, line: cue.line,
      stage: "1× Replay", remaining: 0 };
  return { phase: "practice" as const, round, line: cue.line,
    stage: "Next line", remaining: 0 };
}

export const DICTATION_PASS_THRESHOLD = 80;

const CONTRACTIONS: Record<string, string> = {
  "i'm": "i am",
  "i've": "i have",
  "i'll": "i will",
  "i'd": "i would",
  "you're": "you are",
  "you've": "you have",
  "you'll": "you will",
  "you'd": "you would",
  "he's": "he is",
  "he'll": "he will",
  "he'd": "he would",
  "she's": "she is",
  "she'll": "she will",
  "she'd": "she would",
  "it's": "it is",
  "it'll": "it will",
  "we're": "we are",
  "we've": "we have",
  "we'll": "we will",
  "we'd": "we would",
  "they're": "they are",
  "they've": "they have",
  "they'll": "they will",
  "they'd": "they would",
  "that's": "that is",
  "there's": "there is",
  "here's": "here is",
  "what's": "what is",
  "who's": "who is",
  "where's": "where is",
  "let's": "let us",
  "can't": "cannot",
  "cannot": "cannot",
  "won't": "will not",
  "don't": "do not",
  "doesn't": "does not",
  "didn't": "did not",
  "isn't": "is not",
  "aren't": "are not",
  "wasn't": "was not",
  "weren't": "were not",
  "haven't": "have not",
  "hasn't": "has not",
  "hadn't": "had not",
  "wouldn't": "would not",
  "couldn't": "could not",
  "shouldn't": "should not",
  "mustn't": "must not",
  "gonna": "going to",
  "wanna": "want to",
  "gotta": "got to",
};

const NUMBER_WORDS: Record<string, string> = {
  "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
  "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
  "10": "ten", "11": "eleven", "12": "twelve", "13": "thirteen",
  "14": "fourteen", "15": "fifteen", "16": "sixteen", "17": "seventeen",
  "18": "eighteen", "19": "nineteen", "20": "twenty", "30": "thirty",
  "40": "forty", "50": "fifty", "60": "sixty", "70": "seventy",
  "80": "eighty", "90": "ninety", "100": "hundred",
};

function expandSpokenWord(raw: string): string[] {
  const cleaned = raw
    .normalize("NFC")
    .replace(/[‘’`]/g, "'")
    .toLocaleLowerCase("en")
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
  if (!cleaned) return [];
  const mapped = CONTRACTIONS[cleaned] || NUMBER_WORDS[cleaned] || cleaned;
  return mapped
    .replace(/'/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function normalizeDictationTokens(text: string): string[] {
  return text
    .normalize("NFC")
    .replace(/[—–\-/]/g, " ")
    .split(/\s+/)
    .flatMap(expandSpokenWord);
}

export type DictationWordFeedback = {
  text: string;
  matched: boolean;
  keyWord?: boolean;
};

export type DictationResult = {
  score: number;
  passed: boolean;
  matchedCount: number;
  expectedCount: number;
  spokenCount: number;
  missedKeyWords: string[];
  words: DictationWordFeedback[];
};

const LIGHT_FUNCTION_WORDS = new Set([
  "a", "an", "the",
  "to", "of", "in", "on", "at", "for", "with", "by", "as", "from",
  "is", "am", "are", "was", "were", "be", "been", "being",
  "it", "this", "that", "these", "those",
  "i", "you", "he", "she", "we", "they",
  "me", "him", "her", "us", "them",
  "my", "your", "his", "our", "their", "its",
  "and", "or", "so", "oh", "uh", "um", "well", "yeah", "hey",
]);

function isKeyToken(token: string): boolean {
  return !LIGHT_FUNCTION_WORDS.has(token);
}

function charEditDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  const curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function isNearInflection(expected: string, spoken: string): boolean {
  if (expected.length < 4 || spoken.length < 4) return false;
  if (expected[0] !== spoken[0]) return false;
  const maxLen = Math.max(expected.length, spoken.length);
  const dist = charEditDistance(expected, spoken);
  return 1 - dist / maxLen >= 0.8;
}

export function scoreDictation(
  expected: string,
  spoken: string,
): DictationResult {
  const rawDisplayWords = expected.trim().split(/\s+/).filter(Boolean);
  const expectedMapped = rawDisplayWords.map((word) => ({
    raw: word,
    tokens: word
      .replace(/[—–\-/]/g, " ")
      .split(/\s+/)
      .flatMap(expandSpokenWord),
  }));
  const expectedTokens = expectedMapped.flatMap((item) => item.tokens);
  const spokenTokens = normalizeDictationTokens(spoken);

  if (!expectedTokens.length || !spokenTokens.length) {
    const missed = rawDisplayWords
      .filter((_, idx) => expectedMapped[idx].tokens.some(isKeyToken))
      .map((w) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ""));
    return {
      score: 0,
      passed: false,
      matchedCount: 0,
      expectedCount: expectedTokens.length,
      spokenCount: spokenTokens.length,
      missedKeyWords: missed,
      words: rawDisplayWords.map((text, idx) => ({
        text,
        matched: false,
        keyWord: expectedMapped[idx].tokens.some(isKeyToken),
      })),
    };
  }

  const m = expectedTokens.length;
  const n = spokenTokens.length;
  const weights = expectedTokens.map((t) => (isKeyToken(t) ? 4 : 1));
  const totalExpectedWeight = weights.reduce((sum, w) => sum + w, 0);
  const INSERT_COST = 2;

  // Weighted Needleman-Wunsch / Levenshtein alignment
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array(n + 1).fill(0),
  );
  // Unweighted Levenshtein for strict WER check
  const rawDp: number[][] = Array.from({ length: m + 1 }, () =>
    Array(n + 1).fill(0),
  );

  for (let i = m - 1; i >= 0; i--) {
    dp[i][n] = dp[i + 1][n] + weights[i];
    rawDp[i][n] = rawDp[i + 1][n] + 1;
  }
  for (let j = n - 1; j >= 0; j--) {
    dp[m][j] = dp[m][j + 1] + INSERT_COST;
    rawDp[m][j] = rawDp[m][j + 1] + 1;
  }

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const exact = expectedTokens[i] === spokenTokens[j];
      const near =
        !exact &&
        isKeyToken(expectedTokens[i]) &&
        isNearInflection(expectedTokens[i], spokenTokens[j]);
      const subCost = exact ? 0 : near ? weights[i] * 0.35 : weights[i];
      const rawSubCost = exact ? 0 : near ? 0.35 : 1;

      dp[i][j] = Math.min(
        dp[i + 1][j + 1] + subCost,
        dp[i + 1][j] + weights[i],
        dp[i][j + 1] + INSERT_COST,
      );
      rawDp[i][j] = Math.min(
        rawDp[i + 1][j + 1] + rawSubCost,
        rawDp[i + 1][j] + 1,
        rawDp[i][j + 1] + 1,
      );
    }
  }

  // Backtrack weighted alignment to identify exact/near matched expected tokens
  const matchedExpectedIndices = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const exact = expectedTokens[i] === spokenTokens[j];
    const near =
      !exact &&
      isKeyToken(expectedTokens[i]) &&
      isNearInflection(expectedTokens[i], spokenTokens[j]);
    const subCost = exact ? 0 : near ? weights[i] * 0.35 : weights[i];

    if (Math.abs(dp[i][j] - (dp[i + 1][j + 1] + subCost)) < 1e-6) {
      if (exact || near) matchedExpectedIndices.add(i);
      i++;
      j++;
    } else if (Math.abs(dp[i][j] - (dp[i + 1][j] + weights[i])) < 1e-6) {
      i++;
    } else {
      j++;
    }
  }

  const matchedCount = matchedExpectedIndices.size;
  const weightedAccuracy = Math.max(
    0,
    Math.round((1 - dp[0][0] / totalExpectedWeight) * 100),
  );
  const strictWordAccuracy = Math.max(
    0,
    Math.round((1 - rawDp[0][0] / Math.max(m, n)) * 100),
  );

  let cursor = 0;
  let totalKeyWords = 0;
  const missedKeyWords: string[] = [];
  const words: DictationWordFeedback[] = expectedMapped.map((item) => {
    const start = cursor;
    const end = cursor + item.tokens.length;
    cursor = end;
    const keyWord = item.tokens.some(isKeyToken);
    if (keyWord) totalKeyWords++;
    if (!item.tokens.length) return { text: item.raw, matched: true, keyWord: false };
    let matchedInWord = 0;
    for (let k = start; k < end; k++) {
      if (matchedExpectedIndices.has(k)) matchedInWord++;
    }
    const matched = matchedInWord === item.tokens.length;
    if (keyWord && !matched) {
      const cleanedLabel = item.raw.replace(/^[^A-Za-z0-9'’]+|[^A-Za-z0-9'’]+$/g, "");
      if (cleanedLabel) missedKeyWords.push(cleanedLabel);
    }
    return {
      text: item.raw,
      matched,
      keyWord,
    };
  });

  // Strict meaning gate: dropping any core content word in a normal sentence
  // (or >1 in a long sentence with 10+ key words) prevents passing.
  const maxAllowedMissedKeys = totalKeyWords >= 10 ? 1 : 0;
  const keyGateFailed = missedKeyWords.length > maxAllowedMissedKeys;

  let score = Math.min(weightedAccuracy, strictWordAccuracy);
  if (keyGateFailed) {
    const extraMissed = missedKeyWords.length - maxAllowedMissedKeys - 1;
    score = Math.min(score, Math.max(0, 79 - extraMissed * 8));
  }

  return {
    score,
    passed: score > DICTATION_PASS_THRESHOLD && !keyGateFailed,
    matchedCount,
    expectedCount: m,
    spokenCount: n,
    missedKeyWords,
    words,
  };
}

export type ScriptToken = {
  index: number;
  raw: string;
  clean: string;
  leading: string;
  trailing: string;
  selectable: boolean;
};

export function tokenizeScriptLine(text: string): ScriptToken[] {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  return parts.map((raw, index) => {
    const match = /^([^A-Za-z0-9]*)([A-Za-z0-9](?:[A-Za-z0-9'’\-]*[A-Za-z0-9])?)([^A-Za-z0-9]*)$/.exec(raw);
    if (!match) {
      return { index, raw, clean: raw, leading: "", trailing: "", selectable: false };
    }
    return {
      index,
      raw,
      leading: match[1],
      clean: match[2],
      trailing: match[3],
      selectable: true,
    };
  });
}

export function extractSelectedPhrase(
  tokens: ScriptToken[],
  startIndex: number,
  endIndex: number,
): string {
  const from = Math.max(0, Math.min(startIndex, endIndex));
  const to = Math.min(tokens.length - 1, Math.max(startIndex, endIndex));
  const slice = tokens.slice(from, to + 1);
  if (!slice.length) return "";
  if (slice.length === 1) return slice[0].clean;
  return slice
    .map((token, i) => {
      if (i === 0) return token.clean + token.trailing;
      if (i === slice.length - 1) return token.leading + token.clean;
      return token.raw;
    })
    .join(" ")
    .trim();
}
