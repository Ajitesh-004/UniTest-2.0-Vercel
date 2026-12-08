"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium, devices } = require(process.env.UNITEST_PLAYWRIGHT_MODULE || "playwright-core");
const base = "http://127.0.0.1:3417";
const now = new Date().toISOString();
const assignmentId = randomUUID(), attemptId = randomUUID(), priorId = randomUUID();
const participantId = randomUUID(), incidentId = randomUUID(), grantId = randomUUID();
const room = { id: "fixture-room", name: "Synthetic Classroom", enrollmentCode: "SYNTH123", teacherId: "fixture-teacher",
  subject: "Science", academicLevel: "Intro", description: "", createdAt: now, updatedAt: now };
const teacher = { uid: "fixture-teacher", email: "teacher@example.test", role: "teacher", emailVerified: true,
  fullName: "Fixture Teacher", provider: "server", createdAt: now, updatedAt: now, academicLevel: "Intro", shareProgressWithClassrooms: true };
const evidence = { id: incidentId, event: "hidden", classification: "client_observation", recordedAt: now,
  elapsedSeconds: 15, savedAnswers: 1, action: "finalized", reason: "Document hidden" };
const score = { awarded: 2, possible: 4 };
const assignment = { id: assignmentId, title: "Synthetic Midterm", sourcePaper: "Synthetic Published Paper", publishedAt: now,
  availableAt: now, closesAt: now, durationMinutes: 30, maximumMarks: 4, classrooms: [room] };
const submission = { id: participantId, name: "Synthetic Student", classroom: room.name, classroomId: room.id,
  attemptId, attemptNumber: 2, startedAt: now, submittedAt: now, reason: "integrity", status: "integrity", savedCount: 1,
  release: "locked", grading: "graded", score, integrity: true };
const metrics = { participants: 5, participationRate: 100, completionRate: 80, counts: {
  not_started: 0, in_progress: 1, normal: 3, integrity: 1, interruption: 0, expired: 0, other: 0 },
  progress: { pending: 0, review: 0, outstandingGrants: 0, released: 0, awaitingRelease: 4 }, gradedAttempts: 5,
  scoredStudents: 5, scores: { average: 65, median: 70, lowest: 40, highest: 95, distribution: [0, 0, 2, 2, 1] },
  completionTime: { seconds: 101, samples: 5 }, questions: [{ id: "q1", number: 1, students: 5, percent: 65 }],
  incidents: { hidden: 5 }, interruptions: null, retakeAttempts: null };
async function fixture(browser, theme, options) {
  const context = await browser.newContext({ ...options, acceptDownloads: true, serviceWorkers: "block" });
  await context.addInitScript(value => localStorage.setItem("unitest_theme_v2", value), theme);
  await context.route(url => url.origin !== base, route => route.abort());
  let stage = "published";
  const requests = [], errors = [], actions = [], reviews = [], grants = [];
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await context.route("**/api/**", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const body = method === "POST" ? req.postDataJSON() : null;
    requests.push({ path, method, search: Object.fromEntries(url.searchParams) });
    const json = value => route.fulfill({ json: value, headers: { "Cache-Control": "private, no-store" } });
    const asn = { ...assignment, state: stage, status: stage === "published" ? "available" : stage };
    if (path === "/api/auth/me") return json({ user: teacher });
    if (path === "/api/workspace") return json({ workspaceId: "user:fixture-teacher", educatorAssessments: [],
      activeStudentAssessments: [], results: [], masteryProfile: [], tutorHistory: [] });
    if (path === "/api/classrooms") return json({ classrooms: [room] });
    if (path === `/api/classrooms/${room.id}`) return json({ classroom: room,
      summary: { enrolledCount: 1, sharingStudentsCount: 1, totalSharedCompletions: 12, classAverageScore: 75 },
      students: [{ studentId: participantId, studentName: "Synthetic Student", joinedAt: now, sharingEnabled: true,
        completedCount: 12, averageScore: 75, recentResults: [] }] });
    if (path.endsWith("/practice-history")) return json({ page: Number(url.searchParams.get("page")), hasMore: false,
      results: [{ id: "practice", title: "Synthetic Shared Practice", percentage: 75, submittedAt: now }] });
    if (path === "/api/exams/teacher") {
      const second = url.searchParams.get("page") === "2";
      return json({ page: second ? 2 : 1, hasMore: !second,
        assignments: [{ ...asn, title: second ? "Another Synthetic Assignment" : asn.title, summary: null }] });
    }
    if (path === `/api/exams/teacher/${assignmentId}`) {
      if (method === "POST") {
        assert.equal(body.confirmed, true);
        assert.match(body.requestKey, /^[a-f0-9-]{36}$/);
        stage = body.action === "close" ? "closed" : "archived";
        actions.unshift({ action: body.action, at: now });
        return json({ state: stage });
      }
      const view = url.searchParams.get("view");
      if (view === "submissions") return json({ page: 1, hasMore: false, submissions: [{ ...submission, retakes: grants.length }] });
      if (view === "scores") return route.fulfill({ headers: { "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="exam-scores.csv"', "Cache-Control": "private, no-store" },
        body: "Student,Grade\r\nSynthetic Student,2\r\n" });
      return json({ assignment: asn, metrics, suppression: null, actions });
    }
    if (path === `/api/exams/assignments/${assignmentId}/retakes`) {
      if (method === "POST") {
        if (body.action === "grant") {
          assert.equal(body.participationId, participantId);
          assert.equal(body.extraAttempts, 1);
          grants.push({ id: grantId, remaining: 1, expiresAt: new Date(Date.now() + 7200000).toISOString() });
        } else {
          assert.equal(body.grantId, grantId);
          grants.pop();
        }
        return json({ ok: true });
      }
      return json({ participants: [{ id: participantId, name: submission.name, classroom: room.name, grants, score }],
        canGrant: stage === "published", cap: new Date(Date.now() + 86400000).toISOString() });
    }
    if (path.includes("/attempts/")) {
      if (method === "POST") {
        assert.equal(body.incidentId, incidentId);
        reviews.unshift({ ...body, reviewer: teacher.fullName, recordedAt: now });
        return json({ recordedAt: now, outcome: body.outcome });
      }
      const past = path.endsWith(priorId);
      const history = [attemptId, priorId].map((id, i) => ({ id, attempt_number: 2 - i, state: "finalized",
        started_at: now, submitted_at: now, submission_reason: i ? "normal" : "integrity", recovery_count: 0,
        retake: !i, grading: "graded", awarded: 2, possible: 4, integrity: !i }));
      return json({ title: asn.title, participationId: participantId, name: submission.name, classroom: room.name, number: past ? 1 : 2,
        state: "finalized", startedAt: now, deadlineAt: now, submittedAt: now, reason: past ? "normal" : "integrity", recoveryCount: 0,
        latestScore: score, retakeGrantId: past ? null : grantId, incidents: past ? [] : [evidence], interruptions: [], reviews,
        grants: [], history, timeline: [{ at: now, label: "Submission confirmed" }],
        grade: { ...score, gradedAt: now, releasedAt: null, questions: [{ id: "q1", type: "mcq", text: "Find the noble gas.",
          options: ["Hydrogen", "Oxygen", "Helium"], correctAnswer: "C", correctness: "incorrect", studentResponse: "B",
          awarded: 0, possible: 2, feedback: "Synthetic feedback", attached: false }] }, hasMore: false, page: 1 });
    }
    return json({});
  });
  const section = page.getByRole("region", { name: "Assignment details" });
  const attempt = page.getByRole("region", { name: "Attempt details" });
  await page.goto(base + "/educator/classrooms");
  await page.getByText("Synthetic Published Paper", { exact: false }).first().waitFor();
  assert.equal(await page.locator("html").evaluate(el => el.classList.contains("dark")), theme === "dark");
  const filters = page.locator("form").filter({ has: page.getByLabel("Assignment or question paper") });
  await filters.getByLabel("Assignment or question paper").fill("Synthetic");
  await filters.getByLabel("Classroom").selectOption(room.id);
  await filters.getByLabel("Status").selectOption("available");
  await filters.getByRole("button", { name: "Apply filters" }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByText("Another Synthetic Assignment").waitFor();
  await page.getByRole("button", { name: "Previous", exact: true }).click();
  await page.getByRole("button", { name: "View assignment" }).click();
  await section.getByText("Consent-authorized analytics", { exact: true }).waitFor();
  await section.getByText(/median 70%/).waitFor();
  await section.getByRole("button", { name: "View attempt" }).click();
  await attempt.getByText("B. Oxygen", { exact: true }).first().waitFor();
  await attempt.getByText("C. Helium", { exact: true }).first().waitFor();
  await attempt.getByRole("button", { name: "Attempt 1", exact: true }).click();
  await attempt.getByText("Synthetic Student · Attempt 1", { exact: true }).waitFor();
  await attempt.getByRole("button", { name: "Attempt 2", exact: true }).click();
  await attempt.getByLabel("Review outcome").selectOption("insufficient_evidence");
  await attempt.getByLabel("Private remarks").fill("Synthetic reviewed note");
  await attempt.getByRole("button", { name: "Record review" }).click();
  await attempt.getByText(/Synthetic reviewed note/).waitFor();
  await attempt.getByRole("button", { name: "Manage retakes" }).click();
  await attempt.getByLabel("Reason", { exact: true }).fill("Synthetic retake");
  await attempt.getByRole("button", { name: "Grant Retake" }).click();
  await attempt.getByText("Retake granted.").waitFor();
  await attempt.getByRole("button", { name: "Revoke unused grant" }).click();
  await attempt.getByText("Unused retake revoked.").waitFor();
  const download = page.waitForEvent("download");
  await section.getByRole("link", { name: "Download scores CSV" }).click();
  assert.equal((await download).suggestedFilename(), "exam-scores.csv");
  await page.getByRole("button", { name: "View shared practice history" }).click();
  await page.getByText(/Synthetic Shared Practice/).waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await section.getByRole("button", { name: "Close assignment" }).click();
  const dialog = page.getByRole("dialog");
  assert(await dialog.getByRole("button", { name: "Go back" }).evaluate(el => el === document.activeElement));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await section.getByRole("button", { name: "Close assignment" }).click();
  await dialog.getByRole("button", { name: "Confirm close" }).click();
  await section.getByRole("button", { name: "Archive assignment" }).click();
  await dialog.getByRole("button", { name: "Confirm archive" }).click();
  await section.getByText("Assignment status: archived").waitFor();
  assert(requests.some(r => r.path.endsWith("/teacher") && r.search.page === "2" && r.search.status === "available" && r.search.q === "Synthetic" && r.search.classroom === room.id));
  assert.deepEqual(errors, []);
  console.log(theme + ": assignment filters, paging, analytics, grades, attempt history, incident review, grant/revoke, CSV, practice history, modal, close/archive, no overflow");
  await context.close();
}
(async () => {
  for (const path of ["/api/exams/teacher", `/api/exams/teacher/${assignmentId}?view=scores`,
    `/api/exams/teacher/${assignmentId}/attempts/${attemptId}`]) {
    const resp = await fetch(base + path);
    assert.equal(resp.status, 404);
    assert.match(resp.headers.get("cache-control"), /private, no-store/);
  }
  console.log("Unmocked production APIs: private 404 on teacher list, export and attempt.");
  const browser = await chromium.launch({ executablePath: process.env.UNITEST_CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  try {
    await fixture(browser, "light", { viewport: { width: 1440, height: 900 } });
    await fixture(browser, "dark", devices["Pixel 7"]);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
