import type { RichVocabulary } from "./vocabulary";
import type { PetSpecies } from "./pets";
export type Mode = "review" | "learn" | "library-review";
export type Word = RichVocabulary & {
  sourceRef?: string;
  cefrSource?: string;
  bundledAudioId?: string;
  id: string;
  headword: string;
  partOfSpeech: string;
  cefrLevel: string;
  topic: string;
  meaningEn: string;
  meaningVi: string;
  ipaUS: string;
  ipaUK: string;
  audioUS?: string;
  audioUK?: string;
  commonPattern: string;
  exampleEn: string;
  exampleVi: string;
  gapTemplate: string;
  acceptedSpellings: string[];
  gapAnswers: string[];
  recallPromptVi: string;
  recallAnswers: string[];
  gapExplanationVi?: string;
  recallExplanationVi?: string;
  sentenceTokens?: string[];
  arrangementAnswers?: string[];
  meaningDistractorsVi: string[];
  status: "published" | "draft";
};
export type Lesson = {
  id: string;
  title: string;
  topic: string;
  level: string;
  duration: string;
  driveFileId: string;
  palette: string;
  lines: { id: string; time: string; en: string; vi: string }[];
  status: "published" | "draft";
};
export type BatchRecord = {
  id: string;
  mode: Mode;
  day: string;
  wordIds: string[];
  seconds: number;
  completedAt: string;
};
export type Requirement = { id: string; sourceId: string; wordIds: string[] };
export type SavedVocabNote = {
  id: string;
  text: string;
  meaningVi: string;
  lessonId: string;
  lessonTitle: string;
  lineId: number;
  exampleEn: string;
  exampleVi: string;
  savedDay: string;
  catalogWordId?: string;
  ipaUS?: string;
  ipaUK?: string;
  partOfSpeech?: string;
  createdAt: number;
};
export type LibraryRequirement = {
  id: string;
  day: string;
  noteIds: string[];
};
export type LibraryReviewRecord = {
  id: string;
  day: string;
  noteIds: string[];
  seconds: number;
  completedAt: string;
};
export type ShadowingRecord = {
  id: string;
  lessonId: string;
  lessonTitle: string;
  day: string;
  repeats: number;
  seconds: number;
  completedAt: string;
  avgDictationScore?: number;
  savedNoteCount?: number;
};
export type VideoProgress = {
  step: number;
  listens: number;
  watches: number;
  saved: string[];
  drafts: Record<string, string>;
  muted: boolean;
  quizDone: string[];
  completed: boolean;
};
export type Learning = {
  records: BatchRecord[];
  plans: Record<string, Requirement[]>;
  videos: Record<string, VideoProgress>;
  savedVideos: string[];
  pet: {
    name: string;
    color: string;
    gender: string;
    pattern: string;
    species?: PetSpecies;
  };
  activeSession?: SessionDraft | null;
  blockedSessionId?: string;
  library?: SavedVocabNote[];
  libraryReviews?: LibraryReviewRecord[];
  shadowingRecords?: ShadowingRecord[];
};
export const emptyLearning = (): Learning => ({
  records: [],
  plans: {},
  videos: {},
  savedVideos: [],
  pet: {
    name: "Mochi",
    color: "cream",
    gender: "unspecified",
    pattern: "solid",
  },
  activeSession: null,
  library: [],
  libraryReviews: [],
  shadowingRecords: [],
});
export const emptyVideo = (): VideoProgress => ({
  step: 0,
  listens: 0,
  watches: 0,
  saved: [],
  drafts: {},
  muted: false,
  quizDone: [],
  completed: false,
});
export function dayKey(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
export function previousDay(day: string): string {
  return new Date(new Date(day + "T00:00:00Z").getTime() - 86400000)
    .toISOString()
    .slice(0, 10);
}
export function planFor(s: Learning, day: string): Requirement[] {
  if (s.plans[day]) return s.plans[day];
  const done = new Set(s.records.map((r) => r.id));
  const pending = Object.entries(s.plans)
    .filter(([d]) => d < day)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, rs]) => rs)
    .filter((r) => !done.has(r.id));
  const sources = s.records.filter((r) => r.mode === "learn" && r.day < day);
  const dates = [
    ...new Set(sources.map((r) => r.day).filter((d) => d < previousDay(day))),
  ].sort();
  const seed = [...day].reduce((a, c) => a * 31 + c.charCodeAt(0), 0) >>> 0;
  const older = dates.length ? dates[seed % dates.length] : undefined;
  const chosen = sources
    .filter((r) => r.day === previousDay(day) || r.day === older)
    .map((r) => ({
      id: `review:${day}:${r.id}`,
      sourceId: r.id,
      wordIds: r.wordIds,
    }));
  const seen = new Set<string>();
  return [...pending, ...chosen].filter((r) => {
    if (seen.has(r.sourceId)) return false;
    seen.add(r.sourceId);
    return true;
  });
}
export function pendingReview(s: Learning, day = dayKey()) {
  const done = new Set(s.records.map((r) => r.id));
  return planFor(s, day).filter((r) => !done.has(r.id));
}
export function libraryNotesOf(s: Learning): SavedVocabNote[] {
  return Array.isArray(s.library) ? s.library : [];
}
export function libraryReviewsOf(s: Learning): LibraryReviewRecord[] {
  return Array.isArray(s.libraryReviews) ? s.libraryReviews : [];
}
export function shadowingRecordsOf(s: Learning): ShadowingRecord[] {
  return Array.isArray(s.shadowingRecords) ? s.shadowingRecords : [];
}
export function reviewedNoteIds(s: Learning): Set<string> {
  return new Set(libraryReviewsOf(s).flatMap((r) => r.noteIds));
}
export function pendingLibraryNotes(
  s: Learning,
  day = dayKey(),
): SavedVocabNote[] {
  const reviewed = reviewedNoteIds(s);
  return libraryNotesOf(s)
    .filter((note) => note.savedDay < day && !reviewed.has(note.id))
    .sort(
      (a, b) =>
        a.savedDay.localeCompare(b.savedDay) ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );
}
export function pendingLibraryBatches(
  s: Learning,
  day = dayKey(),
  chunkSize = 10,
): LibraryRequirement[] {
  const notes = pendingLibraryNotes(s, day);
  if (!notes.length) return [];
  const batches: LibraryRequirement[] = [];
  for (let i = 0; i < notes.length; i += chunkSize) {
    const slice = notes.slice(i, i + chunkSize);
    batches.push({
      id: `libreview:${day}:${batches.length}:${slice[0].id}`,
      day,
      noteIds: slice.map((note) => note.id),
    });
  }
  return batches;
}
export function addLibraryNote(s: Learning, note: SavedVocabNote): Learning {
  const existing = libraryNotesOf(s);
  const key = `${note.lessonId}:${note.lineId}:${normalize(note.text)}`;
  const index = existing.findIndex(
    (item) => `${item.lessonId}:${item.lineId}:${normalize(item.text)}` === key,
  );
  if (index >= 0) {
    const updated = [...existing];
    updated[index] = {
      ...existing[index],
      meaningVi: note.meaningVi,
      text: note.text,
      catalogWordId: note.catalogWordId ?? existing[index].catalogWordId,
      ipaUS: note.ipaUS ?? existing[index].ipaUS,
      ipaUK: note.ipaUK ?? existing[index].ipaUK,
      partOfSpeech: note.partOfSpeech ?? existing[index].partOfSpeech,
    };
    return { ...s, library: updated };
  }
  return { ...s, library: [...existing, note] };
}
export function updateLibraryNote(
  s: Learning,
  id: string,
  patch: { text?: string; meaningVi?: string },
): Learning {
  return {
    ...s,
    library: libraryNotesOf(s).map((note) =>
      note.id === id
        ? {
            ...note,
            ...(patch.text !== undefined ? { text: patch.text.trim() } : {}),
            ...(patch.meaningVi !== undefined
              ? { meaningVi: patch.meaningVi.trim() }
              : {}),
          }
        : note,
    ),
  };
}
export function removeLibraryNote(s: Learning, id: string): Learning {
  return {
    ...s,
    library: libraryNotesOf(s).filter((note) => note.id !== id),
  };
}
export function findCatalogMatch(
  text: string,
  catalog: Word[],
): Word | undefined {
  const target = normalize(text);
  if (!target) return undefined;
  return catalog.find(
    (word) =>
      normalize(word.headword) === target ||
      word.acceptedSpellings.some((spelling) => normalize(spelling) === target),
  );
}
const FALLBACK_DISTRACTORS_VI = [
  "xác nhận lịch hẹn",
  "đưa ra quyết định",
  "thay đổi kế hoạch",
  "giải quyết vấn đề",
  "đạt được thỏa thuận",
  "bắt kịp tiến độ",
];
function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
export function noteToWord(
  note: SavedVocabNote,
  catalog: Word[],
  allNotes: SavedVocabNote[] = [],
): Word {
  const matched =
    (note.catalogWordId
      ? catalog.find((word) => word.id === note.catalogWordId)
      : undefined) || findCatalogMatch(note.text, catalog);
  const cleanText = note.text.trim();
  const exampleEn = (note.exampleEn || matched?.exampleEn || cleanText).trim();
  const exampleVi = (note.exampleVi || matched?.exampleVi || note.meaningVi).trim();

  // Build gap template by replacing the saved phrase inside the shadowing sentence.
  const escaped = escapeRegex(cleanText);
  const wordBoundary = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
  const plainMatch = new RegExp(escaped, "i");
  const found = exampleEn.match(wordBoundary) || exampleEn.match(plainMatch);
  const gapTemplate = found
    ? exampleEn.replace(found[0], "{{blank}}")
    : `${exampleEn} ({{blank}})`;
  const gapAnswers = [
    ...new Set([found?.[0], cleanText].filter((v): v is string => Boolean(v))),
  ];

  // Collect 3 unique Vietnamese distractors distinct from note.meaningVi.
  const targetMeaning = normalize(note.meaningVi);
  const distractorPool: string[] = [];
  const pushMeaning = (candidate?: string) => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    const norm = normalize(trimmed);
    if (norm === targetMeaning) return;
    if (distractorPool.some((item) => normalize(item) === norm)) return;
    distractorPool.push(trimmed);
  };
  if (matched) matched.meaningDistractorsVi.forEach(pushMeaning);
  for (const other of allNotes) {
    if (other.id !== note.id) pushMeaning(other.meaningVi);
  }
  const seed = [...note.id].reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7) >>> 0;
  if (catalog.length) {
    for (let i = 0; i < catalog.length && distractorPool.length < 6; i++) {
      pushMeaning(catalog[(seed + i * 7) % catalog.length]?.meaningVi);
    }
  }
  FALLBACK_DISTRACTORS_VI.forEach(pushMeaning);

  const spellings = [
    ...new Set([cleanText, ...(matched?.acceptedSpellings || [])]),
  ];
  return {
    id: note.id,
    bundledAudioId: matched?.id,
    headword: cleanText,
    partOfSpeech: note.partOfSpeech || matched?.partOfSpeech || "phrase",
    cefrLevel: matched?.cefrLevel || "B1",
    topic: note.lessonTitle || matched?.topic || "Shadowing",
    meaningEn: matched?.meaningEn || exampleEn,
    meaningVi: note.meaningVi.trim(),
    ipaUS: note.ipaUS || matched?.ipaUS || "",
    ipaUK: note.ipaUK || matched?.ipaUK || "",
    audioUS: matched?.audioUS,
    audioUK: matched?.audioUK,
    pronunciation: matched?.pronunciation,
    audioMode: "on-demand",
    commonPattern: matched?.commonPattern || cleanText,
    exampleEn,
    exampleVi,
    gapTemplate,
    acceptedSpellings: spellings,
    gapAnswers,
    recallPromptVi: note.meaningVi.trim(),
    recallAnswers: spellings,
    meaningDistractorsVi: distractorPool.slice(0, 3),
    status: "published",
  };
}
export function legacyDailyMeal(s: Learning, day: string): boolean {
  if (!s.plans[day]) return false;
  const done = new Set(s.records.map((r) => r.id));
  const reviewed = s.plans[day].every((r) => done.has(r.id));
  const learned = s.records.some((r) => r.day === day && r.mode === "learn");
  return reviewed && learned;
}
export function dailyStats(s: Learning, day = dayKey(), currentDay = dayKey()) {
  const pendingNotes = pendingLibraryNotes(s, day);
  const pendingBatches = pendingLibraryBatches(s, day);
  const doneLibReviews = libraryReviewsOf(s).filter((r) => r.day === day);
  const reviewedWords = doneLibReviews.reduce(
    (sum, r) => sum + r.noteIds.length,
    0,
  );
  const totalReviewWords = reviewedWords + pendingNotes.length;
  const totalReviewBatches = doneLibReviews.length + pendingBatches.length;
  const shadowingDone = shadowingRecordsOf(s).filter((r) => r.day === day).length;
  const required = totalReviewBatches + 1;
  const tickets = doneLibReviews.length + Math.min(shadowingDone, 1);
  const newMeal = pendingBatches.length === 0 && shadowingDone > 0;
  const legacyMeal = day < currentDay && legacyDailyMeal(s, day);
  return {
    total: totalReviewWords,
    reviewed: reviewedWords,
    pendingBatches: pendingBatches.length,
    shadowingDone,
    tickets: legacyMeal && !newMeal ? required : tickets,
    required,
    meal: newMeal || legacyMeal,
    learned: shadowingDone,
  };
}
export function commitLibraryReview(
  s: Learning,
  record: LibraryReviewRecord,
): Learning {
  const existing = libraryReviewsOf(s);
  if (existing.some((r) => r.id === record.id)) return s;
  if (!record.noteIds.length)
    throw Error("A library review must contain at least one saved word.");
  return {
    ...s,
    libraryReviews: [...existing, record],
    activeSession: s.activeSession?.id === record.id ? null : s.activeSession,
  };
}
export function commitShadowingRecord(
  s: Learning,
  record: ShadowingRecord,
): Learning {
  const existing = shadowingRecordsOf(s);
  if (existing.some((r) => r.id === record.id)) return s;
  return {
    ...s,
    shadowingRecords: [...existing, record],
  };
}
export function commitBatch(s: Learning, record: BatchRecord): Learning {
  if (s.records.some((r) => r.id === record.id)) return s;
  if (record.wordIds.length !== 10 || new Set(record.wordIds).size !== 10)
    throw Error("A batch must contain ten unique words.");
  if (
    record.mode === "learn" &&
    record.wordIds.some((id) => learnedIds(s).has(id))
  )
    throw Error(
      "These words were already completed in another session. Return to Words to choose a fresh batch.",
    );
  return {
    ...s,
    records: [...s.records, record],
    activeSession: s.activeSession?.id === record.id ? null : s.activeSession,
  };
}
// Completed batches, library reviews, and shadowing records are append-only.
// A delayed Firestore snapshot must not erase work this device already saved.
export function preserveCompletedBatches(
  current: Learning,
  incoming: Learning,
): Learning {
  const incomingIds = new Set(incoming.records.map((record) => record.id));
  const incomingLibIds = new Set(
    libraryReviewsOf(incoming).map((record) => record.id),
  );
  const incomingShadowIds = new Set(
    shadowingRecordsOf(incoming).map((record) => record.id),
  );
  if (
    current.records.some((record) => !incomingIds.has(record.id)) ||
    libraryReviewsOf(current).some((record) => !incomingLibIds.has(record.id)) ||
    shadowingRecordsOf(current).some(
      (record) => !incomingShadowIds.has(record.id),
    )
  )
    return current;
  return incoming;
}
export const normalize = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[‘’]/g, "'")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en");
export function shuffledTokens(length: number, seedText: string): number[] {
  const order = Array.from({ length }, (_, i) => i);
  let seed =
    [...seedText].reduce((n, c) => Math.imul(n, 31) + c.charCodeAt(0), 17) >>>
    0;
  for (let i = length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (length > 1 && order.every((value, i) => value === i))
    [order[0], order[1]] = [order[1], order[0]];
  return order;
}
export type Task = {
  id: string;
  wordId: string;
  kind: "listen" | "gap" | "arrange" | "meaning" | "recall";
  round: number;
  refresher?: boolean;
  attempt?: number;
};
export type Session = {
  id: string;
  attemptId: string;
  mode: Mode;
  day: string;
  words: Word[];
  queue: Task[];
  completed: string[];
  introduced: string[];
  round: number;
  seconds: number;
};
export type SessionDraft = {
  version: 1;
  id: string;
  attemptId?: string;
  mode: Mode;
  day: string;
  wordIds: string[];
  queue: Task[];
  completed: string[];
  introduced: string[];
  round: number;
  answer: string;
  tokens: number[];
  feedback: boolean | null;
  seconds: number;
  updatedAt: number;
};
export function completedRecordFromDraft(
  draft: SessionDraft,
): BatchRecord | null {
  const validSize =
    draft.mode === "library-review"
      ? Array.isArray(draft.wordIds) &&
        draft.wordIds.length >= 1 &&
        draft.wordIds.length <= 50
      : Array.isArray(draft.wordIds) && draft.wordIds.length === 10;
  const expectedTasks = Array.isArray(draft.wordIds)
    ? draft.wordIds.length * 4
    : 0;
  if (
    draft.version !== 1 ||
    !draft.id ||
    !["review", "learn", "library-review"].includes(draft.mode) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(draft.day) ||
    !validSize ||
    new Set(draft.wordIds).size !== draft.wordIds.length ||
    !draft.wordIds.every((id) => typeof id === "string" && Boolean(id)) ||
    !Array.isArray(draft.completed) ||
    draft.completed.length !== expectedTasks ||
    new Set(draft.completed).size !== expectedTasks ||
    !draft.completed.every((id) => typeof id === "string") ||
    !Number.isFinite(draft.seconds) ||
    draft.seconds < 0 ||
    !Number.isSafeInteger(draft.updatedAt) ||
    draft.updatedAt < 0
  )
    return null;
  return {
    id: draft.id,
    mode: draft.mode,
    day: draft.day,
    wordIds: draft.wordIds,
    seconds: draft.seconds,
    completedAt: new Date(draft.updatedAt).toISOString(),
  };
}

function hash(value: string) {
  let result = 2166136261;
  for (const character of value)
    result = Math.imul(result ^ character.charCodeAt(0), 16777619);
  return result >>> 0;
}
export type LearningGroup =
  | "all"
  | "verbs"
  | "adjectives"
  | "collocations"
  | "nouns"
  | "sales"
  | "it"
  | "toeic"
  | "toeic500"
  | "linking"
  | "other";
export function learningGroupOf(word: Word): Exclude<LearningGroup, "all"> {
  if (/^toeic500[-_]/i.test(word.id)) return "toeic500";
  if (/^toeic[-_]/i.test(word.id)) return "toeic";
  if (/^it[-_]/i.test(word.id)) return "it";
  if (/^sales[-_]/i.test(word.id)) return "sales";
  if (/^phrase[-_]/i.test(word.id)) return "linking";
  if (/^colloc[-_]/i.test(word.id)) return "collocations";
  if (/^adj[-_]/i.test(word.id)) return "adjectives";
  if (/^verb[-_]/i.test(word.id)) return "verbs";
  if (/^noun[-_]/i.test(word.id)) return "nouns";
  if (word.itemType && word.itemType !== "word") return "collocations";
  const part = word.partOfSpeech.toLowerCase();
  if (/adject|\badj\b/.test(part)) return "adjectives";
  if (/\bverb\b/.test(part)) return "verbs";
  if (/\bnoun\b/.test(part)) return "nouns";
  return "other";
}
function wordKind(word: Word) {
  if (word.itemType && word.itemType !== "word") return word.itemType;
  const part = word.partOfSpeech.toLowerCase();
  if (/adject|\badj\b/.test(part)) return "adjective";
  if (/\bverb\b/.test(part)) return "verb";
  if (/\bnoun\b/.test(part)) return "noun";
  if (/\badverb\b/.test(part)) return "adverb";
  return part || "word";
}
export function selectLearningBatch(words: Word[], day: string, size = 10) {
  const groups = new Map<string, Word[]>();
  for (const word of words) {
    const kind = wordKind(word);
    groups.set(kind, [...(groups.get(kind) || []), word]);
  }
  const kinds = [...groups.keys()].sort(
    (a, b) => hash(`${day}:${a}`) - hash(`${day}:${b}`) || a.localeCompare(b),
  );
  for (const [kind, group] of groups)
    group.sort(
      (a, b) =>
        hash(`${day}:${kind}:${a.id}`) - hash(`${day}:${kind}:${b.id}`) ||
        a.id.localeCompare(b.id),
    );
  const selected: Word[] = [];
  while (selected.length < size && kinds.length) {
    for (let i = 0; i < kinds.length && selected.length < size;) {
      const group = groups.get(kinds[i])!;
      const word = group.shift();
      if (word) selected.push(word);
      if (!group.length) kinds.splice(i, 1);
      else i++;
    }
  }
  return selected;
}

export function makeSessionDraft(
  session: Session,
  input: Pick<SessionDraft, "answer" | "tokens" | "feedback" | "seconds">,
  updatedAt = Date.now(),
): SessionDraft {
  return {
    version: 1,
    id: session.id,
    attemptId: session.attemptId,
    mode: session.mode,
    day: session.day,
    wordIds: session.words.map((word) => word.id),
    queue: session.queue,
    completed: session.completed,
    introduced: session.introduced,
    round: session.round,
    ...input,
    updatedAt,
  };
}

export function restoreSession(
  draft: SessionDraft,
  catalog: Word[],
): Session | null {
  const validSize =
    draft?.mode === "library-review"
      ? Array.isArray(draft.wordIds) &&
        draft.wordIds.length >= 1 &&
        draft.wordIds.length <= 50
      : Array.isArray(draft?.wordIds) && draft.wordIds.length === 10;
  const maxTasks = Array.isArray(draft?.wordIds) ? draft.wordIds.length * 4 : 40;
  if (
    draft?.version !== 1 ||
    typeof draft.id !== "string" ||
    !draft.id ||
    (draft.attemptId !== undefined &&
      (typeof draft.attemptId !== "string" || !draft.attemptId)) ||
    !["learn", "review", "library-review"].includes(draft.mode) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(draft.day) ||
    !validSize ||
    !draft.wordIds.every((id) => typeof id === "string") ||
    new Set(draft.wordIds).size !== draft.wordIds.length ||
    !Array.isArray(draft.queue) ||
    draft.queue.length > maxTasks ||
    !draft.queue.every(
      (task) =>
        task &&
        typeof task === "object" &&
        typeof task.id === "string" &&
        typeof task.wordId === "string" &&
        Number.isInteger(task.round) &&
        (task.refresher === undefined || typeof task.refresher === "boolean") &&
        (task.attempt === undefined ||
          (Number.isInteger(task.attempt) &&
            task.attempt >= 0 &&
            task.attempt <= 1000)),
    ) ||
    !Array.isArray(draft.completed) ||
    draft.completed.length > maxTasks ||
    !draft.completed.every((id) => typeof id === "string") ||
    !Array.isArray(draft.introduced) ||
    draft.introduced.length > draft.wordIds.length ||
    !draft.introduced.every((id) => typeof id === "string") ||
    !Number.isInteger(draft.round) ||
    draft.round < 1 ||
    draft.round > 4 ||
    typeof draft.answer !== "string" ||
    draft.answer.length > 500 ||
    !Array.isArray(draft.tokens) ||
    draft.tokens.length > 50 ||
    !draft.tokens.every((token) => Number.isInteger(token) && token >= 0) ||
    ![true, false, null].includes(draft.feedback) ||
    !Number.isFinite(draft.seconds) ||
    draft.seconds < 0 ||
    !Number.isSafeInteger(draft.updatedAt) ||
    draft.updatedAt < 0
  )
    return null;
  const byId = new Map(catalog.map((word) => [word.id, word]));
  const words = draft.wordIds.map((id) => byId.get(id));
  if (words.some((word) => !word)) return null;
  const validTasks = new Map(
    tasksFor(words as Word[]).map((task) => [task.id, task]),
  );
  if (
    draft.queue.some(
      (task) =>
        !validTasks.has(task.id) ||
        validTasks.get(task.id)?.wordId !== task.wordId ||
        validTasks.get(task.id)?.kind !== task.kind ||
        validTasks.get(task.id)?.round !== task.round,
    ) ||
    draft.completed.some((id) => !validTasks.has(id)) ||
    draft.introduced.some((id) => !draft.wordIds.includes(id))
  )
    return null;
  const sessionWords = words as Word[];
  const oldLearningOrder =
    draft.mode === "learn" &&
    (draft.queue.length > 10 ||
      draft.queue.some((task) => task.round !== draft.queue[0]?.round) ||
      (draft.queue[0] && draft.round !== draft.queue[0].round));
  let queue = draft.queue;
  let round = draft.round;
  if (oldLearningOrder) {
    const unfinished = tasksFor(sessionWords).filter(
      (task) => !draft.completed.includes(task.id),
    );
    const firstRound = Math.min(...unfinished.map((task) => task.round));
    const current = draft.introduced.length === 10 ? draft.queue[0] : undefined;
    const roundTasks = unfinished.filter(
      (task) => task.round === firstRound && task.id !== current?.id,
    );
    queue = current ? [current, ...roundTasks] : roundTasks;
    round = queue[0]?.round || firstRound;
  }
  return {
    id: draft.id,
    attemptId: draft.attemptId || draft.id,
    mode: draft.mode,
    day: draft.day,
    words: sessionWords,
    queue,
    completed: draft.completed,
    introduced: draft.introduced,
    round,
    seconds: draft.seconds,
  };
}
export function checkpointSession(
  learning: Learning,
  draft: SessionDraft,
): Learning {
  if (
    learning.records.some((record) => record.id === draft.id) ||
    libraryReviewsOf(learning).some((record) => record.id === draft.id)
  )
    return learning;
  if (learning.blockedSessionId === (draft.attemptId || draft.id))
    return learning;
  if ((learning.activeSession?.updatedAt || 0) > draft.updatedAt)
    return learning;
  return { ...learning, activeSession: draft };
}
export function tasksFor(words: Word[]): Task[] {
  return words.flatMap((w, i) =>
    ["listen", i % 2 === 0 ? "gap" : "arrange", "meaning", "recall"].map(
      (kind, j) => ({
        id: `${w.id}:${j}`,
        wordId: w.id,
        kind: kind as Task["kind"],
        round: j + 1,
      }),
    ),
  );
}
export function createSession(
  words: Word[],
  mode: Mode,
  id: string,
  day = dayKey(),
): Session {
  if (mode === "library-review") {
    if (!words.length || words.length > 50)
      throw Error("A library review needs between 1 and 50 saved words.");
  } else if (words.length !== 10) {
    throw Error("This batch needs ten words.");
  }
  const all = tasksFor(words);
  return {
    id,
    attemptId: crypto.randomUUID(),
    mode,
    day,
    words,
    queue: all.filter((t) => t.round === 1),
    completed: [],
    introduced: [],
    round: 1,
    seconds: 0,
  };
}
export function nextIntroduction(s: Session): Word | undefined {
  if (s.mode !== "learn") return undefined;
  const seen = new Set(s.introduced);
  return s.words.find((word) => !seen.has(word.id));
}
export function introduceWord(s: Session): Session {
  const word = nextIntroduction(s);
  return word ? { ...s, introduced: [...s.introduced, word.id] } : s;
}
export function grade(word: Word, task: Task, answer: string) {
  const expected =
    task.kind === "listen"
      ? word.acceptedSpellings
      : task.kind === "gap"
        ? word.gapAnswers
        : task.kind === "recall"
          ? word.recallAnswers
          : task.kind === "meaning"
            ? [word.meaningVi]
            : word.arrangementAnswers || [word.exampleEn];
  return expected.some((a) => normalize(a) === normalize(answer));
}
export function sentenceParts(word: Word): string[] {
  const tokens = word.sentenceTokens?.length
    ? word.sentenceTokens
    : word.exampleEn.split(/\s+/);
  return tokens.map((token, index) =>
    index === tokens.length - 1 ? token.replace(/[.!?]+$/, "") : token,
  );
}
export function arrangeAnswer(word: Word, parts: string[]): string {
  if (!parts.length) return "";
  return parts.join(" ") + (word.exampleEn.match(/[.!?]+$/)?.[0] || "");
}
export function advance(s: Session, correct: boolean): Session {
  const task = s.queue[0];
  if (!task) return s;
  let queue = s.queue.slice(1);
  let completed = [...s.completed];
  let round = s.round;
  if (correct) {
    if (!completed.includes(task.id)) completed.push(task.id);
  } else if (!queue.length || queue[0].round === task.round) {
    const index = Math.min(2, queue.length);
    queue.splice(index, 0, {
      ...task,
      refresher: index < 2,
      attempt: (task.attempt || 0) + 1,
    });
  }
  const totalTasks = s.words.length * 4;
  if (!queue.length && completed.length < totalTasks) {
    const unfinished = tasksFor(s.words).filter(
      (candidate) => !completed.includes(candidate.id),
    );
    round = Math.min(...unfinished.map((candidate) => candidate.round));
    queue = unfinished.filter((candidate) => candidate.round === round);
  }
  if (queue.length) round = queue[0].round;
  return { ...s, queue, completed, round };
}
export function learnedIds(s: Learning) {
  return new Set(
    s.records.filter((r) => r.mode === "learn").flatMap((r) => r.wordIds),
  );
}
// Pilot tuning: effort adds growth, with a calendar-age ceiling so a pet
// cannot mature in one marathon session. Not an assessment of proficiency.
export function petGrowth(s: Learning, today = dayKey()) {
  const allDays = [
    ...s.records.map((r) => r.day),
    ...shadowingRecordsOf(s).map((r) => r.day),
    ...libraryReviewsOf(s).map((r) => r.day),
  ].sort();
  const first = allDays[0];
  const age = first
    ? Math.max(
        1,
        Math.floor((Date.parse(today) - Date.parse(first)) / 86400000) + 1,
      )
    : 0;
  const legacyEffort = s.records.reduce(
    (sum, r) =>
      sum + (r.mode === "learn" ? 10 : 7) + Math.max(0, r.seconds) / 600,
    0,
  );
  const shadowingEffort = shadowingRecordsOf(s).reduce(
    (sum, r) => sum + 15 + Math.max(0, r.seconds) / 600,
    0,
  );
  const libraryEffort = libraryReviewsOf(s).reduce(
    (sum, r) => sum + 8 + Math.max(0, r.seconds) / 600,
    0,
  );
  const points = Math.min(
    legacyEffort + shadowingEffort + libraryEffort,
    age * 25,
  );
  const milestone = Math.floor(points / 500) + 1;
  return {
    points: Math.floor(points),
    percent: (points % 500) / 5,
    milestone,
    ageDays: age,
  };
}
export function completedGoalDays(s: Learning, today = dayKey()): string[] {
  const candidates = new Set<string>([
    ...Object.keys(s.plans),
    ...shadowingRecordsOf(s).map((r) => r.day),
    ...s.records.filter((r) => r.mode === "learn").map((r) => r.day),
  ]);
  return [...candidates]
    .filter((d) => d <= today && dailyStats(s, d, today).meal)
    .sort();
}
export function streak(s: Learning, day = dayKey()) {
  let count = 0;
  let d = dailyStats(s, day, day).meal ? day : previousDay(day);
  while (dailyStats(s, d, day).meal && count < 10000) {
    count++;
    d = previousDay(d);
  }
  return count;
}
