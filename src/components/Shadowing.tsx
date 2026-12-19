import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { collection, getDocs, query, where } from "firebase/firestore";
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  Lock,
  Mic,
  MicOff,
  Moon,
  Pause,
  RotateCcw,
  Sparkles,
  Sun,
  Ticket,
  Trash2,
  Volume2,
} from "lucide-react";
import { auth, db } from "../lib/firebase";
import {
  DICTATION_PASS_THRESHOLD,
  extractSelectedPhrase,
  formatAudioTime,
  programDuration,
  repeatChoices,
  scoreDictation,
  shadowingPosition,
  tokenizeScriptLine,
  validateShadowingImport,
  type RepeatCount,
  type ShadowingLesson,
} from "../lib/shadowing";
import {
  findCatalogMatch,
  normalize,
  type SavedVocabNote,
  type ShadowingRecord,
  type Word,
} from "../lib/model";
import {
  playAnswerFeedback,
  playCompletionFanfare,
  prepareCompletionAudio,
  releaseFeedbackAudioContext,
  stopFeedbackVoice,
} from "../lib/feedbackAudio";
import {
  AudioDictationRecorder,
  DictationController,
  LiveFluxDictation,
  TranscribeUnavailableError,
  getSpeechRecognitionCtor,
  listAudioInputDevices,
  resetIOSAudioSessionAfterMic,
  setIOSAudioSession,
  supportsAudioRecording,
  supportsLiveStreaming,
  type AudioInputDevice,
  type MicPhase,
} from "../lib/dictation";
import { Button, Empty, Modal, ProgressBar } from "./ui";

type FlowStep = 1 | 2 | 3 | 4;

type SavedFlow = {
  step: FlowStep;
  maxStep: FlowStep;
  listensCompleted: number;
  step3Index: number;
  passedLines: Record<number, number>;
  step4Repeats: RepeatCount;
  step4Time: number;
  seconds: number;
  updatedAt: number;
};

const audioBase =
  import.meta.env.VITE_SHADOWING_API_BASE?.replace(/\/$/, "") || "";

function loadSavedFlow(key: string, lesson: ShadowingLesson): SavedFlow | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "null");
    if (!raw || typeof raw !== "object") return null;
    const step = [1, 2, 3, 4].includes(raw.step) ? (raw.step as FlowStep) : 1;
    const maxStep = [1, 2, 3, 4].includes(raw.maxStep)
      ? (Math.max(step, raw.maxStep) as FlowStep)
      : step;
    const step4Repeats = repeatChoices.includes(raw.step4Repeats)
      ? (raw.step4Repeats as RepeatCount)
      : 1;
    return {
      step,
      maxStep,
      listensCompleted:
        typeof raw.listensCompleted === "number" && raw.listensCompleted >= 0
          ? Math.floor(raw.listensCompleted)
          : 0,
      step3Index:
        typeof raw.step3Index === "number"
          ? Math.max(0, Math.min(lesson.lines.length - 1, raw.step3Index))
          : 0,
      passedLines:
        raw.passedLines && typeof raw.passedLines === "object"
          ? raw.passedLines
          : {},
      step4Repeats,
      step4Time:
        typeof raw.step4Time === "number" && raw.step4Time >= 0
          ? raw.step4Time
          : lesson.warmupDuration,
      seconds:
        typeof raw.seconds === "number" && raw.seconds >= 0 ? raw.seconds : 0,
      updatedAt:
        typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

function formatPracticeEstimate(lesson: ShadowingLesson, repeats: RepeatCount) {
  const practiceTotal =
    repeats * lesson.shadowingDuration +
    (repeats - 1) * lesson.betweenRoundsSeconds;
  return `About ${Math.max(1, Math.round(practiceTotal / 60))} min`;
}

function RepeatOptions({
  lesson,
  value,
  onChange,
}: {
  lesson: ShadowingLesson;
  value: RepeatCount;
  onChange: (choice: RepeatCount) => void;
}) {
  return (
    <div
      className="shadow-repeat-options"
      role="group"
      aria-label="Practice rounds"
    >
      {repeatChoices.map((choice) => (
        <button
          key={choice}
          type="button"
          className={value === choice ? "selected" : ""}
          aria-pressed={value === choice}
          onClick={() => onChange(choice)}
        >
          <b>{choice}×</b>
          <small>{formatPracticeEstimate(lesson, choice)}</small>
        </button>
      ))}
    </div>
  );
}

function Waveform({ active = false }: { active?: boolean }) {
  const heights = [
    8, 12, 18, 27, 38, 29, 22, 42, 62, 78, 55, 39, 28, 20, 31, 46, 27, 18, 12,
    8,
  ];
  return (
    <div
      className={`shadow-wave ${active ? "active" : ""}`}
      aria-hidden="true"
    >
      {heights.map((height, index) => (
        <span key={index} style={{ height }} />
      ))}
    </div>
  );
}

export default function Shadowing({
  demo,
  uid,
  today,
  theme,
  onToggleTheme,
  words,
  library,
  shadowingRecords,
  pendingReviewCount,
  onStartLibraryReview,
  onSaveNote,
  onRemoveNote,
  onCompleteLesson,
  petName,
  dailyStatsInfo,
  onBackToToday,
}: {
  demo: boolean;
  uid: string;
  today: string;
  theme: string;
  onToggleTheme: () => void;
  words: Word[];
  library: SavedVocabNote[];
  shadowingRecords: ShadowingRecord[];
  pendingReviewCount: number;
  onStartLibraryReview: () => void;
  onSaveNote: (note: SavedVocabNote) => Promise<void>;
  onRemoveNote: (noteId: string) => Promise<void>;
  onCompleteLesson: (record: ShadowingRecord) => Promise<boolean>;
  petName: string;
  dailyStatsInfo: { tickets: number; required: number; meal: boolean };
  onBackToToday: () => void;
}) {
  const [lessons, setLessons] = useState<ShadowingLesson[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activeLesson, setActiveLesson] = useState<ShadowingLesson | null>(
    null,
  );
  const [visibleLesson, setVisibleLesson] = useState(0);
  const [flows, setFlows] = useState<Record<string, SavedFlow | null>>({});
  const carouselRef = useRef<HTMLDivElement>(null);

  const keyFor = (id: string) => `engls-shadowing-flow:v1:${uid}:${id}`;
  const flowFor = (lesson: ShadowingLesson) =>
    Object.prototype.hasOwnProperty.call(flows, lesson.id)
      ? flows[lesson.id]
      : loadSavedFlow(keyFor(lesson.id), lesson);

  const completedLessonIds = useMemo(
    () => new Set(shadowingRecords.map((r) => r.lessonId)),
    [shadowingRecords],
  );
  const completedTodayIds = useMemo(
    () =>
      new Set(
        shadowingRecords.filter((r) => r.day === today).map((r) => r.lessonId),
      ),
    [shadowingRecords, today],
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    const promise =
      demo && import.meta.env.DEV
        ? fetch(
            `${import.meta.env.BASE_URL}design/shadowing/pilot-01-audio/cues.json`,
          ).then(async (response) => {
            if (!response.ok)
              throw Error("Local Shadowing pilot cues are missing.");
            return [validateShadowingImport(await response.json())];
          })
        : db
          ? getDocs(
              query(
                collection(db, "shadowingLessons"),
                where("status", "==", "published"),
              ),
            ).then((snapshot) =>
              snapshot.docs
                .map(
                  (item) =>
                    ({ ...item.data(), id: item.id }) as ShadowingLesson,
                )
                .sort((a, b) => a.id.localeCompare(b.id)),
            )
          : Promise.resolve([]);
    void promise
      .then((result) => {
        if (active) setLessons(result);
      })
      .catch((error) => {
        if (active) setLoadError((error as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [demo]);

  useLayoutEffect(() => {
    if (activeLesson || !lessons.length) return;
    const track = carouselRef.current;
    const card = track?.children[visibleLesson] as HTMLElement | undefined;
    if (track && card)
      track.scrollLeft =
        card.offsetLeft - (track.children[0] as HTMLElement).offsetLeft;
  }, [activeLesson, lessons.length]);

  const slideTo = (index: number) => {
    const track = carouselRef.current;
    const card = track?.children[index] as HTMLElement | undefined;
    if (!track || !card) return;
    track.scrollTo({
      left:
        track.scrollLeft +
        card.getBoundingClientRect().left -
        track.getBoundingClientRect().left,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  };

  const updateVisibleLesson = () => {
    const track = carouselRef.current;
    if (!track) return;
    const left = track.getBoundingClientRect().left;
    const cards = Array.from(track.children) as HTMLElement[];
    const nearest = cards.reduce(
      (best, card, index) =>
        Math.abs(card.getBoundingClientRect().left - left) <
        Math.abs(cards[best].getBoundingClientRect().left - left)
          ? index
          : best,
      0,
    );
    setVisibleLesson(nearest);
  };

  const lockedByReview = pendingReviewCount > 0;

  if (activeLesson) {
    return (
      <ShadowingFlow
        key={activeLesson.id}
        lesson={activeLesson}
        demo={demo}
        today={today}
        storageKey={keyFor(activeLesson.id)}
        savedFlow={flowFor(activeLesson)}
        onSavedFlow={(flow) =>
          setFlows((current) => ({ ...current, [activeLesson.id]: flow }))
        }
        words={words}
        lessonNotes={library.filter((n) => n.lessonId === activeLesson.id)}
        onSaveNote={onSaveNote}
        onRemoveNote={onRemoveNote}
        onCompleteLesson={onCompleteLesson}
        onClose={() => setActiveLesson(null)}
        onBackToToday={() => {
          setActiveLesson(null);
          onBackToToday();
        }}
        theme={theme}
        onToggleTheme={onToggleTheme}
        petName={petName}
        dailyStatsInfo={dailyStatsInfo}
      />
    );
  }

  return (
    <>
      <div className="page-intro shadow-intro">
        <span className="eyebrow">DAILY SPEAKING JOURNEY</span>
        <h1>Shadowing</h1>
        <p>Listen deeply, understand every line, dictate, and speak smoothly.</p>
      </div>

      {lockedByReview && (
        <section className="card shadow-gate-card" role="region" aria-label="Library review required">
          <div className="shadow-gate-icon">
            <Lock size={22} />
          </div>
          <div>
            <span className="eyebrow">STEP BEFORE SHADOWING</span>
            <h2>Review your saved Library words first</h2>
            <p className="muted">
              You have <b>{pendingReviewCount}</b> saved{" "}
              {pendingReviewCount === 1 ? "word" : "words"} from earlier
              Shadowing lessons waiting for review. Finish them to unlock
              today’s Shadowing lesson.
            </p>
          </div>
          <Button onClick={onStartLibraryReview}>
            Start Library review <ArrowRight size={18} />
          </Button>
        </section>
      )}

      {loadError && (
        <p role="alert" className="error">
          {loadError}
        </p>
      )}

      {loading ? (
        <div className="card shadow-library-card">
          Getting your listening space ready…
        </div>
      ) : lessons.length ? (
        <>
          <div className="shadow-carousel">
            <div className="shadow-carousel-heading">
              <div>
                <span className="eyebrow">CHOOSE A LESSON</span>
                <strong>
                  {visibleLesson + 1} / {lessons.length}
                </strong>
              </div>
              <div className="shadow-carousel-actions">
                <button
                  type="button"
                  aria-label="Previous lesson"
                  disabled={visibleLesson === 0}
                  onClick={() => slideTo(visibleLesson - 1)}
                >
                  <ChevronLeft size={21} />
                </button>
                <button
                  type="button"
                  aria-label="Next lesson"
                  disabled={visibleLesson === lessons.length - 1}
                  onClick={() => slideTo(visibleLesson + 1)}
                >
                  <ChevronRight size={21} />
                </button>
              </div>
            </div>
            <div
              className="shadow-carousel-track"
              ref={carouselRef}
              onScroll={updateVisibleLesson}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  slideTo(Math.min(visibleLesson + 1, lessons.length - 1));
                }
                if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  slideTo(Math.max(visibleLesson - 1, 0));
                }
              }}
              role="region"
              aria-roledescription="carousel"
              aria-label="Shadowing lessons"
              tabIndex={0}
            >
              {lessons.map((lesson, index) => {
                const saved = flowFor(lesson);
                const doneToday = completedTodayIds.has(lesson.id);
                const doneBefore = completedLessonIds.has(lesson.id);
                const savedCount = library.filter(
                  (n) => n.lessonId === lesson.id,
                ).length;
                return (
                  <section
                    className="card shadow-library-card shadow-carousel-card"
                    key={lesson.id}
                    aria-label={`${index + 1} of ${lessons.length}: ${lesson.title}`}
                  >
                    <Waveform />
                    <div className="shadow-card-badges">
                      <span className="pill">
                        {lesson.level} · {lesson.lines.length} lines ·{" "}
                        {formatAudioTime(lesson.warmupDuration)}
                      </span>
                      {doneToday ? (
                        <span className="pill pill-done">
                          <Check size={13} /> Done today
                        </span>
                      ) : doneBefore ? (
                        <span className="pill">Completed before</span>
                      ) : null}
                    </div>
                    <h2>{lesson.title}</h2>
                    <p>{lesson.summary}</p>
                    <div className="shadow-phase-chips">
                      <span>1 · Listen 3×</span>
                      <span>2 · Bilingual & Save</span>
                      <span>3 · Dictation &gt;80%</span>
                      <span>4 · Full Shadowing</span>
                    </div>
                    {savedCount > 0 && (
                      <p className="small muted">
                        <Bookmark size={14} style={{ verticalAlign: "-2px" }} />{" "}
                        {savedCount} {savedCount === 1 ? "word" : "words"} saved
                        in your Library
                      </p>
                    )}
                    {saved && (
                      <p className="shadow-resume-note">
                        In progress · Step {saved.step} of 4
                        {saved.step === 1
                          ? ` (${saved.listensCompleted}/3 listens)`
                          : saved.step === 3
                            ? ` (${Object.keys(saved.passedLines).length}/${lesson.lines.length} lines passed)`
                            : ""}
                      </p>
                    )}
                    <Button
                      disabled={lockedByReview}
                      onClick={() => setActiveLesson(lesson)}
                    >
                      {lockedByReview ? (
                        <>
                          <Lock size={17} /> Review Library first
                        </>
                      ) : saved ? (
                        <>
                          Resume Step {saved.step} <ArrowRight size={18} />
                        </>
                      ) : (
                        <>
                          Start 4-step lesson <ArrowRight size={18} />
                        </>
                      )}
                    </Button>
                  </section>
                );
              })}
            </div>
          </div>

          <section className="card shadow-how">
            <h2>4-Step Daily Shadowing Flow</h2>
            <p>
              <b>1</b> Listen to the full audio 3 times (choose to replay once
              more or move on)
            </p>
            <p>
              <b>2</b> Read the bilingual script line by line & tap words/phrases
              to save to your Library
            </p>
            <p>
              <b>3</b> Shadow each sentence with Dictation until similarity is
              over 80%
            </p>
            <p>
              <b>4</b> Complete full-lesson Shadowing (1×, 3×, 5×, or 7×) to
              earn today’s daily meal
            </p>
          </section>
        </>
      ) : (
        <Empty title="The next story is on its way">
          The administrator can publish a Shadowing lesson from Your studio.
        </Empty>
      )}
    </>
  );
}

function ShadowingFlow({
  lesson,
  demo,
  today,
  storageKey,
  savedFlow,
  onSavedFlow,
  words,
  lessonNotes,
  onSaveNote,
  onRemoveNote,
  onCompleteLesson,
  onClose,
  onBackToToday,
  theme,
  onToggleTheme,
  petName,
  dailyStatsInfo,
}: {
  lesson: ShadowingLesson;
  demo: boolean;
  today: string;
  storageKey: string;
  savedFlow: SavedFlow | null;
  onSavedFlow: (flow: SavedFlow | null) => void;
  words: Word[];
  lessonNotes: SavedVocabNote[];
  onSaveNote: (note: SavedVocabNote) => Promise<void>;
  onRemoveNote: (noteId: string) => Promise<void>;
  onCompleteLesson: (record: ShadowingRecord) => Promise<boolean>;
  onClose: () => void;
  onBackToToday: () => void;
  theme: string;
  onToggleTheme: () => void;
  petName: string;
  dailyStatsInfo: { tickets: number; required: number; meal: boolean };
}) {
  const [step, setStep] = useState<FlowStep>(savedFlow?.step || 1);
  const [maxStep, setMaxStep] = useState<FlowStep>(savedFlow?.maxStep || 1);
  const [listensCompleted, setListensCompleted] = useState(
    savedFlow?.listensCompleted || 0,
  );
  const [showStep1Prompt, setShowStep1Prompt] = useState(
    (savedFlow?.listensCompleted || 0) >= 3 && (savedFlow?.step || 1) === 1,
  );
  const [step1AutoMessage, setStep1AutoMessage] = useState("");

  // Step 2 selection & save note modal state
  const [selection, setSelection] = useState<{
    lineId: number;
    start: number;
    end: number;
  } | null>(null);
  const [noteModal, setNoteModal] = useState<{
    existingId?: string;
    lineId: number;
    text: string;
    meaningVi: string;
    exampleEn: string;
    exampleVi: string;
    matchedWord?: Word;
  } | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [playingLineId, setPlayingLineId] = useState<number | null>(null);

  // Step 3 dictation state
  const [step3Index, setStep3Index] = useState(savedFlow?.step3Index || 0);
  const [passedLines, setPassedLines] = useState<Record<number, number>>(
    savedFlow?.passedLines || {},
  );
  const [spokenText, setSpokenText] = useState("");
  const spokenTextRef = useRef("");
  spokenTextRef.current = spokenText;
  const [dictationKey, setDictationKey] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastInputSourceRef = useRef<"mic" | "dom">("dom");
  const [showStep3Meaning, setShowStep3Meaning] = useState(true);
  const [micPhase, setMicPhase] = useState<MicPhase>("idle");
  const [micLevel, setMicLevel] = useState(0);
  const [micElapsed, setMicElapsed] = useState(0);
  const [activeMicLabel, setActiveMicLabel] = useState("");
  const [micDevices, setMicDevices] = useState<AudioInputDevice[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [micError, setMicError] = useState("");
  const [liveAvailable, setLiveAvailable] = useState(true);
  const [whisperAvailable, setWhisperAvailable] = useState(true);
  const refreshMicDevicesRef = useRef<() => void>(() => {});
  refreshMicDevicesRef.current = () => {
    void listAudioInputDevices().then((devices) => {
      setMicDevices(devices);
      setSelectedMicId((current) =>
        current && !devices.some((d) => d.deviceId === current) ? "" : current,
      );
    });
  };
  const liveTicketCacheRef = useRef<{ url: string; expiresAt: number } | null>(
    null,
  );
  const currentStep3TextRef = useRef(
    (lesson.lines[step3Index] || lesson.lines[0]).text,
  );
  currentStep3TextRef.current = (
    lesson.lines[step3Index] || lesson.lines[0]
  ).text;
  const speechSupported = useMemo(
    () => Boolean(getSpeechRecognitionCtor()),
    [],
  );
  const recordingSupported = useMemo(() => supportsAudioRecording(), []);
  const liveSupported = useMemo(() => supportsLiveStreaming(), []);
  const useLiveFlux =
    !demo &&
    Boolean(audioBase) &&
    Boolean(auth?.currentUser) &&
    liveSupported &&
    liveAvailable;
  const useWhisperRecorder =
    !useLiveFlux &&
    !demo &&
    Boolean(audioBase) &&
    Boolean(auth?.currentUser) &&
    recordingSupported &&
    whisperAvailable;
  const canUseMic = useLiveFlux || useWhisperRecorder || speechSupported;
  const passedSoundPlayedFor = useRef<number | null>(null);
  const applyMicTranscript = (text: string) => {
    lastInputSourceRef.current = "mic";
    spokenTextRef.current = text;
    setSpokenText(text);
    if (textareaRef.current && textareaRef.current.value !== text) {
      textareaRef.current.value = text;
    }
  };
  const dictationControllerRef = useRef<DictationController | null>(null);
  if (!dictationControllerRef.current) {
    dictationControllerRef.current = new DictationController({
      onPhase: (phase) => setMicPhase(phase),
      onTranscript: applyMicTranscript,
      onError: (message) => setMicError(message),
    });
  }
  const audioRecorderRef = useRef<AudioDictationRecorder | null>(null);
  if (!audioRecorderRef.current) {
    audioRecorderRef.current = new AudioDictationRecorder(
      {
        onPhase: (phase) => setMicPhase(phase),
        onTranscript: applyMicTranscript,
        onError: (message) => setMicError(message),
        onLevel: (level) => setMicLevel(level),
        onElapsed: (sec) => setMicElapsed(sec),
        onMicLabel: (label) => {
          setActiveMicLabel(label);
          if (label) refreshMicDevicesRef.current();
        },
      },
      async (blob, mimeType) => {
        if (!audioBase || !auth?.currentUser) {
          throw new TranscribeUnavailableError("Audio service unavailable");
        }
        const token = await auth.currentUser.getIdToken();
        const response = await fetch(`${audioBase}/v1/transcribe`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": mimeType || "audio/mp4",
          },
          body: blob,
        });
        if (response.status === 404 || response.status === 503) {
          throw new TranscribeUnavailableError(
            "Server transcription endpoint is not deployed yet.",
          );
        }
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw Error(body.error || "Could not transcribe your voice.");
        }
        return typeof body.text === "string" ? body.text : "";
      },
    );
  }
  const liveFluxRef = useRef<LiveFluxDictation | null>(null);
  if (!liveFluxRef.current) {
    liveFluxRef.current = new LiveFluxDictation(
      {
        onPhase: (phase) => setMicPhase(phase),
        onTranscript: applyMicTranscript,
        onError: (message) => setMicError(message),
        onLevel: (level) => setMicLevel(level),
        onElapsed: (sec) => setMicElapsed(sec),
        onMicLabel: (label) => {
          setActiveMicLabel(label);
          if (label) refreshMicDevicesRef.current();
        },
        shouldAutoStopImmediately: (transcript) =>
          scoreDictation(currentStep3TextRef.current, transcript).passed,
        onFallback: (reason) => {
          liveTicketCacheRef.current = null;
          setLiveAvailable(false);
          const isHeadphoneAudioIssue =
            /silence|stalled|AudioContext/i.test(reason);
          setMicError(
            isHeadphoneAudioIssue
              ? "Headphone mic switched to compatible recording mode — tap Speak once more to continue."
              : "Live streaming unavailable right now — switched to auto-stop Whisper mode. Tap Speak to continue.",
          );
        },
      },
      async () => {
        const cached = liveTicketCacheRef.current;
        const nowSec = Math.floor(Date.now() / 1000);
        if (cached && cached.expiresAt - nowSec > 45) {
          return cached.url;
        }
        if (!audioBase || !auth?.currentUser) {
          throw Error("Live audio service is not connected.");
        }
        const token = await auth.currentUser.getIdToken();
        const response = await fetch(`${audioBase}/v1/live-ticket`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || typeof body.url !== "string") {
          throw Error(body.error || "Live speech ticket unavailable.");
        }
        liveTicketCacheRef.current = {
          url: body.url,
          expiresAt: Number(body.expiresAt) || nowSec + 300,
        };
        return body.url;
      },
    );
  }
  const listeningMic = micPhase === "starting" || micPhase === "listening";

  function cancelAllMic() {
    liveFluxRef.current?.cancel();
    audioRecorderRef.current?.cancel();
    dictationControllerRef.current?.cancel();
    setMicLevel(0);
    setMicElapsed(0);
    setActiveMicLabel("");
  }

  function setDictationTextFromDom(next: string) {
    lastInputSourceRef.current = "dom";
    spokenTextRef.current = next;
    setSpokenText(next);
  }

  function clearDictationInput() {
    textareaRef.current?.blur();
    cancelAllMic();
    lastInputSourceRef.current = "dom";
    spokenTextRef.current = "";
    setSpokenText("");
    setMicError("");
    // Remount the native <textarea> so iOS Safari discards any stuck UITextInput dictation state.
    setDictationKey((k) => k + 1);
  }

  // Step 4 full shadowing state
  const [step4Repeats, setStep4Repeats] = useState<RepeatCount>(
    savedFlow?.step4Repeats || 1,
  );
  const [step4Started, setStep4Started] = useState(false);
  const [step4Time, setStep4Time] = useState(
    savedFlow?.step4Time ?? lesson.warmupDuration,
  );
  const [step4Meaning, setStep4Meaning] = useState(false);
  const [complete, setComplete] = useState(false);
  const [savingCompletion, setSavingCompletion] = useState(false);
  const [completionSaved, setCompletionSaved] = useState(false);
  const [earnedMeal, setEarnedMeal] = useState(false);
  const [completionError, setCompletionError] = useState("");
  const completionRecordRef = useRef<ShadowingRecord | null>(null);

  // Shared audio state
  const activeRepeats: RepeatCount = step === 4 ? step4Repeats : 1;
  const [urlCache, setUrlCache] = useState<Partial<Record<RepeatCount, string>>>(
    {},
  );
  const [preparing, setPreparing] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [audioTime, setAudioTime] = useState(0);

  const audioRef = useRef<HTMLAudioElement>(null);
  const segmentEndRef = useRef<number | null>(null);
  const segmentModeRef = useRef<
    "step1" | "step2-line" | "step3-line" | "step4" | null
  >(null);
  const listensCompletedRef = useRef(listensCompleted);
  listensCompletedRef.current = listensCompleted;
  const stepRef = useRef(step);
  stepRef.current = step;
  const transcriptRef = useRef<HTMLDivElement>(null);
  const secondsRef = useRef(savedFlow?.seconds || 0);
  const lastActivityRef = useRef(Date.now());

  const currentSource = urlCache[activeRepeats] || "";
  const totalStep4Duration = programDuration(lesson, step4Repeats);
  const step4Position = shadowingPosition(lesson, step4Time, step4Repeats);
  const step4ActiveLine = lesson.lines[step4Position.line - 1];

  const currentStep3Line = lesson.lines[step3Index] || lesson.lines[0];
  const dictationResult = useMemo(
    () => scoreDictation(currentStep3Line.text, spokenText),
    [currentStep3Line.text, spokenText],
  );
  const currentLineBestScore = Math.max(
    passedLines[currentStep3Line.id] || 0,
    dictationResult.passed ? dictationResult.score : 0,
  );
  const currentLinePassed = currentLineBestScore > DICTATION_PASS_THRESHOLD;
  const passedCount = Object.keys(passedLines).length;

  // Track active study seconds across the 4-step journey
  useEffect(() => {
    const touch = () => {
      lastActivityRef.current = Date.now();
    };
    const interval = setInterval(() => {
      if (
        !document.hidden &&
        !complete &&
        Date.now() - lastActivityRef.current < 90000
      ) {
        secondsRef.current++;
      }
    }, 1000);
    window.addEventListener("pointerdown", touch);
    window.addEventListener("keydown", touch);
    return () => {
      clearInterval(interval);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
    };
  }, [complete]);

  // Persist flow checkpoint
  function persistFlow(overrides?: Partial<SavedFlow>) {
    if (complete) return;
    const next: SavedFlow = {
      step,
      maxStep,
      listensCompleted,
      step3Index,
      passedLines,
      step4Repeats,
      step4Time,
      seconds: secondsRef.current,
      updatedAt: Date.now(),
      ...overrides,
    };
    localStorage.setItem(storageKey, JSON.stringify(next));
    onSavedFlow(next);
  }

  useEffect(() => {
    persistFlow();
  }, [step, maxStep, listensCompleted, step3Index, passedLines, step4Repeats]);

  // Fetch signed R2 audio URL for activeRepeats (cached per repeat count)
  useEffect(() => {
    if (urlCache[activeRepeats]) {
      setAudioError("");
      setPreparing(false);
      return;
    }
    let active = true;
    setReady(false);
    setAudioError("");
    setPreparing(true);
    if (demo && import.meta.env.DEV) {
      const localUrl = `${import.meta.env.BASE_URL}design/shadowing/${lesson.id}-audio/program-${activeRepeats}x.m4a`;
      setUrlCache((prev) => ({ ...prev, [activeRepeats]: localUrl }));
      setPreparing(false);
      return () => {
        active = false;
      };
    }
    if (!audioBase || !auth?.currentUser) {
      setAudioError("The audio service is not connected yet.");
      setPreparing(false);
      return () => {
        active = false;
      };
    }
    void auth.currentUser
      .getIdToken()
      .then((token) =>
        fetch(`${audioBase}/v1/tickets`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            lessonId: lesson.id,
            repeats: activeRepeats,
          }),
        }),
      )
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok)
          throw Error(body.error || "Could not prepare the audio.");
        if (active) {
          setUrlCache((prev) => ({ ...prev, [activeRepeats]: body.url }));
        }
      })
      .catch((cause) => {
        if (active) setAudioError((cause as Error).message);
      })
      .finally(() => {
        if (active) setPreparing(false);
      });
    return () => {
      active = false;
    };
  }, [demo, lesson.id, activeRepeats, loadAttempt, urlCache]);

  // Sync iOS AudioSession mode and track connected headphone/mic devices in Step 3
  useEffect(() => {
    if (step === 3) {
      setIOSAudioSession("auto");
      refreshMicDevicesRef.current();
      const mediaDevices = navigator.mediaDevices;
      const handleDeviceChange = () => {
        refreshMicDevicesRef.current();
      };
      mediaDevices?.addEventListener?.("devicechange", handleDeviceChange);
      return () => {
        mediaDevices?.removeEventListener?.("devicechange", handleDeviceChange);
      };
    } else {
      setIOSAudioSession("playback");
    }
  }, [step]);

  // Keep textarea DOM synced ONLY for in-app Mic transcripts (never overwrite OS keyboard dictation)
  useEffect(() => {
    if (
      step === 3 &&
      lastInputSourceRef.current === "mic" &&
      spokenText &&
      textareaRef.current &&
      textareaRef.current.value !== spokenText
    ) {
      textareaRef.current.value = spokenText;
    }
  }, [step, spokenText, dictationKey]);

  // Read-only fallback sync whenever Step 3 is idle (not running in-app mic) so iOS Keyboard Dictation
  // is ALWAYS picked up even if WebKit blurs or skips input events during composition.
  useEffect(() => {
    if (step !== 3 || micPhase !== "idle") return;
    const timer = setInterval(() => {
      const value = textareaRef.current?.value;
      if (value !== undefined && value !== spokenTextRef.current) {
        lastInputSourceRef.current = "dom";
        spokenTextRef.current = value;
        setSpokenText(value);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [step, micPhase]);

  // Record passed line score in Step 3 when crossing > 80%
  useEffect(() => {
    if (step !== 3 || !dictationResult.passed) return;
    const lineId = currentStep3Line.id;
    setPassedLines((prev) => {
      const existing = prev[lineId] || 0;
      if (existing >= dictationResult.score) return prev;
      return { ...prev, [lineId]: dictationResult.score };
    });
    if (passedSoundPlayedFor.current !== lineId && micPhase === "idle") {
      passedSoundPlayedFor.current = lineId;
      // Chime only (spokenPraise=false) so speechSynthesis never hijacks iOS mic session
      playAnswerFeedback(true, false);
    }
  }, [step, dictationResult.passed, dictationResult.score, currentStep3Line.id, micPhase]);

  useEffect(() => {
    return () => {
      liveFluxRef.current?.dispose();
      audioRecorderRef.current?.dispose();
      dictationControllerRef.current?.dispose();
      setIOSAudioSession("playback");
      audioRef.current?.pause();
    };
  }, []);

  // Auto-scroll Step 4 transcript
  useEffect(() => {
    if (step !== 4) return;
    const list = transcriptRef.current;
    const item = list?.querySelector<HTMLElement>(
      `[data-line="${step4Position.line}"]`,
    );
    if (list && item) {
      const target =
        item.offsetTop -
        list.offsetTop -
        list.clientHeight / 2 +
        item.clientHeight / 2;
      list.scrollTo({ top: target, behavior: "smooth" });
    }
    setStep4Meaning(false);
  }, [step, step4Position.line]);

  // Tight polling when playing a clipped segment (Steps 1, 2, 3) for accurate stop
  useEffect(() => {
    if (!playing || segmentEndRef.current === null) return;
    const timer = setInterval(() => {
      const audio = audioRef.current;
      const end = segmentEndRef.current;
      if (!audio || end === null) return;
      if (audio.currentTime >= end - 0.04) {
        handleSegmentFinished(audio);
      }
    }, 80);
    return () => clearInterval(timer);
  }, [playing, step]);

  function handleSegmentFinished(audio: HTMLAudioElement) {
    const mode = segmentModeRef.current;
    segmentEndRef.current = null;
    segmentModeRef.current = null;
    audio.pause();
    setPlaying(false);
    setPlayingLineId(null);

    if (mode === "step1") {
      const nextCount = listensCompletedRef.current + 1;
      setListensCompleted(nextCount);
      setAudioTime(lesson.warmupDuration);
      if (nextCount < 3) {
        // Automatically start the next listen up to 3
        setStep1AutoMessage(`Starting listen ${nextCount + 1} of 3…`);
        setTimeout(() => {
          if (stepRef.current !== 1) return;
          void startStep1Listen(true);
        }, 700);
      } else {
        setStep1AutoMessage("");
        setShowStep1Prompt(true);
        setMaxStep((prev) => (prev < 2 ? 2 : prev));
      }
    }
  }

  async function playClip(
    start: number,
    end: number,
    mode: "step1" | "step2-line" | "step3-line",
    lineId?: number,
  ) {
    cancelAllMic();
    if (mode === "step3-line") {
      // Ensure Bluetooth headphones restore stereo A2DP before playing reference clips.
      resetIOSAudioSessionAfterMic();
    }
    const audio = audioRef.current;
    if (!audio || !ready) return;
    setAudioError("");
    segmentEndRef.current = end;
    segmentModeRef.current = mode;
    setPlayingLineId(lineId ?? null);
    audio.currentTime = Math.max(0, start);
    setAudioTime(start);
    try {
      await audio.play();
      setPlaying(true);
    } catch {
      segmentEndRef.current = null;
      segmentModeRef.current = null;
      setPlayingLineId(null);
      setPlaying(false);
      setAudioError("Tap Play to start audio.");
    }
  }

  async function startStep1Listen(fromBeginning = false) {
    setShowStep1Prompt(false);
    setStep1AutoMessage("");
    const audio = audioRef.current;
    if (!audio || !ready) return;
    const startAt =
      fromBeginning ||
      audioTime >= lesson.warmupDuration - 0.25 ||
      audioTime < 0
        ? 0
        : audioTime;
    await playClip(startAt, lesson.warmupDuration, "step1");
  }

  function toggleStep1Playback() {
    const audio = audioRef.current;
    if (!audio || !ready) return;
    if (playing && segmentModeRef.current === "step1") {
      audio.pause();
      setPlaying(false);
      return;
    }
    void startStep1Listen(false);
  }

  function seekStep1(delta: number) {
    const audio = audioRef.current;
    if (!audio || !ready) return;
    const next = Math.max(
      0,
      Math.min(lesson.warmupDuration - 0.5, audioTime + delta),
    );
    audio.currentTime = next;
    setAudioTime(next);
  }

  function switchStep(target: FlowStep) {
    if (target > maxStep) return;
    cancelAllMic();
    audioRef.current?.pause();
    segmentEndRef.current = null;
    segmentModeRef.current = null;
    setPlaying(false);
    setPlayingLineId(null);
    setSelection(null);
    setStep(target);
    if (target === 4) {
      prepareCompletionAudio();
      if (audioRef.current && ready && step4Repeats === 1) {
        const startAt =
          step4Time >= lesson.warmupDuration && step4Time < totalStep4Duration - 2
            ? step4Time
            : lesson.warmupDuration;
        audioRef.current.currentTime = startAt;
        setStep4Time(startAt);
      }
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function unlockAndGo(target: FlowStep) {
    setMaxStep((prev) => (prev < target ? target : prev));
    cancelAllMic();
    audioRef.current?.pause();
    segmentEndRef.current = null;
    segmentModeRef.current = null;
    setPlaying(false);
    setPlayingLineId(null);
    setSelection(null);
    setStep(target);
    if (target === 4) {
      prepareCompletionAudio();
      setStep4Time(lesson.warmupDuration);
      setStep4Started(false);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // Step 2: tap word or phrase
  function handleTokenTap(lineId: number, tokenIndex: number) {
    setSelection((current) => {
      if (!current || current.lineId !== lineId) {
        return { lineId, start: tokenIndex, end: tokenIndex };
      }
      if (current.start === tokenIndex && current.end === tokenIndex) {
        return null;
      }
      return {
        lineId,
        start: Math.min(current.start, tokenIndex),
        end: Math.max(current.end, tokenIndex),
      };
    });
  }

  function openSaveModalForSelection() {
    if (!selection) return;
    const line = lesson.lines.find((l) => l.id === selection.lineId);
    if (!line) return;
    const tokens = tokenizeScriptLine(line.text);
    const phrase = extractSelectedPhrase(tokens, selection.start, selection.end);
    if (!phrase) return;
    const existing = lessonNotes.find(
      (n) =>
        n.lineId === line.id && normalize(n.text) === normalize(phrase),
    );
    const matched = findCatalogMatch(phrase, words);
    setNoteError("");
    setNoteModal({
      existingId: existing?.id,
      lineId: line.id,
      text: existing?.text || phrase,
      meaningVi: existing?.meaningVi || matched?.meaningVi || "",
      exampleEn: line.text,
      exampleVi: line.translation,
      matchedWord: matched,
    });
  }

  async function submitNote() {
    if (!noteModal) return;
    const cleanText = noteModal.text.trim();
    const cleanMeaning = noteModal.meaningVi.trim();
    if (!cleanText) {
      setNoteError("Please enter the English word or phrase.");
      return;
    }
    if (!cleanMeaning) {
      setNoteError(
        "Please enter a short Vietnamese meaning so tomorrow’s review can quiz you.",
      );
      return;
    }
    setSavingNote(true);
    setNoteError("");
    try {
      const matched = noteModal.matchedWord || findCatalogMatch(cleanText, words);
      const note: SavedVocabNote = {
        id: noteModal.existingId || `note:${lesson.id}:${noteModal.lineId}:${crypto.randomUUID().slice(0, 8)}`,
        text: cleanText,
        meaningVi: cleanMeaning,
        lessonId: lesson.id,
        lessonTitle: lesson.title,
        lineId: noteModal.lineId,
        exampleEn: noteModal.exampleEn,
        exampleVi: noteModal.exampleVi,
        savedDay: today,
        ...(matched
          ? {
              catalogWordId: matched.id,
              ipaUS: matched.ipaUS,
              ipaUK: matched.ipaUK,
              partOfSpeech: matched.partOfSpeech,
            }
          : { partOfSpeech: cleanText.includes(" ") ? "phrase" : "word" }),
        createdAt: Date.now(),
      };
      await onSaveNote(note);
      setNoteModal(null);
      setSelection(null);
    } catch (e) {
      setNoteError((e as Error).message || "Could not save word.");
    } finally {
      setSavingNote(false);
    }
  }

  // Step 3: Dictation controls
  function prepareMicStart() {
    textareaRef.current?.blur();
    stopFeedbackVoice();
    releaseFeedbackAudioContext();
    audioRef.current?.pause();
    segmentEndRef.current = null;
    setPlaying(false);
    setPlayingLineId(null);
    setIOSAudioSession("auto");
    setMicError("");
    if (spokenTextRef.current || textareaRef.current?.value) {
      lastInputSourceRef.current = "mic";
      spokenTextRef.current = "";
      setSpokenText("");
      setDictationKey((k) => k + 1);
    }
  }

  function toggleMic() {
    if (micPhase === "stopping" || micPhase === "transcribing") return;
    const preferredMic = selectedMicId || undefined;
    if (useLiveFlux) {
      const live = liveFluxRef.current;
      if (!live) return;
      if (micPhase === "starting" || micPhase === "listening") {
        live.finish();
        return;
      }
      prepareMicStart();
      void live.start(preferredMic);
      return;
    }

    if (useWhisperRecorder) {
      const recorder = audioRecorderRef.current;
      if (!recorder) return;
      if (micPhase === "starting" || micPhase === "listening") {
        void recorder.finish().catch((err) => {
          if (err instanceof TranscribeUnavailableError) {
            setWhisperAvailable(false);
            setMicError(
              "Whisper endpoint is unavailable — switched to browser mic. Tap Speak again.",
            );
          }
        });
        return;
      }
      prepareMicStart();
      void recorder.start(preferredMic);
      return;
    }

    const controller = dictationControllerRef.current;
    if (!controller) return;
    if (micPhase === "starting" || micPhase === "listening") {
      controller.finish();
      return;
    }
    prepareMicStart();
    controller.start("en-US");
  }

  function goToStep3Line(nextIndex: number) {
    textareaRef.current?.blur();
    cancelAllMic();
    audioRef.current?.pause();
    segmentEndRef.current = null;
    setPlaying(false);
    setPlayingLineId(null);
    setMicError("");
    lastInputSourceRef.current = "dom";
    spokenTextRef.current = "";
    setSpokenText("");
    setDictationKey((k) => k + 1);
    passedSoundPlayedFor.current = null;
    setStep3Index(Math.max(0, Math.min(lesson.lines.length - 1, nextIndex)));
  }

  // Step 4: Full Shadowing playback & completion
  async function toggleStep4Playback() {
    const audio = audioRef.current;
    if (!audio || !ready) return;
    setAudioError("");
    segmentEndRef.current = null;
    segmentModeRef.current = "step4";
    try {
      if (audio.paused) {
        if (!step4Started && audio.currentTime < lesson.warmupDuration - 1) {
          audio.currentTime = step4Time;
        }
        await audio.play();
        setStep4Started(true);
        setPlaying(true);
      } else {
        audio.pause();
        setPlaying(false);
      }
    } catch {
      setAudioError(
        "Playback could not start. Check your connection and try again.",
      );
    }
  }

  function seekStep4(delta: number) {
    const audio = audioRef.current;
    if (!audio || !ready) return;
    const next = Math.max(
      0,
      Math.min(audio.duration || totalStep4Duration, audio.currentTime + delta),
    );
    audio.currentTime = next;
    setStep4Time(next);
    persistFlow({ step4Time: next });
  }

  function changeStep4Repeats(choice: RepeatCount) {
    if (choice === step4Repeats) return;
    audioRef.current?.pause();
    segmentEndRef.current = null;
    setPlaying(false);
    setStep4Started(false);
    setStep4Repeats(choice);
    setStep4Time(lesson.warmupDuration);
  }

  async function finishLesson() {
    if (savingCompletion || completionSaved) return;
    setSavingCompletion(true);
    setCompletionError("");
    const scores = Object.values(passedLines);
    const avgScore = scores.length
      ? Math.round(scores.reduce((sum, s) => sum + s, 0) / scores.length)
      : undefined;
    const record: ShadowingRecord =
      completionRecordRef.current || {
        id: `shadowing:${today}:${lesson.id}:${crypto.randomUUID().slice(0, 8)}`,
        lessonId: lesson.id,
        lessonTitle: lesson.title,
        day: today,
        repeats: step4Repeats,
        seconds: secondsRef.current,
        completedAt: new Date().toISOString(),
        ...(avgScore !== undefined ? { avgDictationScore: avgScore } : {}),
        savedNoteCount: lessonNotes.length,
      };
    completionRecordRef.current = record;
    try {
      const fed = await onCompleteLesson(record);
      setEarnedMeal(fed);
      setCompletionSaved(true);
      localStorage.removeItem(storageKey);
      onSavedFlow(null);
      playCompletionFanfare();
    } catch (e) {
      setCompletionError(
        (e as Error).message || "Could not save your completed lesson.",
      );
    } finally {
      setSavingCompletion(false);
    }
  }

  function handleAudioMetadata() {
    const audio = audioRef.current;
    if (!audio) return;
    if (step === 4) {
      const startAt =
        step4Time >= 0 && step4Time < totalStep4Duration - 2
          ? step4Time
          : lesson.warmupDuration;
      audio.currentTime = startAt;
      setStep4Time(startAt);
    } else {
      audio.currentTime = 0;
      setAudioTime(0);
    }
    setReady(true);
  }

  function handleClose() {
    cancelAllMic();
    audioRef.current?.pause();
    persistFlow();
    onClose();
  }

  const stepsMeta: { num: FlowStep; label: string }[] = [
    { num: 1, label: "Listen 3×" },
    { num: 2, label: "Script" },
    { num: 3, label: "Dictate" },
    { num: 4, label: "Shadow" },
  ];

  const flowContent = (
    <div className="shadow-player">
      <header className="shadow-player-header">
        <button
          className="icon-btn"
          aria-label="Back to Shadowing"
          onClick={handleClose}
        >
          <ArrowLeft />
        </button>
        <b>{lesson.title}</b>
        <button
          className="icon-btn"
          aria-label="Change theme"
          onClick={onToggleTheme}
        >
          {theme === "light" ? <Moon /> : <Sun />}
        </button>
      </header>

      <audio
        ref={audioRef}
        src={currentSource || undefined}
        preload="metadata"
        onLoadedMetadata={handleAudioMetadata}
        onTimeUpdate={(event) => {
          const audio = event.currentTarget;
          const current = audio.currentTime;
          if (step === 4) {
            setStep4Time(current);
          } else {
            setAudioTime(current);
          }
          if (
            segmentEndRef.current !== null &&
            current >= segmentEndRef.current - 0.04
          ) {
            handleSegmentFinished(audio);
          }
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          if (step === 4 && !complete) {
            setComplete(true);
            void finishLesson();
          } else if (segmentModeRef.current === "step1" && audioRef.current) {
            handleSegmentFinished(audioRef.current);
          }
        }}
        onError={() => {
          if (currentSource)
            setAudioError(
              "Audio could not load. Check your connection and try again.",
            );
        }}
      />

      {!complete && (
        <nav className="shadow-stepper" aria-label="Shadowing steps">
          {stepsMeta.map((item) => {
            const unlocked = item.num <= maxStep;
            const done = item.num < step || (item.num === 1 && listensCompleted >= 3) || (item.num === 3 && passedCount === lesson.lines.length);
            return (
              <button
                key={item.num}
                type="button"
                className={
                  "shadow-step-pill" +
                  (step === item.num ? " is-current" : "") +
                  (done && step !== item.num ? " is-done" : "")
                }
                disabled={!unlocked}
                onClick={() => switchStep(item.num)}
              >
                <span>{done && step !== item.num ? <Check size={13} /> : item.num}</span>
                <b>{item.label}</b>
              </button>
            );
          })}
        </nav>
      )}

      {audioError && !complete && (
        <div className="shadow-retry" role="alert">
          <p className="error">{audioError}</p>
          <button
            type="button"
            onClick={() => {
              setUrlCache((prev) => {
                const copy = { ...prev };
                delete copy[activeRepeats];
                return copy;
              });
              setLoadAttempt((value) => value + 1);
            }}
          >
            Try audio again
          </button>
        </div>
      )}

      {complete ? (
        <main className="shadow-complete">
          <div className="shadow-complete-icon">
            <Check size={46} />
          </div>
          <span className="eyebrow">DAILY SHADOWING COMPLETE</span>
          <h1>
            {earnedMeal
              ? `A happy tummy for ${petName}!`
              : "You gave every line a voice."}
          </h1>
          <p>
            Completed all 4 steps of <b>{lesson.title}</b> ({step4Repeats}×
            full shadowing).
          </p>
          <div className="card shadow-complete-summary">
            <div className="shadow-complete-stats">
              <div>
                <small>Dictation avg</small>
                <strong>
                  {Object.values(passedLines).length
                    ? `${Math.round(
                        Object.values(passedLines).reduce((a, b) => a + b, 0) /
                          Object.values(passedLines).length,
                      )}%`
                    : "—"}
                </strong>
              </div>
              <div>
                <small>Words saved</small>
                <strong>{lessonNotes.length}</strong>
              </div>
              <div>
                <small>Daily tickets</small>
                <strong>
                  <Ticket size={15} style={{ verticalAlign: "-2px" }} />{" "}
                  {Math.min(dailyStatsInfo.tickets, dailyStatsInfo.required)} /{" "}
                  {dailyStatsInfo.required}
                </strong>
              </div>
            </div>
            {completionSaved && earnedMeal && (
              <p className="small muted">
                Daily goal achieved! {petName} was fed automatically and your
                streak grew.
              </p>
            )}
            {lessonNotes.length > 0 && (
              <p className="small muted">
                Your {lessonNotes.length} saved{" "}
                {lessonNotes.length === 1 ? "word" : "words"} will appear in
                tomorrow’s Library review.
              </p>
            )}
            {!completionSaved && !completionError && (
              <p className="small muted">Saving your progress…</p>
            )}
            {completionError && (
              <p className="error" role="alert">
                {completionError}
              </p>
            )}
          </div>
          {!completionSaved && completionError ? (
            <Button
              disabled={savingCompletion}
              onClick={() => void finishLesson()}
            >
              {savingCompletion ? "Saving…" : "Retry saving"}
            </Button>
          ) : (
            <>
              <Button onClick={onBackToToday}>
                Back to Today <ArrowRight size={18} />
              </Button>
              <Button secondary onClick={handleClose}>
                Back to Shadowing list
              </Button>
            </>
          )}
        </main>
      ) : step === 1 ? (
        /* ==================== STEP 1: LISTEN 3 TIMES ==================== */
        <main className="shadow-player-main">
          <div className="shadow-player-heading">
            <span className="eyebrow">STEP 1 OF 4 · DEEP LISTENING</span>
            <h1>Listen to the full story 3 times</h1>
            <p>
              {lesson.level} · {lesson.lines.length} lines ·{" "}
              {formatAudioTime(lesson.warmupDuration)} per listen
            </p>
          </div>

          <section className="card shadow-step1-card">
            <div className="shadow-listen-counter" aria-label="Listen count">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className={
                    "shadow-listen-dot" +
                    (listensCompleted >= n
                      ? " is-done"
                      : listensCompleted + 1 === n && playing
                        ? " is-active"
                        : "")
                  }
                >
                  {listensCompleted >= n ? <Check size={16} /> : n}
                </div>
              ))}
            </div>
            <p className="shadow-listen-status">
              {listensCompleted >= 3
                ? `${listensCompleted} full listens completed`
                : `Listen ${Math.min(listensCompleted + 1, 3)} of 3 · Focus on rhythm & meaning without reading`}
            </p>

            <div className="shadow-audio-track">
              <Waveform active={playing} />
              <div className="shadow-time-row">
                <span>
                  {formatAudioTime(Math.min(audioTime, lesson.warmupDuration))}
                </span>
                <input
                  type="range"
                  min={0}
                  max={lesson.warmupDuration}
                  value={Math.min(audioTime, lesson.warmupDuration)}
                  step={0.1}
                  aria-label="Audio position"
                  onChange={(event) => {
                    const audio = audioRef.current;
                    if (!audio) return;
                    const v = Number(event.target.value);
                    audio.currentTime = v;
                    setAudioTime(v);
                  }}
                />
                <span>{formatAudioTime(lesson.warmupDuration)}</span>
              </div>
            </div>

            {preparing && (
              <p className="small muted">Preparing your private audio…</p>
            )}
            {step1AutoMessage && (
              <p className="shadow-resume-note">{step1AutoMessage}</p>
            )}

            <div className="shadow-controls">
              <button
                type="button"
                onClick={() => seekStep1(-5)}
                disabled={!ready}
                aria-label="Back five seconds"
              >
                −5s
              </button>
              <button
                type="button"
                className="primary"
                onClick={toggleStep1Playback}
                disabled={!ready}
              >
                {playing ? (
                  <Pause size={18} fill="currentColor" />
                ) : (
                  <Volume2 size={18} />
                )}
                {playing
                  ? "Pause"
                  : listensCompleted >= 3
                    ? "Listen again"
                    : audioTime > 1 && audioTime < lesson.warmupDuration - 1
                      ? "Continue"
                      : `Play listen ${listensCompleted + 1} / 3`}
              </button>
              <button
                type="button"
                onClick={() => seekStep1(5)}
                disabled={!ready}
                aria-label="Forward five seconds"
              >
                +5s
              </button>
            </div>
          </section>

          {showStep1Prompt && (
            <section
              className="card shadow-step1-prompt"
              role="region"
              aria-label="Finished listening"
            >
              <span className="eyebrow">
                <Sparkles size={14} style={{ verticalAlign: "-2px" }} />{" "}
                {listensCompleted} LISTENS COMPLETE
              </span>
              <h2>Ready for the bilingual script?</h2>
              <p className="muted">
                You’ve listened to the full audio {listensCompleted} times.
                Would you like to listen one more time, or move on to Step 2 to
                read line by line and save new vocabulary?
              </p>
              <div className="shadow-prompt-actions">
                <Button
                  secondary
                  disabled={!ready}
                  onClick={() => void startStep1Listen(true)}
                >
                  <RotateCcw size={17} /> Listen 1 more time
                </Button>
                <Button onClick={() => unlockAndGo(2)}>
                  Move to Step 2 <ArrowRight size={18} />
                </Button>
              </div>
            </section>
          )}

          {!showStep1Prompt && listensCompleted >= 3 && (
            <Button onClick={() => unlockAndGo(2)}>
              Continue to Step 2: Bilingual Script <ArrowRight size={18} />
            </Button>
          )}
        </main>
      ) : step === 2 ? (
        /* ==================== STEP 2: BILINGUAL SCRIPT & SAVE VOCAB ==================== */
        <main className="shadow-player-main">
          <div className="shadow-player-heading">
            <span className="eyebrow">STEP 2 OF 4 · READ & COLLECT VOCABULARY</span>
            <h1>Read line by line & save new words</h1>
            <p>
              Tap any English word to note it into your Library, or tap two
              words in the same sentence to select a phrase.
            </p>
          </div>

          <div className="shadow-step2-bar card">
            <div>
              <b>
                <Bookmark size={16} style={{ verticalAlign: "-3px" }} />{" "}
                {lessonNotes.length}{" "}
                {lessonNotes.length === 1 ? "word" : "words"} saved in this
                lesson
              </b>
              <p className="small muted">
                Saved words will be quizzed in tomorrow’s Library review before
                your next Shadowing.
              </p>
            </div>
            <Button onClick={() => unlockAndGo(3)}>
              Next: Step 3 <ArrowRight size={17} />
            </Button>
          </div>

          <div className="shadow-script-cards">
            {lesson.lines.map((line, index) => {
              const cue = lesson.warmupCues[index];
              const tokens = tokenizeScriptLine(line.text);
              const lineSavedNotes = lessonNotes.filter(
                (n) => n.lineId === line.id,
              );
              const isSelectedLine = selection?.lineId === line.id;
              const isPlayingThis = playing && playingLineId === line.id;
              const savedNormalizedPhrases = lineSavedNotes.map((n) =>
                normalize(n.text),
              );

              return (
                <section
                  key={line.id}
                  className={
                    "card shadow-script-line" +
                    (isPlayingThis ? " is-playing" : "")
                  }
                >
                  <div className="shadow-script-line-head">
                    <span>
                      {line.id}. {line.speaker.toUpperCase()}
                    </span>
                    <button
                      type="button"
                      className="text-button"
                      disabled={!ready}
                      onClick={() => {
                        if (isPlayingThis) {
                          audioRef.current?.pause();
                          setPlaying(false);
                          setPlayingLineId(null);
                        } else if (cue) {
                          void playClip(cue.start, cue.end, "step2-line", line.id);
                        }
                      }}
                    >
                      {isPlayingThis ? (
                        <>
                          <Pause size={15} /> Stop
                        </>
                      ) : (
                        <>
                          <Volume2 size={15} /> Play line
                        </>
                      )}
                    </button>
                  </div>

                  <p className="shadow-clickable-sentence">
                    {tokens.map((token) => {
                      const inSelection =
                        isSelectedLine &&
                        token.index >= selection.start &&
                        token.index <= selection.end;
                      const isWordSaved = savedNormalizedPhrases.some((phrase) =>
                        phrase.split(/\s+/).includes(normalize(token.clean)),
                      );
                      return (
                        <span key={token.index} className="shadow-token-wrap">
                          {token.leading}
                          {token.selectable ? (
                            <button
                              type="button"
                              className={
                                "shadow-word-token" +
                                (inSelection ? " is-selected" : "") +
                                (isWordSaved ? " is-saved" : "")
                              }
                              onClick={() =>
                                handleTokenTap(line.id, token.index)
                              }
                            >
                              {token.clean}
                            </button>
                          ) : (
                            token.raw
                          )}
                          {token.trailing}{" "}
                        </span>
                      );
                    })}
                  </p>

                  <p className="shadow-script-vi">{line.translation}</p>

                  {isSelectedLine && selection && (
                    <div className="shadow-selection-bar">
                      <div className="shadow-selection-phrase">
                        <span>Selected:</span>
                        <b>
                          {extractSelectedPhrase(
                            tokens,
                            selection.start,
                            selection.end,
                          )}
                        </b>
                      </div>
                      <div className="shadow-selection-actions">
                        <button
                          type="button"
                          className="chip-btn"
                          disabled={selection.start === 0}
                          onClick={() =>
                            setSelection({
                              ...selection,
                              start: Math.max(0, selection.start - 1),
                            })
                          }
                        >
                          ← Expand
                        </button>
                        <button
                          type="button"
                          className="chip-btn"
                          disabled={selection.end >= tokens.length - 1}
                          onClick={() =>
                            setSelection({
                              ...selection,
                              end: Math.min(tokens.length - 1, selection.end + 1),
                            })
                          }
                        >
                          Expand →
                        </button>
                        <button
                          type="button"
                          className="chip-btn primary"
                          onClick={openSaveModalForSelection}
                        >
                          <BookmarkPlus size={15} /> Save to Library
                        </button>
                        <button
                          type="button"
                          className="chip-btn"
                          onClick={() => setSelection(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {lineSavedNotes.length > 0 && (
                    <div className="shadow-saved-chips">
                      {lineSavedNotes.map((note) => (
                        <span key={note.id} className="shadow-saved-chip">
                          <button
                            type="button"
                            className="shadow-saved-chip-edit"
                            onClick={() => {
                              setNoteError("");
                              setNoteModal({
                                existingId: note.id,
                                lineId: note.lineId,
                                text: note.text,
                                meaningVi: note.meaningVi,
                                exampleEn: note.exampleEn,
                                exampleVi: note.exampleVi,
                              });
                            }}
                          >
                            <b>{note.text}</b> · {note.meaningVi}
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${note.text}`}
                            className="shadow-saved-chip-del"
                            onClick={() => void onRemoveNote(note.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          <Button onClick={() => unlockAndGo(3)}>
            I understand the story · Start Step 3 (Dictation){" "}
            <ArrowRight size={18} />
          </Button>
        </main>
      ) : step === 3 ? (
        /* ==================== STEP 3: LINE-BY-LINE DICTATION (>80%) ==================== */
        <main className="shadow-player-main">
          <div className="shadow-player-heading">
            <span className="eyebrow">
              STEP 3 OF 4 · LINE-BY-LINE SHADOWING & DICTATION
            </span>
            <h1>
              Line {step3Index + 1} of {lesson.lines.length}
            </h1>
            <p>
              Listen to the line, then speak with Dictation until your match is
              over {DICTATION_PASS_THRESHOLD}%.
            </p>
          </div>

          <div className="shadow-step3-progress card">
            <div className="shadow-step3-progress-row">
              <span>
                <b>{passedCount}</b> / {lesson.lines.length} lines passed (&gt;
                {DICTATION_PASS_THRESHOLD}%)
              </span>
              <div className="shadow-step3-nav">
                <button
                  type="button"
                  className="chip-btn"
                  disabled={step3Index === 0}
                  onClick={() => goToStep3Line(step3Index - 1)}
                >
                  <ChevronLeft size={16} /> Prev
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  disabled={
                    step3Index >= lesson.lines.length - 1 || !currentLinePassed
                  }
                  onClick={() => goToStep3Line(step3Index + 1)}
                >
                  Next <ChevronRight size={16} />
                </button>
              </div>
            </div>
            <ProgressBar value={(passedCount / lesson.lines.length) * 100} />
          </div>

          <section className="card shadow-dictation-card">
            <div className="shadow-line-top">
              <span>
                {currentStep3Line.speaker.toUpperCase()} · LINE{" "}
                {currentStep3Line.id} OF {lesson.lines.length}
              </span>
              <button
                type="button"
                className="text-button"
                onClick={() => setShowStep3Meaning((v) => !v)}
              >
                <Eye size={16} />{" "}
                {showStep3Meaning ? "Hide meaning" : "Show meaning"}
              </button>
            </div>

            <h2 className="shadow-dictation-reference">
              {spokenText.trim()
                ? dictationResult.words.map((item, idx) => (
                    <span
                      key={idx}
                      className={
                        item.matched ? "word-matched" : "word-missed"
                      }
                    >
                      {item.text}{" "}
                    </span>
                  ))
                : currentStep3Line.text}
            </h2>
            {showStep3Meaning && (
              <p className="shadow-translation">
                {currentStep3Line.translation}
              </p>
            )}

            <div className="shadow-dictation-audio-btns">
              <Button
                secondary
                disabled={!ready}
                onClick={() => {
                  const cue = lesson.warmupCues[step3Index];
                  if (cue)
                    void playClip(
                      cue.start,
                      cue.end,
                      "step3-line",
                      currentStep3Line.id,
                    );
                }}
              >
                <Volume2 size={17} /> Listen 1×
              </Button>
              <Button
                secondary
                disabled={!ready}
                onClick={() => {
                  const cue = lesson.shadowingCues[step3Index];
                  if (cue)
                    void playClip(
                      lesson.warmupDuration + cue.firstStart,
                      lesson.warmupDuration + cue.firstEnd,
                      "step3-line",
                      currentStep3Line.id,
                    );
                }}
              >
                <Volume2 size={17} /> Slow 0.75×
              </Button>
            </div>

            <div className="shadow-dictation-input-block">
              <div className="shadow-dictation-mic-row">
                {canUseMic && (
                  <button
                    type="button"
                    disabled={
                      micPhase === "stopping" || micPhase === "transcribing"
                    }
                    className={
                      "shadow-mic-btn" + (listeningMic ? " is-listening" : "")
                    }
                    onClick={toggleMic}
                  >
                    {listeningMic ? <MicOff size={18} /> : <Mic size={18} />}
                    {micPhase === "starting"
                      ? useLiveFlux
                        ? "Connecting live mic…"
                        : "Opening mic…"
                      : micPhase === "listening"
                        ? useLiveFlux
                          ? `Listening live · ${formatAudioTime(micElapsed)}`
                          : useWhisperRecorder
                            ? `Listening · ${formatAudioTime(micElapsed)}`
                            : "Stop Dictation"
                        : micPhase === "transcribing"
                          ? "Transcribing…"
                          : micPhase === "stopping"
                            ? "Finishing…"
                            : "Tap to Speak (Mic)"}
                  </button>
                )}
                <button
                  type="button"
                  className="shadow-clear-btn"
                  disabled={!spokenText && micPhase === "idle"}
                  onClick={clearDictationInput}
                >
                  <RotateCcw size={16} /> Clear
                </button>
              </div>

              {micDevices.length > 1 && (useLiveFlux || useWhisperRecorder) && (
                <div className="shadow-mic-device-row">
                  <label htmlFor="shadow-mic-select" className="small muted">
                    Mic input
                  </label>
                  <select
                    id="shadow-mic-select"
                    className="shadow-mic-select"
                    value={selectedMicId}
                    disabled={micPhase !== "idle"}
                    onChange={(e) => {
                      setSelectedMicId(e.target.value);
                      setLiveAvailable(true);
                      setMicError("");
                    }}
                  >
                    <option value="">Auto (Default mic / Headset)</option>
                    {micDevices.map((dev) => (
                      <option key={dev.deviceId} value={dev.deviceId}>
                        {dev.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {micPhase !== "idle" && (
                <div className="shadow-mic-status" role="status">
                  {(useLiveFlux || useWhisperRecorder) &&
                    micPhase === "listening" && (
                      <span className="shadow-mic-meter" aria-hidden="true">
                        {[0.4, 0.75, 1, 0.75, 0.4].map((scale, idx) => (
                          <i
                            key={idx}
                            style={{
                              height: `${Math.max(5, Math.round(5 + micLevel * 18 * scale))}px`,
                            }}
                          />
                        ))}
                      </span>
                    )}
                  <p className="small muted" style={{ margin: 0 }}>
                    {micPhase === "starting"
                      ? useLiveFlux
                        ? "Connecting live speech stream…"
                        : "Opening microphone…"
                      : micPhase === "listening"
                        ? useLiveFlux
                          ? `${activeMicLabel ? `Live (${activeMicLabel})` : "Live"} — words appear as you speak and stop automatically when you finish.`
                          : useWhisperRecorder
                            ? `${activeMicLabel ? `Listening (${activeMicLabel})` : "Listening"} — auto-stops when you pause (or tap to stop early).`
                            : "Listening in English… Speak clearly, then tap Stop."
                        : micPhase === "transcribing"
                          ? "Checking your pronunciation…"
                          : "Finishing…"}
                  </p>
                </div>
              )}

              <label className="shadow-dictation-label">
                <span>
                  Your dictated sentence (tap here to use your keyboard’s 🎙
                  Dictation button)
                </span>
                <textarea
                  key={`dictation-${currentStep3Line.id}-${dictationKey}`}
                  ref={textareaRef}
                  rows={3}
                  defaultValue=""
                  lang="en-US"
                  autoComplete="off"
                  onFocus={() => {
                    cancelAllMic();
                    stopFeedbackVoice();
                    audioRef.current?.pause();
                    segmentEndRef.current = null;
                    setPlaying(false);
                    setPlayingLineId(null);
                    setIOSAudioSession("auto");
                  }}
                  onBlur={(e) => {
                    setDictationTextFromDom(e.currentTarget.value);
                  }}
                  onCompositionUpdate={(e) =>
                    setDictationTextFromDom(e.currentTarget.value)
                  }
                  onCompositionEnd={(e) =>
                    setDictationTextFromDom(e.currentTarget.value)
                  }
                  onInput={(e) =>
                    setDictationTextFromDom(e.currentTarget.value)
                  }
                  onChange={(e) =>
                    setDictationTextFromDom(e.currentTarget.value)
                  }
                  placeholder="Tap the Mic button above or tap here and press your keyboard’s 🎙 Dictation…"
                />
              </label>

              {micError && (
                <p className="small error" role="alert">
                  {micError}
                </p>
              )}

              <div
                className={
                  "shadow-score-box" +
                  (currentLinePassed
                    ? " is-pass"
                    : spokenText.trim()
                      ? " is-retry"
                      : "")
                }
              >
                <div className="shadow-score-head">
                  <span>Similarity score</span>
                  <strong>
                    {spokenText.trim()
                      ? `${dictationResult.score}%`
                      : currentLineBestScore > 0
                        ? `Best: ${currentLineBestScore}%`
                        : "0%"}
                  </strong>
                </div>
                <ProgressBar
                  value={
                    spokenText.trim()
                      ? dictationResult.score
                      : currentLineBestScore
                  }
                  label="Dictation similarity score"
                />
                <p className="small">
                  {currentLinePassed ? (
                    <>
                      <Check size={15} style={{ verticalAlign: "-3px" }} />{" "}
                      Passed (&gt;{DICTATION_PASS_THRESHOLD}%)! Great job — move
                      to the next line.
                    </>
                  ) : spokenText.trim() ? (
                    dictationResult.missedKeyWords.length > 0 ? (
                      <>
                        Missing key{" "}
                        {dictationResult.missedKeyWords.length === 1
                          ? "word"
                          : "words"}
                        :{" "}
                        <b>{dictationResult.missedKeyWords.join(", ")}</b>. Say
                        all main words clearly to pass (&gt;
                        {DICTATION_PASS_THRESHOLD}%).
                      </>
                    ) : (
                      `Keep going! Aim for over ${DICTATION_PASS_THRESHOLD}% match (red words were missed or different).`
                    )
                  ) : (
                    `Speak this sentence clearly to score over ${DICTATION_PASS_THRESHOLD}%.`
                  )}
                </p>
              </div>
            </div>

            {step3Index < lesson.lines.length - 1 ? (
              <Button
                disabled={!currentLinePassed}
                onClick={() => goToStep3Line(step3Index + 1)}
              >
                {currentLinePassed ? (
                  <>
                    Next line ({step3Index + 2} / {lesson.lines.length}){" "}
                    <ArrowRight size={18} />
                  </>
                ) : (
                  `Reach > ${DICTATION_PASS_THRESHOLD}% to continue`
                )}
              </Button>
            ) : (
              <Button
                disabled={passedCount < lesson.lines.length && !currentLinePassed}
                onClick={() => unlockAndGo(4)}
              >
                {passedCount >= lesson.lines.length || currentLinePassed ? (
                  <>
                    Move to Step 4: Full Shadowing <ArrowRight size={18} />
                  </>
                ) : (
                  `Complete all lines (> ${DICTATION_PASS_THRESHOLD}%) to unlock Step 4`
                )}
              </Button>
            )}
          </section>
        </main>
      ) : (
        /* ==================== STEP 4: FULL-LESSON SHADOWING ==================== */
        <main className="shadow-player-main">
          <div className="shadow-player-heading">
            <span className="eyebrow">STEP 4 OF 4 · FULL-LESSON SHADOWING</span>
            <h1>Shadow the whole story</h1>
            <p>
              {lesson.level} · {lesson.lines.length} lines · Choose your rounds
              and shadow smoothly all the way to the end.
            </p>
          </div>

          <section
            className={`card shadow-setup ${step4Started ? "shadow-setup-compact" : ""}`}
          >
            <h2>Practice rounds</h2>
            {!step4Started && (
              <p className="muted">
                Complete at least 1× round to finish today’s Shadowing and earn
                your daily meal. Audio keeps playing even when your phone screen
                locks.
              </p>
            )}
            <RepeatOptions
              lesson={lesson}
              value={step4Repeats}
              onChange={changeStep4Repeats}
            />
          </section>

          <section className="card shadow-audio-card">
            <div className="shadow-audio-track">
              <Waveform active={playing} />
              <div className="shadow-time-row">
                <span>{formatAudioTime(step4Time)}</span>
                <input
                  type="range"
                  min={0}
                  max={totalStep4Duration}
                  value={Math.min(step4Time, totalStep4Duration)}
                  step={0.1}
                  aria-label="Audio position"
                  onChange={(event) => {
                    const audio = audioRef.current;
                    if (!audio) return;
                    const v = Number(event.target.value);
                    audio.currentTime = v;
                    setStep4Time(v);
                    persistFlow({ step4Time: v });
                  }}
                />
                <span>{formatAudioTime(totalStep4Duration)}</span>
              </div>
            </div>
          </section>

          {preparing && (
            <p className="small muted">Preparing your private audio…</p>
          )}

          {step4Position.phase === "practice" && (
            <p className="shadow-round">
              <Clock3 size={15} /> Round {step4Position.round} of {step4Repeats}
            </p>
          )}

          <section className="card shadow-line-card">
            <div className="shadow-line-top">
              <span>
                {step4ActiveLine.speaker.toUpperCase()} · LINE{" "}
                {step4Position.line} OF {lesson.lines.length}
              </span>
              <button
                type="button"
                className="text-button"
                onClick={() => setStep4Meaning((value) => !value)}
                aria-pressed={step4Meaning}
              >
                <Eye size={17} /> {step4Meaning ? "Hide meaning" : "Show meaning"}
              </button>
            </div>
            <h2>{step4ActiveLine.text}</h2>
            {step4Meaning && (
              <p className="shadow-translation">
                {step4ActiveLine.translation}
              </p>
            )}
            {step4Position.phase === "practice" && (
              <div className="shadow-stages">
                {["0.75× Listen", "Your turn", "1× Replay", "Next line"].map(
                  (stage) => (
                    <span
                      key={stage}
                      className={step4Position.stage === stage ? "active" : ""}
                    >
                      {stage === "Your turn" &&
                      step4Position.stage === stage
                        ? `${Math.ceil(step4Position.remaining)}s · `
                        : ""}
                      {stage}
                    </span>
                  ),
                )}
              </div>
            )}
          </section>

          <section className="card shadow-transcript">
            <h2>Transcript</h2>
            <div ref={transcriptRef} className="shadow-transcript-list">
              {lesson.lines.map((line) => (
                <div
                  key={line.id}
                  data-line={line.id}
                  className={line.id === step4Position.line ? "active" : ""}
                >
                  <span>{line.id}</span>
                  <b>{line.speaker}</b>
                  <p>{line.text}</p>
                </div>
              ))}
            </div>
          </section>

          <div className="shadow-controls">
            <button
              type="button"
              onClick={() => seekStep4(-10)}
              aria-label="Back ten seconds"
            >
              −10s
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => void toggleStep4Playback()}
              disabled={!ready}
            >
              {playing ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Volume2 size={18} />
              )}
              {playing
                ? "Pause"
                : step4Started
                  ? "Continue"
                  : `Start ${step4Repeats}× Shadowing`}
            </button>
            <button
              type="button"
              onClick={() => seekStep4(10)}
              aria-label="Forward ten seconds"
            >
              +10s
            </button>
          </div>
          <p className="shadow-safety">
            Set your rounds before you travel. Keep your phone away while
            moving.
          </p>
        </main>
      )}

      {noteModal && (
        <Modal
          title={
            noteModal.existingId
              ? "Edit saved Library word"
              : "Save to your Library"
          }
          onClose={() => !savingNote && setNoteModal(null)}
        >
          <div className="shadow-note-form">
            {noteModal.matchedWord && (
              <p className="shadow-note-match-badge">
                <Sparkles size={14} /> Matched in dictionary (
                {noteModal.matchedWord.ipaUS ||
                  noteModal.matchedWord.partOfSpeech}
                ) — meaning auto-filled
              </p>
            )}
            <label>
              <span>Word or phrase</span>
              <input
                value={noteModal.text}
                onChange={(e) =>
                  setNoteModal({ ...noteModal, text: e.target.value })
                }
                placeholder="e.g. catch my breath"
              />
            </label>
            <label>
              <span>Vietnamese meaning (for tomorrow’s review)</span>
              <input
                value={noteModal.meaningVi}
                onChange={(e) =>
                  setNoteModal({ ...noteModal, meaningVi: e.target.value })
                }
                placeholder="Nhập nghĩa tiếng Việt ngắn gọn…"
                autoFocus
              />
            </label>
            <div className="shadow-note-context">
              <small>CONTEXT FROM THIS LESSON</small>
              <p>{noteModal.exampleEn}</p>
              <p className="muted">{noteModal.exampleVi}</p>
            </div>
            {noteError && (
              <p className="error" role="alert">
                {noteError}
              </p>
            )}
            <Button
              disabled={savingNote}
              onClick={() => void submitNote()}
            >
              {savingNote
                ? "Saving…"
                : noteModal.existingId
                  ? "Update note"
                  : "Save to Library"}
            </Button>
            <Button
              secondary
              disabled={savingNote}
              onClick={() => setNoteModal(null)}
            >
              Cancel
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(flowContent, document.body)
    : flowContent;
}
