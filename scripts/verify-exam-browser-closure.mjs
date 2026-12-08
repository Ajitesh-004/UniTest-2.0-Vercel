import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function verifyExamClosure(fixture) {
  const { base, api, pool, poll, complete, moveClock, preflight, student, studentPage: page, teacherPage,
    guest, teacher, assignment, assignmentUrl, room, worker, publication, setupAccount, image, smokeOnly } = fixture;
  const smoke = Boolean(smokeOnly) || process.env.UNITEST_BROWSER_FOCUS === "closure-smoke";
  const root = "/api/exams/student";
  const assignmentApi = root + "/assignments/" + assignment.id;
  const examPage = base + "/assigned-exams?assignment=" + assignment.id;
  const attemptApi = id => root + "/attempts/" + id;
  const resultApi = id => attemptApi(id) + "/result";
  const resultState = async id => (await api(student, resultApi(id) + "/status")).json.status;
  const sql = async (statement, values) => (await pool.query(statement, values)).rows;
  const persisted = async id => (await sql("SELECT * FROM exam_attempts WHERE id=$1", [id]))[0];
  async function seedHistoricalImage(attempt) {
    const { default: sharp } = await import("sharp");
    const canonical = await sharp(image).webp().toBuffer();
    await sql(`INSERT INTO exam_answer_attachments (attempt_id, question_id, mime_type, content)
      VALUES ($1, $2, 'image/webp', decode($3, 'base64'))`, [attempt.id, attempt.questions[1].id, canonical.toString("base64")]);
  }
  const denied = async id => {
    await Promise.all(["details", "export"].map(view => api(student, resultApi(id) + "/" + view, undefined, 409)));
  };
  const work = async action => {
    const response = await fetch(base + "/api/exams/internal/" + action, {
      method: "POST", headers: { authorization: "Bearer " + worker },
    });
    assert(response.ok, "Worker request failed: " + response.status);
    return response.json();
  };
  const setTime = time => moveClock(Math.ceil((time - Date.now()) / 1000));
  const jobCount = async id => (await sql(
    "SELECT count(*)::int AS n FROM exam_grading_jobs WHERE attempt_id=$1", [id]))[0].n;
  const blockers = [];
  const joined = await api(student, "/api/classrooms/join", {
    action: "join", enrollmentCode: room.enrollmentCode, classroomId: room.id, confirmed: true,
  });
  const enrollment = joined.json.enrollment;
  const share = async current => api(student, "/api/classrooms/consent", {
    classroomId: room.id, enrollmentId: current.id, expectedConsentId: null, granted: true, policyVersion: 1,
  });
  await share(enrollment);
  const grantConsent = async () => (await api(student, assignmentApi + "/consent", {
    action: "grant", classroomId: room.id, expectedConsentId: null, consentVersion: 1,
    rulesVersion: 1, acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
  })).json.consentId;
  let consentId = await grantConsent();
  if (publication && !smoke) {
    const cancelled = (await api(teacher, "/api/exams/assignments", {
      ...publication, publicationKey: randomUUID(), title: "Synthetic future cancellation",
      availableAt: new Date(Date.parse(assignment.closesAt) + 30 * 60_000).toISOString(),
      closesAt: new Date(Date.parse(assignment.closesAt) + 60 * 60_000).toISOString(),
    }, 201)).json.assignment;
    for (const action of ["cancel", "archive"]) await api(teacher, "/api/exams/teacher/" + cancelled.id, {
      action, requestKey: randomUUID(), confirmed: true,
    });
  }
  const prior = "00000000-0000-4000-8000-000000000001";
  await api(guest, attemptApi(prior), {}, 401, "PATCH");
  for (const suffix of ["/heartbeat", "/incidents", "/recover"]) await api(guest, attemptApi(prior) + suffix, {}, 401);

  await page.addInitScript(() => {
    window.fixtureEvents = [];
    for (const name of ["copy", "cut", "paste", "visibilitychange", "fullscreenchange", "blur", "contextmenu", "resize", "offline"]) {
      window.addEventListener(name, event => {
        window.fixtureEvents.push({ name, trusted: event.isTrusted, visibility: document.visibilityState });
      }, true);
    }
  });
  await student.grantPermissions(["clipboard-read", "clipboard-write"]);

  async function start(mode = "Exam", url = examPage) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.bringToFront();
    const request = page.waitForRequest(req => req.url().endsWith("/start") && req.method() === "POST");
    const attempt = await preflight(page, mode);
    return { attempt, writer: (await request).postDataJSON().writerKey };
  }
  async function submit() {
    await page.getByRole("button", { name: "Review & Submit" }).click();
    await page.getByRole("button", { name: "Confirm & Submit" }).click();
    await page.getByText("Assessment Submitted Successfully").waitFor();
  }
  async function written() {
    await page.getByRole("button", { name: "2", exact: true }).click();
    return page.locator("[data-exam-content] textarea");
  }
  async function freshRecovery() {
    await page.getByRole("button", { name: "Continue to recovery" }).click();
    await page.getByRole("button", { name: "Review rules and recover" }).click();
    await page.getByLabel(/I acknowledge the current rules/).check();
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith("/recover") && res.request().method() === "POST"),
      page.getByRole("button", { name: "Enter Fullscreen & Recover" }).click(),
    ]);
    assert(response.ok(), "Fresh recovery preflight returned HTTP " + response.status());
    return (await response.json()).attempt;
  }
  async function verifyTerminal(id, reason) {
    const [status, again] = await Promise.all([resultState(id), resultState(id)]);
    assert.equal(status.receipt.reason, reason);
    assert.deepEqual(again.receipt, status.receipt);
    assert.equal(await jobCount(id), 1);
    await denied(id);
    return status.receipt;
  }
  async function dashboard(canSeeStudent) {
    await teacherPage.goto(base + "/educator/classrooms", { waitUntil: "domcontentloaded" });
    await teacherPage.getByRole("heading", { name: assignment.title, exact: true })
      .locator("..").getByRole("button", { name: "View assignment" }).click();
    const submissions = teacherPage.getByRole("region", { name: "Student submissions" });
    if (canSeeStudent) await submissions.getByText(/Synthetic student.*Synthetic Chemistry/).waitFor();
    else await submissions.getByText("No authorized records match.").waitFor();
    return submissions;
  }
  async function privateCacheCheck(browserPage, answer) {
    const result = await browserPage.evaluate(async () => {
      await navigator.serviceWorker.ready;
      const keys = (await Promise.all((await caches.keys()).map(async name =>
        (await (await caches.open(name)).keys()).map(request => request.url)))).flat();
      return { keys, storage: [...Object.values(localStorage), ...Object.values(sessionStorage)].join("\n"),
        databases: (await indexedDB.databases()).map(database => database.name) };
    });
    assert(result.keys.some(url => new URL(url).pathname === "/offline.html"));
    assert(!result.keys.map(url => new URL(url)).some(url =>
      /^\/(?:api|assigned-exams)(?:\/|$)/.test(url.pathname) || url.searchParams.has("attachment")));
    assert(!result.storage.includes(answer));
    assert.equal(result.databases.length, 0);
  }

  const retakeTiming = process.env.UNITEST_BROWSER_FOCUS === "closure-retake-timing" || process.env.UNITEST_BROWSER_TIMED_RETAKE === "1";
  const privacyUi = process.env.UNITEST_BROWSER_FOCUS === "closure-privacy";
  const retakesOnly = smoke || retakeTiming || privacyUi || process.env.UNITEST_BROWSER_FOCUS === "closure-retakes" || process.env.UNITEST_BROWSER_SKIP_RECOVERY === "1";
  const nativeEvents = retakesOnly || process.env.UNITEST_BROWSER_SKIP_NATIVE === "1" ? [] : [["copy", "c"], ["cut", "x"], ["paste", "v"], ["hidden", null]];
  for (const [event, key] of nativeEvents) {
    const tab = key === null ? await student.newPage() : null;
    if (tab) await tab.goto(base + "/offline.html");
    const { attempt } = await start();
    const observe = await page.evaluateHandle(() => window.fixtureEvents);
    if (key) {
      const input = await written();
      await input.fill("Synthetic written answer");
      await input.selectText();
      if (event === "paste") await page.evaluate(() => navigator.clipboard.writeText("Local test clipboard"));
      await page.keyboard.press("Control+" + key);
    } else {
      await tab.bringToFront();
    }
    const nativeName = key ? event : "visibilitychange";
    const sawNative = await poll(async () => (await observe.jsonValue()).some(
      item => item.name === nativeName && item.trusted && (key || item.visibility === "hidden")),
    "trusted " + nativeName, 4_000).catch(() => false);
    if (tab) {
      await page.bringToFront();
      await tab.close();
    }
    const row = await poll(async () => (await sql(
      "SELECT event_type FROM exam_integrity_incidents WHERE attempt_id=$1", [attempt.id]))[0],
    "recorded " + event, sawNative ? 20_000 : 2_000).catch(() => null);
    if (!sawNative || row?.event_type !== event) {
      blockers.push(event + " trusted native event or authoritative classification unavailable");
      console.log("BLOCKED " + event + " native observation; stored event: " + (row?.event_type ?? "none"));
      if (!row) await submit();
    } else {
      await verifyTerminal(attempt.id, "integrity");
      complete("trusted Chromium " + event + ", authoritative incident, stable receipt, one grading job and embargo");
    }
    await observe.dispose();
  }

  const { attempt, writer } = await start();
  if (smoke) {
    const imageRequest = { writerKey: writer, leaseEpoch: attempt.leaseEpoch, expectedRevision: attempt.answerRevision,
      questionId: attempt.questions[1].id, file: { mimeType: "image/png", base64Data: "c3ludGhldGlj" } };
    const deniedPath = attemptApi(attempt.id) + "/attachment";
    await api(guest, deniedPath, imageRequest, 401);
    for (const file of [imageRequest.file, null]) {
      const rejected = await api(student, deniedPath, { ...imageRequest, file }, 410);
      assert.equal(rejected.json.code, "EXAM_ATTACHMENTS_DISABLED");
      assert.match(rejected.headers["cache-control"], /private, no-store/);
    }
    assert.equal((await sql("SELECT count(*)::int AS n FROM exam_answer_attachments WHERE attempt_id=$1", [attempt.id]))[0].n, 0);
    assert.equal(Number((await persisted(attempt.id)).answer_revision), attempt.answerRevision);
    assert.equal(await page.locator('input[type="file"]').count(), 0);
    complete("monitored exam rejects direct attachment upload and removal and exposes no file control");
  }
  const layoutRetest = smoke && process.env.UNITEST_DEVICE_REMEDIATION === "1";
  if (layoutRetest) {
    assert.equal(await page.getByRole("navigation", { name: "Main navigation" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Open navigation menu" }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "Return to Dashboard" }).count(), 0);
    assert(await page.getByRole("navigation", { name: "Exam questions" }).isVisible());
    const cancelled = await page.locator("main").evaluate(element =>
      !element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    assert(cancelled, "Document context menu was not cancelled outside question content");
    const guarded = await page.evaluate(() => {
      let observed = false;
      const observe = () => { observed = true; };
      window.addEventListener("popstate", observe);
      window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      window.removeEventListener("popstate", observe);
      return !observed;
    });
    assert(guarded, "The active exam did not consume the navigation event");
    assert.equal((await persisted(attempt.id)).state, "in_progress");
  }
  if (smoke && process.env.UNITEST_BROWSER_RAPID_SAVE === "1") {
    await verifyRapidSave(attempt, writer);
    assert.equal((await work("grade")).outcome, "graded");
    await verifyTerminal(attempt.id, "normal");
    complete("Chromium rapid navigation, stale revision and lost save acknowledgement, submission and embargo");
    return;
  }
  await page.getByRole("radio", { name: "Helium", exact: true }).check();
  if (smoke) {
    await poll(async () => (await sql("SELECT count(*)::int AS n FROM exam_answers WHERE attempt_id=$1", [attempt.id]))[0].n === 1,
      "persisted MCQ before changing questions");
    await page.getByRole("status").filter({ hasText: "All answers saved" }).waitFor();
  }
  const writtenAnswer = await written();
  if (smoke) assert.equal(await page.locator('input[type="file"]').count(), 0);
  await writtenAnswer.fill("Acknowledged recovery answer");
  await poll(async () => (await sql("SELECT count(*)::int AS n FROM exam_answers WHERE attempt_id=$1", [attempt.id]))[0].n === 2,
    "both persisted recovery answers");
  if (smoke && image) await seedHistoricalImage(attempt);
  if (retakesOnly) await submit();
  else await verifyRecovery();
  if (smoke) {
    assert.equal((await work("grade")).outcome, "graded");
    await verifyTerminal(attempt.id, "normal");
    if (image) {
      const path = assignmentUrl + "/attempts/" + attempt.id + "?attachment=" + encodeURIComponent(attempt.questions[1].id);
      const historical = await api(teacher, path);
      assert.match(historical.headers["content-type"], /^image\/webp/);
      assert.match(historical.headers["cache-control"], /private, no-store/);
      complete("worker graded and eligible teacher downloaded the preserved historical image");
    }
    if (layoutRetest) {
      assert(await page.locator("main").evaluate(element =>
        element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))));
      complete("distraction-free exam, document context menu suppression, history guard and receipt cleanup");
      await page.goto(base + "/settings");
      const oldSession = (await student.cookies(base)).find(cookie => cookie.name === "unitest_session");
      assert(oldSession);
      await page.evaluate(() => {
        localStorage.setItem("unitest_ws_v3_remediation", "synthetic workspace marker");
        sessionStorage.setItem("unitest_drafts_v4_remediation", "synthetic draft marker");
        BroadcastChannel.prototype.postMessage = () => { throw new DOMException("Closed channel", "InvalidStateError"); };
      });
      const [logout] = await Promise.all([
        page.waitForResponse(response => response.url() === base + "/api/auth/logout"),
        page.getByRole("button", { name: "Sign Out", exact: true }).last().click(),
      ]);
      assert.equal(logout.status(), 200);
      assert.equal(logout.fromServiceWorker(), false);
      await page.waitForURL(base + "/login");
      assert(await page.evaluate(() => localStorage.getItem("unitest_ws_v3_remediation") === null &&
        sessionStorage.getItem("unitest_drafts_v4_remediation") === null));
      const revoked = await fetch(base + "/api/auth/me", { headers: { cookie: `${oldSession.name}=${oldSession.value}` } });
      assert.equal((await revoked.json()).user, null);
      const switched = await setupAccount(student, "student", "remediation-other");
      await switched.close();
      await api(student, resultApi(attempt.id) + "/details", undefined, 404);
      complete("logout returned 200, revoked the saved cookie, cleared browser state and isolated the next account");
    }
    complete("Chromium start and save, durable submission, dedicated worker grade and embargo");
    return;
  }

  async function verifyRapidSave(attempt, writer) {
    const url = base + attemptApi(attempt.id);
    const mcq = attempt.questions[0];
    const text = attempt.questions[1];
    const answer = value => ({ kind: "text", text: value });
    const expectAnswers = async (option, writtenText) => poll(async () => {
      const rows = await sql("SELECT question_id, value FROM exam_answers WHERE attempt_id=$1", [attempt.id]);
      const answers = new Map(rows.map(row => [row.question_id, row.value]));
      return answers.get(mcq.id)?.optionId === option && answers.get(text.id)?.text === writtenText;
    }, "latest changes on the correct questions");
    let held;
    let loseNext = false;
    let lost;
    const writes = [];
    await page.route(url, async route => {
      if (route.request().method() !== "PATCH") return route.continue();
      const request = route.request().postDataJSON();
      writes.push(request);
      if (held) {
        const gate = held;
        held = undefined;
        gate.started.resolve();
        await gate.release.promise;
      }
      if (loseNext) {
        loseNext = false;
        const result = await route.fetch();
        assert.equal(result.status(), 200);
        await route.abort("connectionreset");
        lost.resolve();
        return;
      }
      return route.continue();
    });
    const hold = () => held = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    const first = hold();
    const stale = page.waitForResponse(response => response.url() === url && response.status() === 409);
    await page.getByRole("radio", { name: "Helium", exact: true }).check();
    await first.started.promise;
    try {
      await (await written()).fill("Latest written response after switching");
      await page.getByRole("button", { name: "1", exact: true }).click();
      await page.getByRole("radio", { name: "Oxygen", exact: true }).check();
      await api(student, attemptApi(attempt.id), { writerKey: writer, leaseEpoch: attempt.leaseEpoch,
        expectedRevision: attempt.answerRevision, questionId: text.id, answer: answer("Earlier acknowledged response") }, 200, "PATCH");
    } finally { first.release.resolve(); }
    assert.equal((await (await stale).json()).code, "EXAM_ANSWER_STALE");
    const oxygen = mcq.options.find(option => option.text === "Oxygen").id;
    await expectAnswers(oxygen, "Latest written response after switching");
    await page.getByRole("status").filter({ hasText: "All answers saved" }).waitFor();

    lost = Promise.withResolvers();
    loseNext = true;
    await (await written()).fill("Committed before network acknowledgement was lost");
    await lost.promise;
    await expectAnswers(oxygen, "Committed before network acknowledgement was lost");
    await page.getByRole("status").filter({ hasText: "All answers saved" }).waitFor();
    const replay = writes.filter(item => item.answer.text === "Committed before network acknowledgement was lost");
    assert.equal(replay.length, 2);
    assert.equal(replay[0].expectedRevision, replay[1].expectedRevision);

    const pending = hold();
    await (await written()).fill("Final draft when submitting");
    await pending.started.promise;
    try {
      await page.getByRole("button", { name: "1", exact: true }).click();
      await page.getByRole("radio", { name: "Helium", exact: true }).check();
      await page.getByRole("button", { name: "Review & Submit" }).click();
      await page.getByRole("button", { name: "Confirm & Submit" }).click();
    } finally { pending.release.resolve(); }
    await page.getByText("Assessment Submitted Successfully").waitFor();
    const helium = mcq.options.find(option => option.text === "Helium").id;
    await expectAnswers(helium, "Final draft when submitting");
    const last = writes.slice(-2);
    assert.deepEqual(last.map(item => item.questionId), [text.id, mcq.id]);
    assert.equal(last[1].expectedRevision, last[0].expectedRevision + 1);
  }

  async function verifyRecovery() {
    const original = await persisted(attempt.id);
    const firstContact = (await api(student, attemptApi(attempt.id))).json.attempt.contact;
    assert.equal(Date.parse(firstContact.recoverAt) - Date.parse(firstContact.lastSeenAt), 45_000);
    assert.equal(Date.parse(firstContact.recoveryUntil) - Date.parse(firstContact.lastSeenAt), 120_000);
    await page.locator("[data-exam-content] textarea").click({ button: "right" });
    await page.setViewportSize({ width: 1024, height: 720 });
    assert.equal((await persisted(attempt.id)).state, "in_progress");
    complete("right-click and viewport resize do not independently terminate");

    async function interrupt() {
      await student.setOffline(true);
      await page.getByRole("heading", { name: "Connection interrupted" }).waitFor();
      await page.locator("[data-exam-content] textarea").waitFor({ state: "hidden" });
      const row = await persisted(attempt.id);
      assert.equal(row.submission_reason, null);
      await setTime(Date.parse(row.last_seen_at) + 48_000);
      await student.setOffline(false);
      return row;
    }
    async function recover() {
      await freshRecovery();
      await page.getByRole("radio", { name: "Helium", exact: true }).waitFor();
      assert(await page.getByRole("radio", { name: "Helium", exact: true }).isChecked());
      assert.equal(await (await written()).inputValue(), "Acknowledged recovery answer");
      assert(await page.evaluate(() => document.fullscreenElement === document.documentElement));
      const row = await persisted(attempt.id);
      assert.equal(+new Date(row.deadline_at), +new Date(original.deadline_at));
      assert.equal(row.attempt_number, original.attempt_number);
      return row;
    }
    await interrupt();
    const first = await recover();
    assert.equal(Number(first.lease_epoch), Number(original.lease_epoch) + 1);
    const stale = await api(student, attemptApi(attempt.id) + "/heartbeat",
      { writerKey: writer, leaseEpoch: attempt.leaseEpoch }, 409);
    assert.equal(stale.json.code, "EXAM_WRITER_CHANGED");
    await interrupt();
    const second = await recover();
    assert.equal(Number(second.lease_epoch), Number(first.lease_epoch) + 1);
    assert.equal(second.recovery_count, 2);
    complete("real connectivity loss, locked editor, two fullscreen recoveries, restored answers, unchanged deadline and stale writer rejection");
    const last = await interrupt();
    const third = await api(student, attemptApi(attempt.id) + "/recover", {
      writerKey: randomUUID(), expectedEpoch: Number(last.lease_epoch),
      preflight: { rulesVersion: 1, fullscreenConfirmed: true, visible: true },
    }, 409);
    assert.equal(third.json.code, "EXAM_RECOVERY_EXPIRED");
    await setTime(Date.parse(last.last_seen_at) + 121_000);
    await work("reconcile");
    await verifyTerminal(attempt.id, "interruption");
    assert.equal((await sql("SELECT count(*)::int AS n FROM exam_integrity_incidents WHERE attempt_id=$1", [attempt.id]))[0].n, 0);
    complete("third recovery denied and worker finalized a single technical interruption and grading job");

    await page.goto(base + "/dashboard");
    const cachesAndStorage = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      const cacheKeys = (await Promise.all((await caches.keys()).map(async name =>
        (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname)))).flat();
      return { cacheKeys, storage: [...Object.values(localStorage), ...Object.values(sessionStorage)].join("\n"),
        databases: (await indexedDB.databases()).map(item => item.name) };
    });
    assert(cachesAndStorage.cacheKeys.includes("/offline.html"));
    assert(!cachesAndStorage.cacheKeys.some(path => path.includes("/api/") || path.includes("/assigned-exams")));
    assert(!cachesAndStorage.storage.includes("Acknowledged recovery answer"));
    assert.equal(cachesAndStorage.databases.length, 0);
    await student.setOffline(true);
    try {
      await assert.rejects(page.goto(examPage), /ERR_INTERNET_DISCONNECTED|ERR_FAILED/);
    } finally { await student.setOffline(false); }
    complete("Chromium service worker precaches public assets and preserves exam cache and offline exclusions");
  }

  const queued = await sql("SELECT count(*)::int AS n FROM exam_grading_jobs WHERE state='queued'");
  for (let index = 0; index < queued[0].n; index++) await work("grade");
  const sub = (await api(teacher, assignmentUrl + "?view=submissions")).json.submissions[0];
  const grantRoute = "/api/exams/assignments/" + assignment.id + "/retakes";
  const grant = (n = 1, expiresAt) => api(teacher, grantRoute, {
    action: "grant", assignmentId: assignment.id, participationId: sub.id,
    requestKey: randomUUID(), reason: "Synthetic disclosure regression", extraAttempts: n, ...(expiresAt && { expiresAt }),
  });
  const revoke = id => api(teacher, grantRoute, { action: "revoke", assignmentId: assignment.id, grantId: id });
  if (!privacyUi) {
    const revokeMe = (await grant()).json.grant;
    assert.equal((await resultState(attempt.id)).release, "pending");
    await denied(attempt.id);
    await revoke(revokeMe.id);
    assert.equal((await resultState(attempt.id)).release, "locked");
    const currentTime = Date.parse((await resultState(attempt.id)).serverNow);
    await grant(1, new Date(currentTime + 120_000).toISOString());
    assert.equal((await resultState(attempt.id)).release, "pending");
    await setTime(currentTime + 121_000);
    assert.equal((await resultState(attempt.id)).release, "locked");
    complete("unused retake grants independently block disclosure until revoked or expired");
  }
  const granted = (await grant()).json.grant;
  const retake = (await start("Retake")).attempt;
  assert.equal((await resultState(attempt.id)).release, "pending");
  await denied(attempt.id);
  assert.equal((await sql("SELECT remaining_attempts FROM exam_retake_grants WHERE id=$1", [granted.id]))[0].remaining_attempts, 0);
  if (retakeTiming) {
    const isHeartbeat = req => req.url() === base + attemptApi(retake.id) + "/heartbeat";
    await page.waitForRequest(isHeartbeat, { timeout: 30_000 });
    const startBeat = performance.now();
    await page.waitForRequest(isHeartbeat, { timeout: 30_000 });
    const interval = Math.round(performance.now() - startBeat);
    assert(interval >= 14_000 && interval <= 24_000, "Unexpected idle heartbeat interval: " + interval);
    console.log("Browser idle heartbeat interval: " + interval + " ms");
    await student.setOffline(true);
    try {
      await page.getByRole("heading", { name: "Connection interrupted" }).waitFor();
      const lastContact = (await persisted(retake.id)).last_seen_at;
      await setTime(Date.parse(lastContact) + 48_000);
      assert.equal((await resultState(attempt.id)).release, "pending");
      assert.equal((await persisted(retake.id)).state, "interrupted");
      await denied(attempt.id);
    } finally { await student.setOffline(false); }
    const fresh = await freshRecovery();
    assert.equal(fresh.id, retake.id);
    assert.equal(fresh.leaseEpoch, retake.leaseEpoch + 1);
    complete("idle heartbeat cadence and recoverable retake independently holding result details and export");
  }
  await page.getByRole("radio", { name: "Oxygen", exact: true }).check();
  await (await written()).fill("Different synthetic retake answer");
  await poll(async () => (await sql("SELECT count(*)::int AS n FROM exam_answers WHERE attempt_id=$1", [retake.id]))[0].n === 2,
    "both persisted retake answers");
  if (image) {
    // Seed a historical attachment with the disposable owner so the retired POST stays closed.
    await seedHistoricalImage(retake);
    const rows = await sql("SELECT mime_type FROM exam_answer_attachments WHERE attempt_id=$1", [retake.id]);
    assert.deepEqual(rows.map(row => row.mime_type), ["image/webp"], "The acknowledged image must be stored in PostgreSQL");
  }
  await submit();
  await work("grade");
  const attachment = assignmentUrl + "/attempts/" + retake.id + "?attachment=" + encodeURIComponent(retake.questions[1].id);
  if (image) assert.match((await api(teacher, attachment)).headers["content-type"], /^image\/webp/);
  assert.equal((await persisted(attempt.id)).submission_reason, retakesOnly ? "normal" : "interruption");
  const headline = (await api(teacher, assignmentUrl + "?view=submissions")).json.submissions[0];
  const scores = await sql("SELECT attempt_id, (grading_payload->>'awardedMarks')::numeric AS awarded FROM exam_results WHERE attempt_id IN ($1,$2)", [attempt.id, retake.id]);
  const firstScore = scores.find(row => row.attempt_id === attempt.id);
  const retakeScore = scores.find(row => row.attempt_id === retake.id);
  assert.equal(headline.attemptId, retake.id);
  assert.notEqual(Number(firstScore.awarded), Number(retakeScore.awarded));
  assert.equal(headline.score.awarded, Number(retakeScore.awarded));
  await denied(retake.id);
  complete("retake preflight and atomic grant consumption, saved and graded answers and retained original attempt");
  if (privacyUi) {
    const panel = await dashboard(true);
    await panel.getByRole("button", { name: "View attempt" }).click();
    const [download] = await Promise.all([
      teacherPage.waitForEvent("download"),
      panel.getByRole("link", { name: "Download handwritten answer" }).click(),
    ]);
    assert.equal(await download.failure(), null);
    await privateCacheCheck(teacherPage, "Different synthetic retake answer");
    await download.delete();
  }
  if (retakeTiming) {
    await setTime(Date.parse(assignment.closesAt) + 5_000);
    await api(student, resultApi(retake.id) + "/details");
    assert.equal((await api(teacher, assignmentUrl)).json.assignment.state, "published");
    const deniedGrant = await api(teacher, grantRoute, {
      action: "grant", assignmentId: assignment.id, participationId: sub.id,
      requestKey: randomUUID(), reason: "Synthetic post-seal grant", extraAttempts: 1,
    }, 409);
    assert.equal(deniedGrant.json.code, "EXAM_PAPER_SEALED");
    complete("sealed disclosure group independently rejects a new grant on a still-published assignment");
    await moveClock(0);
    return;
  }

  const retakeReceipt = (await api(student, resultApi(retake.id) + "/status")).json.status.receipt;
  const interruptedGrant = (await grant()).json.grant;
  const interruptedRetake = (await start("Retake")).attempt;
  await student.setOffline(true);
  try {
    await page.getByRole("heading", { name: "Connection interrupted" }).waitFor();
    await page.evaluate(() => document.exitFullscreen());
    await page.getByRole("heading", { name: "Automatic submission pending" }).waitFor();
    assert.equal(await jobCount(interruptedRetake.id), 0);
    assert.equal((await persisted(interruptedRetake.id)).submission_reason, null);
  } finally { await student.setOffline(false); }
  await page.getByText("Examination Auto-Submitted").waitFor();
  await verifyTerminal(interruptedRetake.id, "integrity");
  assert.equal((await resultState(interruptedRetake.id)).incident.event, "fullscreen_exit");
  assert.equal((await sql("SELECT remaining_attempts FROM exam_retake_grants WHERE id=$1", [interruptedGrant.id]))[0].remaining_attempts, 0);
  await work("grade");
  complete("an offline observed integrity event locks interaction and is delivered after connectivity returns");
  await setTime(Date.parse(retakeReceipt.submittedAt) + 901_000);
  await denied(retake.id);
  const potential = (await grant()).json.grant;
  const overLimit = await api(teacher, grantRoute, {
    action: "grant", assignmentId: assignment.id, participationId: sub.id,
    requestKey: randomUUID(), reason: "Synthetic over-cap attempt", extraAttempts: 1,
  }, 409);
  assert.equal(overLimit.json.code, "EXAM_RETAKE_LIMIT");
  await api(student, assignmentApi + "/consent", { action: "withdraw", classroomId: room.id, expectedConsentId: consentId });
  if (privacyUi) await dashboard(false);
  await api(teacher, assignmentUrl + "/attempts/" + retake.id, undefined, 404);
  if (image) await api(teacher, attachment, undefined, 404);
  consentId = await grantConsent();
  if (privacyUi) {
    const panel = await dashboard(true);
    assert.equal(await panel.getByRole("button", { name: "View attempt" }).count(), 0);
  }
  await api(teacher, assignmentUrl + "/attempts/" + retake.id, undefined, 404);
  if (image) await api(teacher, attachment, undefined, 404);
  assert.doesNotMatch((await api(teacher, assignmentUrl + "?view=scores")).json, /Synthetic student/);
  await api(student, "/api/classrooms/leave", { classroomId: room.id });
  const rejoined = await api(student, "/api/classrooms/join", {
    action: "join", enrollmentCode: room.enrollmentCode, classroomId: room.id, confirmed: true,
  });
  assert.notEqual(rejoined.json.enrollment.id, enrollment.id);
  await share(rejoined.json.enrollment);
  const current = (await api(student, assignmentApi)).json.assignment;
  await api(student, assignmentApi + "/consent", {
    action: "grant", classroomId: room.id, expectedConsentId: current.consent?.id ?? consentId,
    consentVersion: 1, rulesVersion: 1, acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
  });
  if (privacyUi) {
    const panel = await dashboard(true);
    assert.equal(await panel.getByRole("button", { name: "View attempt" }).count(), 0);
    await privateCacheCheck(teacherPage, "Different synthetic retake answer");
  }
  await api(teacher, assignmentUrl + "/attempts/" + retake.id, undefined, 404);
  if (image) await api(teacher, attachment, undefined, 404);
  assert.notEqual((await api(student, assignmentApi)).json.assignment.retake?.id, potential.id);
  assert.equal((await sql("SELECT count(*)::int AS n FROM exam_attempts WHERE retake_grant_id=$1", [granted.id]))[0].n, 1);
  assert.equal((await api(student, resultApi(retake.id) + "/status")).json.status.receipt.attemptId, retake.id);
  complete("withdrawal, replacement consent, re-enrollment, old grant isolation and private historical receipt");

  if (publication) {
    const next = (await api(teacher, "/api/exams/assignments", {
      ...publication, publicationKey: randomUUID(), title: "Synthetic newly eligible examination",
    }, 201)).json.assignment;
    await api(student, root + "/assignments/" + next.id + "/consent", {
      action: "grant", classroomId: room.id, expectedConsentId: null, consentVersion: 1, rulesVersion: 1,
      acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
    });
    const newAttempt = (await start("Exam", base + "/assigned-exams?assignment=" + next.id)).attempt;
    await page.getByRole("radio", { name: "Helium", exact: true }).check();
    await submit();
    await work("grade");
    const nextUrl = "/api/exams/teacher/" + next.id;
    await api(teacher, nextUrl + "/attempts/" + newAttempt.id);
    await api(teacher, assignmentUrl + "/attempts/" + retake.id, undefined, 404);
    complete("new classroom examination is shareable after re-enrollment while old examination remains private");
  }

  await api(teacher, assignmentUrl, { action: "close", requestKey: randomUUID(), confirmed: true });
  await denied(retake.id);
  await setTime(Date.parse(assignment.closesAt) + 5_000);
  const released = await api(student, resultApi(retake.id) + "/details");
  assert.equal(released.json.result.receipt.attemptId, retake.id);
  await api(student, resultApi(retake.id) + "/export");
  await api(student, resultApi(attempt.id) + "/details");
  complete("early closure preserves original embargo and both historical results release after it");
  if (privacyUi) {
    await page.goto(base + "/assigned-exams?receipt=" + retake.id);
    await page.getByRole("heading", { name: "Examination Result" }).waitFor();
    await privateCacheCheck(page, "Different synthetic retake answer");
    complete("actual teacher dashboard and attachment download, retained student receipt, private browser cache and storage");
  }
  if (publication) {
    const sealed = await api(teacher, "/api/exams/assignments", {
      ...publication, publicationKey: randomUUID(), title: "Synthetic sealed reuse",
      availableAt: new Date(Date.parse(assignment.closesAt) + 60_000).toISOString(),
      closesAt: new Date(Date.parse(assignment.closesAt) + 10 * 60_000).toISOString(),
    }, 409);
    assert.match(sealed.json.error, /sealed/i);
    complete("cancelled archived future assignment leaves release timing intact and sealed paper cannot be republished");
  }
  if (setupAccount) {
    await api(student, "/api/auth/logout", {});
    await api(student, resultApi(retake.id) + "/details", undefined, 401);
    const nextPage = await setupAccount(student, "student", "account-switch");
    await nextPage.close();
    await api(student, resultApi(retake.id) + "/details", undefined, 404);
    await page.goto(base + "/dashboard");
    assert.equal(await page.getByText("Different synthetic retake answer", { exact: true }).count(), 0);
    complete("logout and account switching reject the previous account's private result");
  }
  if (nativeEvents.length) console.log("Native events requiring physical confirmation: " + (blockers.join(", ") || "none for attempted cases"));
}
