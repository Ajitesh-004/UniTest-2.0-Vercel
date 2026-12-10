import type { Question } from "@/lib/schemas";

/** Preserve criterion order and relative weights while allocating positive points. */
export function matchRubricToQuestionMarks<T extends Pick<Question, "maxMarks" | "rubric">>(question: T): T {
  const { maxMarks, rubric } = question;
  if (!rubric.length) return question;

  const total = rubric.reduce((sum, criterion) => sum + criterion.maxPoints, 0);
  if (Math.abs(total - maxMarks) < 1e-9) return question;

  const largestWeight = rubric.reduce((max, criterion) => Math.max(max, criterion.maxPoints), 0);
  const totalWeight = rubric.reduce((sum, criterion) => sum + criterion.maxPoints / largestWeight, 0);
  const units = Math.max(rubric.length, Math.round(maxMarks * 100));
  let cumulativeWeight = 0;
  let allocated = 0;
  return {
    ...question,
    rubric: rubric.map((criterion, index) => {
      cumulativeWeight += criterion.maxPoints / largestWeight;
      const remaining = rubric.length - index - 1;
      const end = remaining === 0 ? units : Math.min(units - remaining,
        Math.max(allocated + 1, Math.round(cumulativeWeight / totalWeight * units)));
      const maxPoints = Number(((end - allocated) * maxMarks / units).toPrecision(15));
      allocated = end;
      return { ...criterion, maxPoints };
    }),
  };
}
