import type {
  BloomLevel,
  DifficultyLevel,
  Question,
  QuestionEvaluation,
  StudentAnswerInput,
} from "@/lib/schemas";
import { normalizeOptionText, resolveMcqOptionIndex } from "./mcq";

/**
 * Deterministic objective question scorer and marks breakdown calculator.
 * Handles MCQ and True/False grading without unnecessary LLM calls, plus Bloom & difficulty rollups.
 */

function normalizeObjectiveText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    // Strip leading option prefixes like "A) ", "B. ", "(C) " when comparing option values
    .replace(/^(?:\([a-d]\)|[a-d][.)])\s*/i, "")
    .replace(/\s+/g, " ");
}

export function isObjectiveQuestion(question: Question): boolean {
  return question.type === "mcq" || question.type === "true_false";
}

/**
 * Deterministically evaluates an MCQ or True/False response.
 */
export function evaluateObjectiveQuestion(
  question: Question,
  answer?: StudentAnswerInput
): QuestionEvaluation {
  const responseText = answer?.responseText?.trim() ?? "";
  const correctIndex = question.type === "mcq"
    ? resolveMcqOptionIndex(question.options, question.correctAnswer)
    : -1;
  const correctAnswer = question.options[correctIndex] ?? question.correctAnswer;

  if (!responseText) {
    return {
      questionId: question.id,
      marksAwarded: 0,
      maxMarks: question.maxMarks,
      correctness: "unanswered",
      explanation: question.explanation,
      identifiedMisconception: null,
      relevantConcept: question.concept,
      topic: question.topic,
      bloomLevel: question.bloomLevel,
      difficulty: question.difficulty,
      recommendedRevision: `Review core principles of "${question.concept}" (${question.topic}) and attempt timed practice questions.`,
      constructiveFeedback: `No answer was submitted for this question. Expected answer: ${correctAnswer}.`,
      studentResponse: "",
      handwrittenTranscription: null,
    };
  }

  const isExactMatch = question.type !== "mcq"
    ? normalizeObjectiveText(responseText) === normalizeObjectiveText(correctAnswer)
    : correctIndex >= 0
      ? resolveMcqOptionIndex(question.options, responseText) === correctIndex
      // Legacy papers with unresolvable option metadata still allow a literal match.
      : normalizeOptionText(responseText) === normalizeOptionText(correctAnswer);

  if (isExactMatch) {
    return {
      questionId: question.id,
      marksAwarded: question.maxMarks,
      maxMarks: question.maxMarks,
      correctness: "correct",
      explanation: question.explanation,
      identifiedMisconception: null,
      relevantConcept: question.concept,
      topic: question.topic,
      bloomLevel: question.bloomLevel,
      difficulty: question.difficulty,
      recommendedRevision: `Continue reinforcing "${question.concept}" with higher-order application problems.`,
      constructiveFeedback: `Correct! You accurately identified "${correctAnswer}".`,
      studentResponse: responseText,
      handwrittenTranscription: null,
    };
  }

  return {
    questionId: question.id,
    marksAwarded: 0,
    maxMarks: question.maxMarks,
    correctness: "incorrect",
    explanation: question.explanation,
    identifiedMisconception: `Selected "${responseText}" instead of "${correctAnswer}" on ${question.concept}.`,
    relevantConcept: question.concept,
    topic: question.topic,
    bloomLevel: question.bloomLevel,
    difficulty: question.difficulty,
    recommendedRevision: `Revisit "${question.concept}" under ${question.topic}, focusing on why "${correctAnswer}" holds true.`,
    constructiveFeedback: `Your selection ("${responseText}") is incorrect. The correct answer is "${correctAnswer}". Study the explanation below to address the gap.`,
    studentResponse: responseText,
    handwrittenTranscription: null,
  };
}

/**
 * Computes deterministic Bloom's Taxonomy and Difficulty breakdowns from evaluated questions.
 */
export function computeAssessmentBreakdowns(evaluations: QuestionEvaluation[]): {
  totalMarksAwarded: number;
  totalMaxMarks: number;
  percentage: number;
  bloomBreakdown: {
    bloomLevel: BloomLevel;
    awarded: number;
    max: number;
    percentage: number;
    count: number;
  }[];
  difficultyBreakdown: {
    difficulty: DifficultyLevel;
    awarded: number;
    max: number;
    percentage: number;
    count: number;
  }[];
} {
  let totalMarksAwarded = 0;
  let totalMaxMarks = 0;

  const bloomMap = new Map<
    BloomLevel,
    { awarded: number; max: number; count: number }
  >();
  const diffMap = new Map<
    DifficultyLevel,
    { awarded: number; max: number; count: number }
  >();

  for (const ev of evaluations) {
    const safeAwarded = Math.max(0, Math.min(ev.maxMarks, Number(ev.marksAwarded.toFixed(2))));
    totalMarksAwarded += safeAwarded;
    totalMaxMarks += ev.maxMarks;

    const b = bloomMap.get(ev.bloomLevel) ?? { awarded: 0, max: 0, count: 0 };
    b.awarded += safeAwarded;
    b.max += ev.maxMarks;
    b.count += 1;
    bloomMap.set(ev.bloomLevel, b);

    const d = diffMap.get(ev.difficulty) ?? { awarded: 0, max: 0, count: 0 };
    d.awarded += safeAwarded;
    d.max += ev.maxMarks;
    d.count += 1;
    diffMap.set(ev.difficulty, d);
  }

  totalMarksAwarded = Number(totalMarksAwarded.toFixed(2));
  totalMaxMarks = Number(totalMaxMarks.toFixed(2));
  const percentage =
    totalMaxMarks > 0
      ? Number(((totalMarksAwarded / totalMaxMarks) * 100).toFixed(1))
      : 0;

  const bloomOrder: BloomLevel[] = [
    "remember",
    "understand",
    "apply",
    "analyze",
    "evaluate",
    "create",
  ];
  const bloomBreakdown = bloomOrder
    .filter((lvl) => bloomMap.has(lvl))
    .map((lvl) => {
      const item = bloomMap.get(lvl)!;
      return {
        bloomLevel: lvl,
        awarded: Number(item.awarded.toFixed(2)),
        max: Number(item.max.toFixed(2)),
        percentage: item.max > 0 ? Math.round((item.awarded / item.max) * 100) : 0,
        count: item.count,
      };
    });

  const diffOrder: DifficultyLevel[] = ["easy", "medium", "hard"];
  const difficultyBreakdown = diffOrder
    .filter((lvl) => diffMap.has(lvl))
    .map((lvl) => {
      const item = diffMap.get(lvl)!;
      return {
        difficulty: lvl,
        awarded: Number(item.awarded.toFixed(2)),
        max: Number(item.max.toFixed(2)),
        percentage: item.max > 0 ? Math.round((item.awarded / item.max) * 100) : 0,
        count: item.count,
      };
    });

  return {
    totalMarksAwarded,
    totalMaxMarks,
    percentage,
    bloomBreakdown,
    difficultyBreakdown,
  };
}
