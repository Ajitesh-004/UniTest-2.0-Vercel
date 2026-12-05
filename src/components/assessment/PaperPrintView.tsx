import React from "react";
import { formatMcqOption, getMcqAnswerDisplay } from "@/lib/evaluation/mcq-display";
import type { Assessment } from "@/lib/schemas";

export type PaperPrintMode = "paper" | "answer_key";

export function PaperPrintView({ paper, printMode }: { paper: Assessment; printMode: PaperPrintMode }) {
  return (
    <div className="hidden print-only">
      <div className="mb-6 border-b-2 border-slate-900 pb-4">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold uppercase">{paper.title}</h1>
            <p className="mt-1 text-sm">
              Subject: <strong>{paper.subject}</strong> | Level:{" "}
              <strong>{paper.academicLevel}</strong>
            </p>
          </div>
          <div className="text-right font-mono text-sm">
            <div>Maximum Marks: {paper.totalMarks}</div>
            <div>Duration: {paper.durationMinutes} Minutes</div>
            <div className="mt-1 font-bold uppercase">
              {printMode === "paper"
                ? "QUESTION PAPER"
                : "OFFICIAL ANSWER KEY & MARKING RUBRIC"}
            </div>
          </div>
        </div>
        {printMode === "paper" && (
          <p className="mt-3 text-xs italic">
            Instructions: Attempt all questions. Marks are indicated against each question. Write
            legible, structured responses for subjective items.
          </p>
        )}
      </div>

      <div className="space-y-5">
        {paper.questions.map((q, idx) => (
          <div key={q.id} className="print-break-inside-avoid border-b border-slate-200 pb-4">
            <div className="flex items-baseline justify-between">
              <p className="text-sm font-semibold">
                Q{idx + 1}. {q.questionText}
              </p>
              <span className="ml-4 shrink-0 font-mono text-xs font-bold">
                [{q.maxMarks} {q.maxMarks === 1 ? "Mark" : "Marks"}]
              </span>
            </div>

            {q.options && q.options.length > 0 && (
              <div className="mt-2 grid grid-cols-2 gap-1.5 pl-4 text-xs">
                {q.options.map((opt, oIdx) => (
                  <div key={oIdx}>
                    {q.type === "mcq"
                      ? formatMcqOption(opt, oIdx)
                      : `(${String.fromCharCode(65 + oIdx)}) ${opt}`}
                  </div>
                ))}
              </div>
            )}

            {printMode === "answer_key" && (
              <div className="mt-2 space-y-1 rounded border border-slate-300 bg-slate-50 p-2 pl-4 text-xs">
                {q.type === "mcq" && (
                  <div>
                    <strong>Correct Choice:</strong>{" "}
                    {getMcqAnswerDisplay(q.options, q.correctAnswer).label}
                  </div>
                )}
                <div>
                  <strong>{q.type === "mcq" ? "Expected Answer:" : "Correct / Expected Answer:"}</strong>{" "}
                  {q.expectedAnswer}
                </div>
                <div>
                  <strong>Explanation:</strong> {q.explanation}
                </div>
                <div>
                  <strong>Bloom&apos;s Level:</strong> {q.bloomLevel} |{" "}
                  <strong>Concept:</strong> {q.concept}
                </div>
                {q.rubric.length > 0 && (
                  <div>
                    <strong>Rubric ({q.maxMarks}m):</strong>{" "}
                    {q.rubric
                      .map((r) => `[${r.maxPoints}m] ${r.criterion} (${r.description})`)
                      .join("; ")}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
