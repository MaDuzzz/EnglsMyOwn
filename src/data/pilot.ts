import source from "../../content/vocabulary-pilot-v2.json";
import { validateImport } from "../lib/content";
import {
  dayKey,
  emptyLearning,
  previousDay,
  type Learning,
} from "../lib/model";

// Development-only import. Authenticated production reads canonical entries from Firestore.
export const { words, lessons } = validateImport(source);
export function pilotLearning(
  scenario: "fresh" | "review" = "fresh",
): Learning {
  const learning = emptyLearning();
  if (scenario === "review") {
    const day = previousDay(dayKey());
    learning.library = [
      {
        id: "pilot-note-1",
        text: "detour",
        meaningVi: "đường vòng, sự đi chệch lộ trình",
        lessonId: "pilot-01",
        lessonTitle: "The Interview Detour",
        lineId: 1,
        exampleEn: "I took the wrong train and ended up on an unexpected detour.",
        exampleVi: "Tôi lên nhầm tàu và bị đi vòng ngoài dự kiến.",
        savedDay: day,
        partOfSpeech: "noun",
        createdAt: Date.now() - 86400000,
      },
      {
        id: "pilot-note-2",
        text: "make it on time",
        meaningVi: "đến kịp giờ",
        lessonId: "pilot-01",
        lessonTitle: "The Interview Detour",
        lineId: 4,
        exampleEn: "I was worried I would not make it on time for the interview.",
        exampleVi: "Tôi đã lo mình sẽ không đến kịp giờ phỏng vấn.",
        savedDay: day,
        partOfSpeech: "phrase",
        createdAt: Date.now() - 86300000,
      },
      {
        id: "pilot-note-3",
        text: "catch my breath",
        meaningVi: "lấy lại hơi thở, bình tĩnh lại",
        lessonId: "pilot-01",
        lessonTitle: "The Interview Detour",
        lineId: 9,
        exampleEn: "Give me a second to catch my breath before we start.",
        exampleVi: "Cho tôi một giây lấy lại hơi trước khi mình bắt đầu nhé.",
        savedDay: day,
        partOfSpeech: "phrase",
        createdAt: Date.now() - 86200000,
      },
    ];
  }
  return learning;
}
