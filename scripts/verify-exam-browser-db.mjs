import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { verifyExamClosure } from "./verify-exam-browser-closure.mjs";
import { verifyPracticeBrowser } from "./verify-practice-browser.mjs";
import { benchmarkExamApi } from "./benchmark-exam-api.mjs";
import { serveExamDeviceFixture } from "./serve-exam-device-fixture.mjs";
import { Pool } from "@neondatabase/serverless";

const runtime = new URL(process.env.UNITEST_EXAM_WIRE_URL ?? "");
const ownerUrl = new URL(process.env.UNITEST_EXAM_WIRE_OWNER_URL ?? "");
for (const [url, role] of [[runtime, "exam_runtime"], [ownerUrl, "exam_owner"]]) {
  assert(process.env.UNITEST_DISPOSABLE_WIRE === "1" && url.protocol === "postgresql:" &&
    url.hostname === "127.0.0.1" && url.port === process.env.UNITEST_WIRE_DATABASE_PORT &&
    url.pathname === "/unitest_exam_wire" && url.username === role, "Disposable browser database required");
}
for (const file of [".env", ".env.local", ".env.development", ".env.development.local"]) {
  assert(!existsSync(file), "Existing environment files must be kept out of the disposable Next process");
}

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.UNITEST_PLAYWRIGHT_MODULE ??
  "../node_modules/.cache/unitest-exam-browser/node_modules/playwright-core");
const base = "http://127.0.0.1:3437";
const email = new Map();
const worker = randomUUID() + randomUUID();
const sessionSeed = randomUUID() + randomUUID();
const physical = process.env.UNITEST_BROWSER_FOCUS === "physical";
const password = `LocalExam-${randomUUID()}!`;
let failGrading = false;
const counts = { email: 0, generate: 0, grading: 0 };
const gradingFaults = new Map();
const server = createServer(async (request, response) => {
  try {
    const pieces = [];
    for await (const piece of request) pieces.push(piece);
    const body = JSON.parse(Buffer.concat(pieces).toString());
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/fixture-email") {
      assert(body.to.every(value => value.endsWith("@example.test")));
      for (const address of body.to) email.set(address, body.text);
      counts.email++;
      response.end(JSON.stringify({ id: "synthetic-message" }));
      return;
    }
    if (request.url?.includes(":streamGenerateContent")) {
      response.setHeader("Content-Type", "text/event-stream");
      response.end("data: " + JSON.stringify({ candidates: [{
        content: { role: "model", parts: [{ text: "Synthetic tutor explanation. $x^2$\n\n| Gas | Number |\n| --- | --- |\n| Helium | 2 |\n\n```javascript\nconst helium = 2;\n```" }] },
        finishReason: "STOP",
      }] }) + "\n\n");
      return;
    }
    const text = JSON.stringify(body);
    let output;
    if (text.includes("Exact Question Count")) {
      counts.generate++;
      const prompt = body.contents.flatMap(item => item.parts).map(part => part.text ?? "").join("\n");
      const count = Number(/Exact Question Count: (\d+)/.exec(prompt)[1]);
      const types = /Allowed Question Types: ([^\n]+)/.exec(prompt)[1].split(", ");
      const defaults = {
        expectedAnswer: "Helium is a noble gas.", explanation: "Helium is a noble gas with a filled outer shell.",
        difficulty: "easy", bloomLevel: "remember", topic: "Elements", concept: "Elements", maxMarks: 2,
        rubric: [{ criterion: "Accuracy", maxPoints: 2, description: "Names the correct element." }],
      };
      output = { title: "Synthetic question paper", subject: "Chemistry", materialSummary: "Synthetic material about the elements.",
        concepts: [{ name: "Elements", topic: "Elements", description: "Atomic chemistry", importance: "core", prerequisites: [] }],
        questions: Array.from({ length: count }, (_, index) => {
          const type = types[index % types.length];
          const isMcq = type === "mcq";
          return { ...defaults, type, questionText: isMcq ? "Choose the noble gas. Question " + (index + 1) :
            "Explain why helium is a noble gas. Question " + (index + 1),
            options: isMcq ? ["Oxygen", "Helium", "Nitrogen", "Hydrogen"] : [], correctAnswer: isMcq ? "B" : "Helium" };
        }) };
    } else if (text.includes("marksAwarded") && text.includes("evaluations")) {
      counts.grading++;
      const latency = Number(process.env.UNITEST_BENCH_AI_DELAY_MS ?? "0");
      if (latency > 0 && latency <= 3000) await delay(latency);
      const marker = /D2-(transient-429|transient-503|exhausted|success)/.exec(text)?.[1];
      const calls = marker ? (gradingFaults.get(marker)?.calls ?? 0) + 1 : 0;
      const status = marker === "exhausted" ? 503 : marker === "transient-429" && calls === 1 ? 429 :
        marker === "transient-503" && calls === 1 ? 503 : 200;
      if (marker) gradingFaults.set(marker, { calls, statuses: [...(gradingFaults.get(marker)?.statuses ?? []), status] });
      if (status !== 200) {
        response.statusCode = status;
        if (status === 429) response.setHeader("Retry-After", "1");
        response.end(JSON.stringify({ error: { code: status, message: "Synthetic temporary grading failure",
          status: status === 429 ? "RESOURCE_EXHAUSTED" : "UNAVAILABLE" } }));
        return;
      }
      if (failGrading) {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: { code: 400, message: "Synthetic evaluation unavailable", status: "INVALID_ARGUMENT" } }));
        return;
      }
      const prompt = body.contents.flatMap(item => item.parts).map(part => part.text ?? "").join("\n");
      const ids = [...new Set([...prompt.matchAll(/<untrusted_student_response question_id="([^"]+)"/g)]
        .map(match => match[1]))];
      const fallback = (await pool.query(`SELECT q->>'id' AS id FROM exam_paper_snapshots s,
        jsonb_array_elements(s.content->'questions') q WHERE q->>'type'='short_answer' LIMIT 1`)).rows[0]?.id;
      output = { evaluations: [...new Set(ids.length ? ids : [fallback])].map(questionId => ({
        questionId, marksAwarded: 1, correctness: "partial", explanation: "Synthetic marking.",
        recommendedRevision: "Review noble gases.", constructiveFeedback: "Synthetic feedback on the written response.",
      })) };
    } else {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: { message: "No synthetic provider response for this request" } }));
      return;
    }
    response.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(output) }] },
      finishReason: "STOP" }] }));
  } catch {
    response.statusCode = 500;
    response.end(JSON.stringify({ error: { message: "Synthetic provider input did not match the fixture" } }));
  }
});

const pool = new Pool({ connectionString: ownerUrl.toString(), max: 2, connectionTimeoutMillis: 4000 });
let app, browser;
let passed = 0;
const failures = [];
function complete(title) { passed++; console.log("PASS " + title); }
async function poll(fn, label, ms = 90_000) {
  const end = Date.now() + ms;
  do {
    const result = await fn().catch(() => null);
    if (result) return result;
    await delay(250);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + label);
}
async function api(context, path, body, expected = 200, method = body === undefined ? "GET" : "POST", origin = base) {
  const response = await context.request.fetch(base + path, { method,
    headers: origin ? { origin } : {}, ...(body === undefined ? {} : { data: body }) });
  const raw = await response.text();
  let json;
  try { json = JSON.parse(raw); } catch { json = raw; }
  if (expected !== undefined) assert.equal(response.status(), expected,
    method + " " + path + " returned " + response.status() + " " + (json?.error ?? json?.code ?? ""));
  return { json, status: response.status(), headers: response.headers() };
}
async function moveClock(seconds) {
  await pool.query("UPDATE browser_clock.offset_state SET elapsed=$1::int*interval '1 second'", [seconds]);
}
async function onboard(context, role, identity = role, beforeVerification) {
  const page = await context.newPage();
  const address = identity + "@example.test";
  await page.goto(base + "/signup");
  await page.locator("#signup-name").fill("Synthetic " + role);
  if (role === "teacher") await page.getByRole("button", { name: /teacher|educator/i }).first().click();
  await page.locator("#signup-email").fill(address);
  await page.locator("#signup-pw").fill(password);
  await page.locator("#signup-confirm-pw").fill(password);
  await page.getByRole("checkbox", { name: /at least 18/i }).check();
  await page.getByRole("checkbox", { name: /Terms of Use/i }).check();
  const response = page.waitForResponse(res => res.url() === base + "/api/auth/signup");
  await page.locator('button[type="submit"]').click();
  const signup = await response;
  assert(signup.ok(), "Synthetic signup failed: " + signup.status() + " " + (await signup.json()).error);
  await beforeVerification?.();
  const url = await poll(async () => email.get(address)?.match(/http:\/\/127\.0\.0\.1:3437\/verify-email[^\s<>]+/)?.[0], "mocked email");
  await page.goto(url);
  await poll(async () => (await api(context, "/api/auth/me")).json?.user?.emailVerified, "verified session");
  return page;
}

async function setupAccount(context, role, identity = role) {
  const address = identity + "@example.test";
  await api(context, "/api/auth/signup", { fullName: "Synthetic " + role, email: address, password, role,
    adultConfirmed: true, acceptedPolicyVersion: "2026-12-10" }, 201);
  const link = await poll(() => Promise.resolve(email.get(address)?.match(/http:\/\/127\.0\.0\.1:3437\/verify-email[^\s<>]+/)?.[0]), "fixture verification link");
  await api(context, "/api/auth/verify", { action: "verify_link", email: address, token: new URL(link).searchParams.get("token") });
  return context.newPage();
}
async function preflight(page, mode = "Exam") {
  const pattern = mode === "Retake" ? /^Start Retake$/ : /^Review rules and start$/;
  await page.getByRole("button", { name: pattern }).click();
  await page.getByLabel(/I acknowledge the current rules/).check();
  const response = page.waitForResponse(res => res.url().endsWith("/start") && res.request().method() === "POST");
  await page.getByRole("button", { name: "Enter Fullscreen & Start " + mode }).click();
  const start = await response;
  assert(start.ok(), "Start failed: " + (await start.json()).error);
  const attempt = (await start.json()).attempt;
  await page.getByRole("button", { name: "Review & Submit" }).waitFor();
  assert(await page.evaluate(() => document.fullscreenElement === document.documentElement));
  return attempt;
}
const exam = "/api/exams";
const teach = exam + "/teacher";
const studentExams = exam + "/student";

async function verifyTutor(page) {
  const probe = await page.context().request.post(base + "/api/tutor/stream", {
    headers: { origin: base }, data: { message: "Explain helium using an equation.", intent: "explain" }, timeout: 30_000,
  });
  assert(probe.ok(), "Authenticated Tutor stream returned HTTP " + probe.status());
  assert.match(await probe.text(), /"type":"done"/);
  complete("authenticated Tutor stream returns a completed real API reply");
  await page.goto(base + "/tutor");
  await page.waitForLoadState("networkidle", { timeout: 30_000 });
  const tutorInput = page.getByPlaceholder("Ask a question, paste code or an equation, or request a Socratic hint...", { exact: true });
  await tutorInput.fill("Explain helium using an equation.");
  const [reply] = await Promise.all([
    page.waitForResponse(res => res.url() === base + "/api/tutor/stream", { timeout: 75_000 }),
    tutorInput.press("Enter"),
  ]);
  assert(reply.ok(), "Tutor stream returned " + reply.status());
  await page.getByText("Synthetic tutor explanation.", { exact: false }).first().waitFor({ timeout: 20_000 });
  await page.locator(".katex").first().waitFor({ timeout: 20_000 });
  complete("mocked Tutor streaming and rendered mathematics through the real application");
}

async function verifyTutorTiming(page) {
  await page.goto(base + "/tutor");
  await page.waitForLoadState("networkidle", { timeout: 30_000 });
  const input = page.getByPlaceholder("Ask a question, paste code or an equation, or request a Socratic hint...", { exact: true });
  for (const phase of ["cold", "warm"]) {
    await input.fill(`Explain helium using an equation (${phase}).`);
    const started = performance.now();
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === base + "/api/tutor/stream", { timeout: 30_000 }),
      input.press("Enter"),
    ]);
    assert(response.ok());
    const headersMs = Math.round(performance.now() - started);
    await page.getByText("Synthetic tutor explanation.", { exact: false }).nth(phase === "cold" ? 0 : 1).waitFor();
    await page.locator(".katex").first().waitFor();
    await page.getByRole("table").filter({ hasText: "Helium" }).first().waitFor();
    await page.locator("pre code").filter({ hasText: "const helium = 2;" }).first().waitFor();
    console.log(`Tutor ${phase} response headers: ${headersMs} ms; rendered: ${Math.round(performance.now() - started)} ms`);
    complete(`${phase} Tutor browser response with rendered mathematics, table and code`);
  }
}

try {
  assert.equal((await pool.query("SELECT current_database() AS db, current_user AS role")).rows[0].db, "unitest_exam_wire");
  const probe = new Pool({ connectionString: runtime.toString(), connectionTimeoutMillis: 4000 });
  try {
    assert.equal((await probe.query("SELECT current_user AS uid, clock_timestamp() AS now")).rows[0].uid, "exam_runtime");
  } finally { await probe.end(); }
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const provider = "http://127.0.0.1:" + server.address().port;
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:VERCEL.*|K_SERVICE|GEMINI_.*|GOOGLE_.*|SMTP_.*|RESEND_.*|DATABASE_URL|PREVIEW_DATABASE_URL|UNITEST_EXAM_WIRE.*|TEST_DATABASE_URL|.*PROXY)$/i.test(key)) delete env[key];
  }
  const built = process.env.UNITEST_EXAM_FIXTURE_START === "1";
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", ...(built ? ["start"] : ["dev", "--turbopack"]), "-H", "127.0.0.1", "-p", "3437"], {
    env: { ...env, NODE_ENV: built ? "production" : "development", NEXT_TELEMETRY_DISABLED: "1", APP_BASE_URL: base,
      UNITEST_EXAM_FIXTURE_BUILD: built ? "1" : undefined,
      DB_PROVIDER: "postgres", AUTH_PROVIDER: "server", DATABASE_URL: runtime.toString(),
      SESSION_SECRET: sessionSeed, UNITEST_LOCAL_EXAM_PUBLICATION: "1",
      UNITEST_LOCAL_EXAM_WORKER_SECRET: worker, UNITEST_BROWSER_PROVIDER: provider,
      UNITEST_LOCAL_EXAM_WORKER_DATABASE_URL: process.env.UNITEST_EXAM_WIRE_WORKER_URL,
      UNITEST_EXAM_BENCH_TRACE: process.env.UNITEST_BROWSER_FOCUS === "performance" ? "1" : undefined,
      GOOGLE_GEMINI_BASE_URL: provider, GEMINI_API_KEY: "synthetic-server-only-fixture-key",
      EMAIL_PROVIDER: "resend", EMAIL_FROM: "fixture@example.test", RESEND_API_KEY: "re_synthetic_fixture",
      NODE_OPTIONS: "--import=" + new URL("fixture-browser-providers.mjs", import.meta.url).href,
    }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  const redact = output => output.toString().replace(/([?&](?:token|code)=)[^\s&]+/gi, "$1[fixture-redacted]");
  app.stdout.on("data", output => process.stdout.write(redact(output)));
  app.stderr.on("data", output => process.stderr.write(redact(output)));
  await poll(async () => (await fetch(base + "/offline.html")).ok, "isolated Next process", 300_000);
  assert.equal((await fetch(base + "/assigned-exams")).status, 200, "The isolated exam gate did not open");
  browser = await chromium.launch({ executablePath: process.env.UNITEST_CHROME_PATH ??
    "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: process.env.UNITEST_BROWSER_HEADED !== "1" });
  async function newContext() {
    const context = await browser.newContext({ timezoneId: "UTC", acceptDownloads: true, serviceWorkers: "allow", viewport: { width: 1440, height: 950 } });
    await context.route(url => url.origin !== base, route => route.abort());
    context.setDefaultTimeout(90_000);
    return context;
  }
  if (["tutor", "tutor-timing", "practice"].includes(process.env.UNITEST_BROWSER_FOCUS)) {
    const student = await newContext();
    const studentPage = await setupAccount(student, "student");
    const localExam = await student.request.get(base + "/assigned-exams");
    assert.equal(localExam.status(), 200);
    assert.match(localExam.headers()["cache-control"], /no-store/);
    if (process.env.UNITEST_BROWSER_FOCUS === "practice") {
      const image = await require("sharp")({ create: { width: 64, height: 48, channels: 3, background: "#ffffff" } }).png().toBuffer();
      await verifyPracticeBrowser({ base, page: studentPage, context: student, complete, image });
    } else {
      await (process.env.UNITEST_BROWSER_FOCUS === "tutor-timing" ? verifyTutorTiming : verifyTutor)(studentPage);
    }
  } else if (process.env.UNITEST_BROWSER_FOCUS === "closure-all") {
    const errors = [];
    const check = async (name, verify) => {
      try { await verify(); }
      catch (error) { errors.push(error); console.error("FAIL " + name + ": " + error.stack); }
    };
    await check("exam closure", () => verifyWorkflows(newContext));
    const practice = await newContext();
    const practicePage = await setupAccount(practice, "student", "practice-closure");
    if (process.env.UNITEST_BROWSER_SKIP_TUTOR !== "1") await check("cold and warmed Tutor", () => verifyTutorTiming(practicePage));
    await check("practice UI", async () => {
      const image = await require("sharp")({ create: { width: 64, height: 48, channels: 3, background: "#ffffff" } }).png().toBuffer();
      await verifyPracticeBrowser({ base, page: practicePage, context: practice, complete, image });
    });
    console.log("Focused browser-to-database scenario groups passed: " + passed);
    assert.equal(errors.length, 0, "Focused browser failures: " + errors.length);
  } else {
    await verifyWorkflows(newContext);
  }
} finally {
  await browser?.close();
  if (app && app.exitCode === null) {
    if (process.platform === "win32") {
      const stop = spawn("taskkill.exe", ["/PID", String(app.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      await new Promise(resolve => { stop.once("exit", resolve); stop.once("error", resolve); });
    } else app.kill();
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await pool.end();
}

async function verifyWorkflows(newContext) {
  const performanceRun = process.env.UNITEST_BROWSER_FOCUS === "performance";
  const closure = physical || performanceRun || ["closure", "closure-all", "closure-retakes", "closure-retake-timing", "closure-privacy", "closure-smoke"].includes(process.env.UNITEST_BROWSER_FOCUS);
  const teacher = await newContext();
  const student = await newContext();
  const guest = await newContext();
  let teacherPage, studentPage, room;
  if (closure) {
    teacherPage = await setupAccount(teacher, "teacher");
    studentPage = await setupAccount(student, "student");
    room = (await api(teacher, "/api/classrooms", { name: "Synthetic Chemistry", subject: "Chemistry" }, 201)).json.classroom;
  } else {
    assert.equal((await api(guest, teach, undefined, 401)).status, 401);
    teacherPage = await onboard(teacher, "teacher", "teacher", async () => {
      await api(teacher, teach, undefined, 403);
    });
    studentPage = await onboard(student, "student");
    complete("separate browser registrations, mocked verification delivery and real sessions");
    await api(student, teach, undefined, 403);
    await api(teacher, studentExams + "/assignments", undefined, 403);
    assert.equal((await fetch(base + exam + "/internal/grade", { method: "POST" })).status, 401);
    complete("guest, wrong-role and worker authentication");

    await teacherPage.goto(base + "/educator/classrooms");
    await teacherPage.locator("form").filter({ hasText: "Classroom / Course Name" }).locator("input").first().fill("Synthetic Chemistry");
    const create = teacherPage.waitForResponse(res => res.url() === base + "/api/classrooms" && res.request().method() === "POST");
    await teacherPage.locator("form").filter({ hasText: "Classroom / Course Name" }).locator('button[type="submit"]').click();
    const created = await create;
    assert(created.ok(), "Classroom creation failed: " + (await created.json()).error);
    room = (await created.json()).classroom;
    complete("teacher creates classroom and persists enrollment code");
  }

  const generation = { mode: "educator", topic: "Noble gases", subject: "Chemistry", academicLevel: "Undergraduate",
    questionCount: 2, questionTypes: ["mcq", "short_answer"], bloomLevels: ["remember"], durationMinutes: 5 };
  const paper = (await api(teacher, "/api/assessments/generate", generation)).json.assessment;
  await teacherPage.goto(base + "/paper-editor");
  if (!closure) {
    const original = paper.questions.find(question => question.type === "mcq");
    await teacherPage.getByTitle("Edit question, marks & rubric").first().click();
    await teacherPage.locator("textarea[rows='4']").fill(["Helium", ...original.options.filter(option => option !== "Helium")].join("\n"));
    await teacherPage.getByText("Answer key · A. Helium", { exact: true }).waitFor();
    await teacherPage.getByRole("button", { name: "Save Changes" }).click();
    await teacherPage.evaluate(() => { window.print = () => {}; });
    await teacherPage.getByRole("button", { name: "Export Answer Key PDF" }).click();
    const printView = teacherPage.locator(".print-only");
    assert.match(await printView.textContent(), /Correct Choice:\s*A\. Helium/);
    assert.equal((await teacherPage.pdf()).subarray(0, 5).toString(), "%PDF-");
    await teacherPage.getByRole("button", { name: "Export Paper PDF" }).click();
    assert.doesNotMatch(await printView.textContent(), /Correct Choice|Expected Answer|Synthetic marking|filled outer shell/);
    assert.equal((await teacherPage.pdf()).subarray(0, 5).toString(), "%PDF-");
    complete("educator option reorder preserves the keyed choice and both print modes generate PDFs");
  }
  await teacherPage.getByRole("button", { name: "Approve Question Paper" }).click();
  await teacherPage.getByRole("button", { name: /Assign to Classroom/ }).click();
  await teacherPage.getByLabel("Synthetic Chemistry").check();
  const local = time => new Date(time).toISOString().slice(0, 16);
  const start = Date.now() - 60_000, closes = Date.now() + (physical ? 24 * 60 : closure ? 60 : 12) * 60_000;
  await teacherPage.getByLabel("Available from").fill(local(start));
  await teacherPage.getByLabel("Closes at").fill(local(closes));
  await teacherPage.getByLabel("Maximum attempts").fill(closure ? "5" : "2");
  await teacherPage.getByRole("checkbox").last().check();
  const publicationRequest = closure ? teacherPage.waitForRequest(req => req.url() === base + exam + "/assignments" && req.method() === "POST") : null;
  const publishing = teacherPage.waitForResponse(res => res.url() === base + exam + "/assignments" && res.request().method() === "POST");
  await teacherPage.getByRole("button", { name: "Publish assignment" }).click();
  const published = await publishing;
  assert(published.ok(), "Publication failed: " + (await published.json()).error);
  const assignment = (await published.json()).assignment;
  const assignmentUrl = teach + "/" + assignment.id;
  if (physical) {
    const second = await newContext();
    await setupAccount(second, "student", "student-alt");
    for (const context of [student, second]) {
      const { json: { enrollment } } = await api(context, "/api/classrooms/join", {
        action: "join", enrollmentCode: room.enrollmentCode, classroomId: room.id, confirmed: true,
      });
      await api(context, "/api/classrooms/consent", {
        classroomId: room.id, enrollmentId: enrollment.id, expectedConsentId: null, granted: true, policyVersion: 1,
      });
    }
    const publication = (await publicationRequest).postDataJSON();
    let retake;
    for (const [title, maxAttempts] of [["Desktop integrity", 5], ["Mobile integrity", 5], ["PWA and recovery", 5], ["Teacher-granted retake", 1]]) {
      const { json } = await api(teacher, exam + "/assignments", { ...publication, title, maxAttempts, publicationKey: randomUUID() }, 201);
      if (maxAttempts === 1) retake = json.assignment;
    }
    const retakePath = studentExams + "/assignments/" + retake.id;
    const { json: { consentId } } = await api(student, retakePath + "/consent", {
      action: "grant", classroomId: room.id, expectedConsentId: null, consentVersion: 1, rulesVersion: 1,
      acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
    });
    const writerKey = randomUUID();
    const { json: { attempt } } = await api(student, retakePath + "/start", { classroomId: room.id, consentId, writerKey,
      startKey: randomUUID(), preflight: { rulesVersion: 1, fullscreenConfirmed: true, visible: true } }, 201);
    await api(student, studentExams + "/attempts/" + attempt.id + "/submit", { writerKey, leaseEpoch: attempt.leaseEpoch });
    const { json: { submissions } } = await api(teacher, teach + "/" + retake.id + "?view=submissions");
    await api(teacher, exam + "/assignments/" + retake.id + "/retakes", { action: "grant", assignmentId: retake.id,
      participationId: submissions[0].id, requestKey: randomUUID(), reason: "Prepared physical device fixture", extraAttempts: 3,
      expiresAt: retake.closesAt });
    const work = action => fetch(base + exam + "/internal/" + action, { method: "POST",
      headers: { authorization: "Bearer " + worker }, signal: AbortSignal.timeout(70_000) });
    assert.equal((await (await work("grade")).json()).outcome, "graded");
    await browser.close();
    browser = undefined;
    const gateway = await serveExamDeviceFixture(base);
    console.log("DEVICE_FIXTURE_READY " + JSON.stringify({ origin: gateway.origin, entry: gateway.origin + gateway.entry,
      password, accounts: ["teacher@example.test", "student@example.test", "student-alt@example.test"], expiresAt: assignment.closesAt }));
    let done = false;
    const stop = () => { done = true; };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      while (!done && Date.now() < closes && !existsSync("node_modules/.cache/unitest-exam-device/stop")) {
        for (const action of ["reconcile", "grade", "project"]) await work(action);
        await delay(10_000);
      }
    } finally { gateway.close(); }
    return;
  }
  if (performanceRun) {
    const image = await require("sharp")({ create: { width: 640, height: 480, channels: 3, background: "#fafafa" } }).png().toBuffer();
    const publication = (await publicationRequest).postDataJSON();
    await teacherPage.close();
    await studentPage.close();
    await benchmarkExamApi({ base, pool, room, assignment, publication,
      sessionSeed, teacher, api, worker, moveClock, providerCalls: () => counts.grading,
      gradingFaults });
    if (process.env.UNITEST_BENCH_BROWSER_SMOKE === "1") {
      await verifyExamClosure({ base, api, pool, poll, complete, moveClock, setupAccount, preflight,
        teacher, student, studentPage: await student.newPage(), guest, room, assignment, assignmentUrl,
        worker, publication, image, smokeOnly: true });
    }
    return;
  }
  if (closure) {
    const publication = (await publicationRequest).postDataJSON();
    const image = await require("sharp")({ create: { width: 64, height: 48, channels: 3, background: "#ffffff" } }).png().toBuffer();
    await verifyExamClosure({ base, api, pool, poll, complete, moveClock, setupAccount, preflight,
      teacher, teacherPage, student, studentPage, guest, room, assignment, assignmentUrl, worker, publication, image });
    return;
  }
  const outsider = await newContext();
  const outsiderPage = await onboard(outsider, "teacher", "other-teacher");
  await outsiderPage.close();
  await api(outsider, assignmentUrl, undefined, 404);
  complete("mocked paper generation, real approval, immutable publication and refresh");
  const snapshot = await pool.query("SELECT id, source_revision, content FROM exam_paper_snapshots");
  assert.equal(snapshot.rows.length, 1);

  await studentPage.goto(base + "/classrooms");
  await studentPage.locator('input').filter({ visible: true }).first().fill(room.enrollmentCode);
  await studentPage.getByRole("button", { name: "Review classroom" }).click();
  await studentPage.getByRole("button", { name: "Confirm and join" }).click();
  await studentPage.getByText("Assessment sharing off").waitFor();
  assert.equal((await api(teacher, assignmentUrl + "?view=submissions")).json.submissions.length, 0);
  await studentPage.getByRole("button", { name: "Allow sharing" }).click();
  await studentPage.getByText("Assessment sharing on").waitFor();
  await studentPage.goto(base + "/assigned-exams?assignment=" + assignment.id);
  await studentPage.getByLabel(/I consent to participate/).check();
  await studentPage.getByLabel(/I acknowledge the examination rules, mandatory/).check();
  await studentPage.getByRole("button", { name: "Grant exam consent" }).click();
  // Compile the dev routes before the timed exam starts. Guest requests cannot change data.
  const warmAttempt = "00000000-0000-4000-8000-000000000001";
  await api(guest, studentExams + "/attempts/" + warmAttempt, {}, 401, "PATCH");
  await api(guest, studentExams + "/attempts/" + warmAttempt + "/heartbeat", {}, 401);
  const attempt = await preflight(studentPage);
  complete("enrollment sharing opt-in, exam consent, fullscreen and server deadline");

  await studentPage.getByRole("radio", { name: "Helium", exact: true }).check();
  await poll(async () => (await pool.query("SELECT count(*)::int AS n FROM exam_answers WHERE attempt_id=$1", [attempt.id])).rows[0].n, "autosaved MCQ");
  const questionNav = studentPage.getByRole("button", { name: "2", exact: true });
  await questionNav.click();
  await studentPage.locator("textarea").fill("Helium has a filled outer shell.");
  await poll(async () => (await pool.query("SELECT count(*)::int AS n FROM exam_answers WHERE attempt_id=$1", [attempt.id])).rows[0].n === 2, "autosaved written answer");
  const attachment = studentPage.locator('input[type="file"]');
  const hasAttachment = await attachment.count() > 0;
  if (hasAttachment) {
    const sharp = require("sharp");
    const image = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#ffffff" } }).png().toBuffer();
    await attachment.setInputFiles({ name: "synthetic-answer.png", mimeType: "image/png", buffer: image });
    await poll(async () => (await pool.query("SELECT mime_type FROM exam_answer_attachments WHERE attempt_id=$1", [attempt.id])).rows[0]?.mime_type === "image/webp", "canonical attachment");
    const upload = await pool.query("SELECT mime_type FROM exam_answer_attachments WHERE attempt_id=$1", [attempt.id]);
    assert.equal(upload.rows.length, 1);
    complete("desktop attachment persisted as a canonical image");
  }
  await studentPage.getByRole("button", { name: "Review & Submit" }).click();
  await studentPage.getByRole("button", { name: "Confirm & Submit" }).click();
  await studentPage.getByText("Assessment Submitted Successfully").waitFor();
  const resultUrl = studentExams + "/attempts/" + attempt.id + "/result";
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM exam_grading_jobs WHERE attempt_id=$1", [attempt.id])).rows[0].n, 1);
  await api(student, resultUrl + "/export", undefined, 409);
  complete("MCQ and written autosave, normal submission, receipt, job and embargo");

  const work = async () => {
    const res = await fetch(base + exam + "/internal/grade", { method: "POST", headers: { authorization: "Bearer " + worker } });
    assert(res.ok, "Synthetic worker failed");
    return res.json();
  };
  failGrading = true;
  assert.equal((await work()).outcome, "retry");
  await moveClock(65);
  assert.equal((await work()).outcome, "retry");
  await moveClock(190);
  assert.equal((await work()).outcome, "needs_review");
  await teacherPage.goto(base + "/educator/classrooms");
  await teacherPage.getByRole("button", { name: "View assignment" }).click();
  await teacherPage.getByRole("button", { name: "View attempt" }).click();
  await teacherPage.getByRole("button", { name: "Retry Evaluation" }).click();
  await teacherPage.getByLabel("Retry reason").fill("Synthetic grading retry.");
  await teacherPage.getByRole("button", { name: "Confirm Retry" }).click();
  await teacherPage.getByText("Evaluation queued for retry", { exact: true }).waitFor();
  failGrading = false;
  assert.equal((await work()).outcome, "graded");
  await teacherPage.getByRole("button", { name: "Refresh evaluation status" }).click();
  await teacherPage.getByText("Evaluation complete").waitFor();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM exam_grading_recoveries")).rows[0].n, 1);
  complete("real Needs Review UI, confirmed audited retry and mocked subjective grading");

  const sub = (await api(teacher, assignmentUrl + "?view=submissions")).json.submissions[0];
  const attemptUrl = assignmentUrl + "/attempts/" + attempt.id;
  await api(outsider, attemptUrl, undefined, 404);
  await api(outsider, assignmentUrl + "?view=scores", undefined, 404);
  const exportBefore = await api(teacher, assignmentUrl + "?view=scores");
  assert(exportBefore.headers["cache-control"].includes("no-store"));
  assert.match(exportBefore.json, /Synthetic student/);
  if (hasAttachment) {
    const download = await api(teacher, attemptUrl + "?attachment=" + encodeURIComponent(attempt.questions[1].id));
    assert.match(download.headers["content-type"], /^image\/webp/);
    assert.match(download.headers["cache-control"], /no-store/);
  }
  await api(student, attemptUrl + "?attachment=" + encodeURIComponent(attempt.questions[1].id), undefined, 403);
  await api(student, assignmentUrl + "?view=scores", undefined, 403);
  await api(student, attemptUrl + "/retry-grading", { requestKey: randomUUID(), reason: "Fixture" }, 403);
  await api(teacher, assignmentUrl, {}, 403, "POST", null);
  await api(teacher, assignmentUrl, {}, 403, "POST", "https://example.test");
  assert(sub.id);
  await api(student, resultUrl + "/details", undefined, 409);

  const retakeRoute = exam + "/assignments/" + assignment.id + "/retakes";
  const grantInput = { action: "grant", assignmentId: assignment.id, participationId: sub.id,
    requestKey: randomUUID(), reason: "Synthetic retake", extraAttempts: 1 };
  const revoked = (await api(teacher, retakeRoute, grantInput)).json.grant;
  await api(teacher, retakeRoute, { action: "revoke", assignmentId: assignment.id, grantId: revoked.id });
  const usable = (await api(teacher, retakeRoute, { ...grantInput, requestKey: randomUUID() })).json.grant;
  await studentPage.goto(base + "/assigned-exams?assignment=" + assignment.id);
  const retake = await preflight(studentPage, "Retake");
  assert.notEqual(retake.id, attempt.id);
  assert.equal((await pool.query("SELECT attempt_number FROM exam_attempts WHERE id=$1", [retake.id])).rows[0].attempt_number, 2);
  assert.equal((await pool.query("SELECT remaining_attempts FROM exam_retake_grants WHERE id=$1", [usable.id])).rows[0].remaining_attempts, 0);
  await api(student, resultUrl + "/details", undefined, 409);

  const observation = Promise.withResolvers();
  const incidentTimeout = setTimeout(() => observation.reject(new Error("Browser did not deliver the fullscreen exit incident")), 90_000);
  const incidentPath = base + studentExams + "/attempts/" + retake.id + "/incidents";
  await studentPage.route(incidentPath, async route => {
    try {
      const payload = route.request().postDataJSON();
      const result = await route.fetch();
      assert(result.ok(), "Incident did not commit");
      observation.resolve({ payload, receipt: (await result.json()).receipt });
      await route.abort("failed");
    } catch (error) {
      observation.reject(error);
      await route.abort("failed").catch(() => {});
    }
  }, { times: 1 });
  await studentPage.evaluate(() => document.exitFullscreen());
  const observed = await observation.promise.finally(() => clearTimeout(incidentTimeout));
  await studentPage.getByText("Examination Auto-Submitted").waitFor();
  const duplicate = (await api(student, studentExams + "/attempts/" + retake.id + "/incidents", observed.payload)).json.receipt;
  assert.deepEqual(duplicate, observed.receipt);
  const retakeReview = (await api(teacher, assignmentUrl + "/attempts/" + retake.id)).json;
  assert.equal(retakeReview.incidents[0].event, "fullscreen_exit");
  await api(teacher, assignmentUrl + "/attempts/" + retake.id, { requestKey: randomUUID(),
    incidentId: retakeReview.incidents[0].id, outcome: "accidental", remarks: "Synthetic review." });
  assert.equal((await api(teacher, assignmentUrl + "/attempts/" + retake.id)).json.reviews.length, 1);
  assert.equal((await work()).outcome, "graded");
  complete("retake grant and revoke, atomic consumption, native fullscreen exit, lost incident response, duplicate receipt and review");
  const receipt = (await api(student, resultUrl + "/status")).json.status.receipt;
  const submitted = Date.parse(receipt.submittedAt);
  await moveClock(Math.max(1, Math.floor((submitted + 870_000 - Date.now()) / 1000)));
  await api(student, resultUrl + "/details", undefined, 409);
  await moveClock(Math.ceil((Math.max(submitted + 900_000, Date.parse(assignment.closesAt)) + 5_000 - Date.now()) / 1000));
  const released = (await api(student, resultUrl + "/details")).json.result;
  assert.equal(released.receipt.attemptId, attempt.id);
  assert.match(JSON.stringify(released), /Synthetic feedback/);
  assert.match((await api(student, resultUrl + "/export")).json, /Helium/);
  complete("same-origin enforcement, confidential export, and authoritative delayed release");

  await studentPage.goto(base + "/assigned-exams?receipt=" + attempt.id);
  await studentPage.getByRole("heading", { name: "Examination Result" }).waitFor();
  const choice = released.questions.find(question => question.options.length > 0);
  const correctLabel = String.fromCharCode(65 + choice.options.indexOf("Helium")) + ". Helium";
  await studentPage.getByText(correctLabel, { exact: true }).first().waitFor();
  await studentPage.getByRole("heading", { name: "Revision recommendations" }).waitFor();
  await studentPage.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["light", "dark"]) {
    await studentPage.evaluate(value => localStorage.setItem("unitest_theme_v2", value), theme);
    await studentPage.reload();
    await studentPage.getByRole("heading", { name: "Examination Result" }).waitFor();
    assert(await studentPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await studentPage.setViewportSize({ width: 1440, height: 950 });
  complete("released MCQ letters, revision recommendations, refresh and mobile viewport in both themes");

  const consent = (await pool.query("SELECT consent_id FROM exam_attempts WHERE id=$1", [attempt.id])).rows[0].consent_id;
  await api(student, studentExams + "/assignments/" + assignment.id + "/consent", {
    action: "withdraw", expectedConsentId: consent, classroomId: room.id,
  });
  assert.equal((await api(teacher, assignmentUrl + "?view=submissions")).json.submissions.length, 0);
  await api(teacher, attemptUrl, undefined, 404);
  await api(teacher, attemptUrl + "?attachment=" + encodeURIComponent(attempt.questions[1].id), undefined, 404);
  assert.doesNotMatch((await api(teacher, assignmentUrl + "?view=scores")).json, /Synthetic student/);
  assert.equal((await api(student, resultUrl + "/details")).json.result.receipt.attemptId, attempt.id);

  const practice = (await api(student, "/api/assessments/generate", {
    ...generation, mode: "student", questionTypes: ["mcq"], topic: "Private noble gases practice",
  })).json.assessment;
  assert(practice.questions.every(question => !question.correctAnswer));
  const evaluation = (await api(student, "/api/assessments/evaluate", {
    assessmentId: practice.id, sealedGradingVault: practice.sealedGradingVault, durationTakenSeconds: 12,
    answers: practice.questions.map(question => ({ questionId: question.id, responseText: "Helium" })),
  })).json.result;
  assert(evaluation?.revisionPlan?.length);
  const shared = (await api(teacher, "/api/classrooms/" + room.id)).json;
  assert.equal(shared.summary.totalSharedCompletions, 0);
  complete("ordinary private practice receives immediate grading and stays out of classroom analytics");

  const materialPage = await student.newPage();
  await materialPage.setContent("<main><h1>Noble gases</h1><p>Helium has a filled outer shell.</p></main>");
  const pdf = await materialPage.pdf();
  await materialPage.close();
  const png = await require("sharp")({ create: { width: 40, height: 20, channels: 3, background: "#ffffff" } }).png().toBuffer();
  for (const [name, mime, bytes] of [["source.pdf", "application/pdf", pdf], ["source.png", "image/png", png]]) {
    const generated = await api(student, "/api/assessments/generate", {
      ...generation, mode: "student", topic: undefined, questionTypes: ["mcq"],
      uploadedFile: { fileName: name, mimeType: mime, base64Data: bytes.toString("base64") },
    });
    assert.equal(generated.json.assessment.questions.length, 2);
  }
  complete("PDF and image practice sources through the real authenticated application");
  try {
    await verifyTutor(studentPage);
  } catch (error) {
    failures.push("Tutor streaming and mathematics");
    console.error("FAIL Tutor streaming and mathematics: " + error.message);
  }
  await studentPage.goto(base + "/settings");
  await studentPage.getByText(/Published examination snapshots, submissions, grades/).waitFor();
  await studentPage.getByRole("button", { name: /Clear Workspace Data/ }).click();
  await studentPage.locator("#confirm-clear-input").fill("CLEAR");
  await studentPage.getByRole("button", { name: "Confirm Clear Data" }).click();
  await studentPage.getByText("Workspace data cleared").waitFor();
  assert.equal((await api(student, resultUrl + "/details")).json.result.receipt.attemptId, attempt.id);
  complete("consent withdrawal blocks teacher access and workspace clearing preserves exam evidence");

  await api(teacher, assignmentUrl, { action: "close", requestKey: randomUUID(), confirmed: true });
  await api(teacher, assignmentUrl, { action: "archive", requestKey: randomUUID(), confirmed: true });
  assert.equal((await api(teacher, assignmentUrl)).json.assignment.state, "archived");
  assert.deepEqual((await pool.query("SELECT id, source_revision, content FROM exam_paper_snapshots")).rows, snapshot.rows);
  complete("authorized close and archive preserve the examination snapshot and result");

  const previousCookies = await student.cookies();
  const forgot = await student.newPage();
  await forgot.goto(base + "/forgot-password");
  await forgot.locator("#reset-email").fill("student@example.test");
  await forgot.locator('button[type="submit"]').click();
  const reset = await poll(async () => email.get("student@example.test")?.match(/http:\/\/127\.0\.0\.1:3437\/reset-password[^\s<>]+/)?.[0],
    "mocked password reset email");
  await forgot.goto(reset);
  const updated = "SyntheticNewPassword19!";
  await forgot.locator("#reset-new-pw").fill(updated);
  await forgot.locator("#reset-confirm-pw").fill(updated);
  await forgot.locator('button[type="submit"]').click();
  await forgot.waitForURL("**/login");
  const stale = await newContext();
  await stale.addCookies(previousCookies);
  await api(stale, studentExams + "/receipts", undefined, 401);
  await forgot.locator("#login-email").fill("student@example.test");
  await forgot.locator("#login-password").fill(updated);
  await forgot.locator('button[type="submit"]').click();
  await poll(async () => (await api(student, "/api/auth/me")).json?.user?.emailVerified, "new authenticated session");
  await api(student, resultUrl + "/details");
  await api(student, "/api/auth/logout", {});
  await api(student, studentExams + "/receipts", undefined, 401);
  complete("mocked password reset, prior-session revocation, sign-in persistence and logout");
  assert(counts.email >= 2 && counts.generate >= 1 && counts.grading >= 4);
  console.log("Browser-to-database scenario groups passed: " + passed);
  assert.equal(failures.length, 0, "Browser scenario failures: " + failures.join(", "));
}
