import "server-only";
import { randomInt } from "node:crypto";
import {
  hasDistinctMcqOptions,
  hasMcqPositionReferences,
  resolveMcqOptionIndex,
  splitOptionLabel,
} from "@/lib/evaluation/mcq";
import type { Question } from "@/lib/schemas";
import { GeminiServiceError } from "./client";

export const MCQ_INSTRUCTIONS =
  'For "mcq" questions, provide 4 distinct, plausible, mutually exclusive options without letter prefixes and set correctAnswer to one option verbatim. Avoid references to option letters, positions, or nearby choices anywhere in the question, options, explanation, expected answer, or rubric. Explain the answer using its content.';

export function finalizeGeneratedMcq(
  question: Question,
  randomIndex: (exclusiveMax: number) => number = randomInt
): Question {
  const original = question.options.map(option => option.trim());
  const labels = original.map(splitOptionLabel);
  // Strip display labels only when the complete set follows the expected sequence.
  const consecutivelyLabeled = labels.every((label, index) => label?.index === index);
  const optionBodies = original.map((option, index) =>
    labels[index]?.index === index ? labels[index].text.trim() : option
  );
  const options = consecutivelyLabeled ? optionBodies : original;
  const correctIndex = resolveMcqOptionIndex(options, question.correctAnswer);
  const correctAnswer = options[correctIndex];

  if (!hasDistinctMcqOptions(optionBodies) || correctAnswer === undefined) {
    throw new GeminiServiceError("The AI returned an invalid multiple-choice question. Please try generating it again.");
  }

  const finalized = { ...question, options, correctAnswer };
  if (hasMcqPositionReferences(finalized)) return finalized;

  // The key stores the selected option's text. It stays attached to its content
  // while the display assigns the option's letter from its current index.
  for (let i = options.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [options[i], options[j]] = [options[j]!, options[i]!];
  }
  return finalized;
}
