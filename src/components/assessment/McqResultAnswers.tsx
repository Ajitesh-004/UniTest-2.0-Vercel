import React from "react";
import { formatMcqOption, getMcqAnswerDisplay } from "@/lib/evaluation/mcq-display";
import type { Question, QuestionEvaluation } from "@/lib/schemas";
import { cn } from "@/lib/utils";

interface McqResultAnswersProps {
  question: Pick<Question, "options" | "correctAnswer">;
  evaluation: Pick<QuestionEvaluation, "correctness" | "studentResponse">;
}

const correctStyle = "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200";
const incorrectStyle = "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200";
const neutralStyle = "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-200";

export function McqResultAnswers({ question, evaluation }: McqResultAnswersProps) {
  const options = question.options ?? [];
  const correct = getMcqAnswerDisplay(options, question.correctAnswer);
  const selected = evaluation.correctness === "unanswered" || !evaluation.studentResponse?.trim()
    ? null
    : getMcqAnswerDisplay(options, evaluation.studentResponse);
  const selectedStyle = selected && evaluation.correctness === "incorrect" ? incorrectStyle : neutralStyle;

  return (
    <div className="mt-4 space-y-3 text-sm">
      <dl className="grid gap-2 sm:grid-cols-2">
        <div className={cn("min-w-0 rounded-lg border p-3", selectedStyle)}>
          <dt className="text-xs font-semibold">Your answer</dt>
          <dd className="mt-1 break-words">{selected?.label ?? "No answer submitted"}</dd>
        </div>
        <div className={cn("min-w-0 rounded-lg border p-3", correct.index >= 0 ? correctStyle : neutralStyle)}>
          <dt className="text-xs font-semibold">Correct answer</dt>
          <dd className="mt-1 break-words">{correct.label}</dd>
        </div>
      </dl>

      {options.length > 0 && (
        <ul aria-label="Answer options" className="space-y-1.5">
          {options.map((option, index) => {
            const isCorrect = index === correct.index;
            const isSelected = index === selected?.index;
            const isIncorrectSelection = !isCorrect && isSelected && evaluation.correctness === "incorrect";

            return (
              <li
                key={index}
                className={cn(
                  "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2",
                  isCorrect ? correctStyle : isIncorrectSelection ? incorrectStyle : neutralStyle
                )}
              >
                <span className="min-w-0 break-words">{formatMcqOption(option, index)}</span>
                {(isCorrect || isSelected) && (
                  <span className="text-xs font-semibold">
                    {isSelected && "Selected"}
                    {isSelected && (isCorrect || isIncorrectSelection) && " · "}
                    {isCorrect && "Correct"}
                    {isIncorrectSelection && "Incorrect"}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
