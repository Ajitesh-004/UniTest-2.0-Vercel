export function requestExamWork(scope: { assignmentId: string } | { attemptId: string }, signal: AbortSignal) {
  return fetch("/api/exams/coordinator/tick", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope),
  });
}
