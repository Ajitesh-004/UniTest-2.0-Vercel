import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { cpus, totalmem } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const root = "/api/exams/student";
const proof = { rulesVersion: 1, fullscreenConfirmed: true, visible: true };
const round = value => Math.round(value * 10) / 10;

function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return Object.fromEntries([50, 95, 99].map(p => ["p" + p, round(sorted[Math.ceil(p * sorted.length / 100) - 1] ?? 0)]));
}

export async function benchmarkExamApi({ base, pool, room, assignment, publication, sessionSeed, teacher, api, worker, moveClock, providerCalls, gradingFaults }) {
  assert.equal(new URL(base).origin, "http://127.0.0.1:3437");
  assert.equal(process.env.UNITEST_DISPOSABLE_WIRE, "1");
  const signingKey = createHash("sha256").update("unitest-session::" + sessionSeed).digest();
  const teacherUid = (await api(teacher, "/api/auth/me")).json.user.uid;
  const database = (await pool.query(`SELECT current_setting('server_version') AS version,
    current_setting('max_connections') AS max_connections, current_setting('shared_buffers') AS shared_buffers,
    current_setting('work_mem') AS work_mem`)).rows[0];
  console.log("BENCH_ENV " + JSON.stringify({
    logicalCpu: cpus().length, cpu: cpus()[0]?.model, memoryBytes: totalmem(), node: process.version, database,
    path: (process.env.UNITEST_EXAM_FIXTURE_START === "1" ? "warmed Next production build" : "Next development process") +
      ", Neon WebSocket loopback, sequential cohorts of independent authenticated clients",
  }));
  const all = [];
  const report = async (label, clients, operation, expected = [200], stagger = 0) => {
    const began = performance.now();
    const results = await Promise.all(clients.map(async (client, i) => {
      if (stagger) await delay(typeof stagger === "function" ? stagger(client) : i * stagger);
      const start = performance.now();
      try {
        const res = await operation(client, i);
        return { startedAt: start, elapsed: performance.now() - start, ...res };
      } catch {
        return { startedAt: start, elapsed: performance.now() - start, status: "transport_error" };
      }
    }));
    const duration = performance.now() - began;
    const statuses = Object.fromEntries([...new Set(results.map(r => r.status))].map(s => [s, results.filter(r => r.status === s).length]));
    const errors = results.filter(r => !expected.includes(r.status)).map(r =>
      /^EXAM_[A-Z_]+$/.test(r.body?.code ?? "") ? r.body.code : String(r.status));
    const phases = new Map();
    for (const result of results) for (const segment of (result.timing ?? "").split(", ")) {
      const [phase, ms] = segment.split(";dur=");
      if (!ms) continue;
      if (!phases.has(phase)) phases.set(phase, []);
      phases.get(phase).push(Number(ms));
    }
    const burstMs = clients.length ? Math.max(...results.map(r => r.startedAt + r.elapsed)) - Math.min(...results.map(r => r.startedAt)) : 0;
    const row = { n: clients.length, step: label, ms: round(duration), rps: burstMs > 0 ? round(clients.length / (burstMs / 1000)) : 0,
      ...percentiles(results.map(r => r.elapsed)), max: round(Math.max(0, ...results.map(r => r.elapsed))), statuses, unexpected: errors.length,
      codes: Object.fromEntries([...new Set(errors)].map(code => [code, errors.filter(other => other === code).length])),
      interrupted: results.filter(r => r.body?.contact?.state === "interrupted").length,
      phaseP95: Object.fromEntries([...phases].map(([name, samples]) => [name, percentiles(samples).p95])) };
    all.push(row);
    console.log("BENCH_STEP " + JSON.stringify(row));
    return results;
  };
  const send = async (client, path, body, method = body ? "POST" : "GET", secret) => {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(30_000),
      headers: { origin: base, ...(client && { cookie: client.cookie }), ...(secret && { authorization: "Bearer " + secret }),
        ...(body && { "content-type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const raw = await response.text();
    let parsed;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    return { status: response.status, body: parsed, retryAfter: response.headers.get("retry-after"), timing: response.headers.get("server-timing") };
  };
  async function seed(n) {
    const iat = Math.floor(Date.now() / 1_000);
    const exp = iat + 4 * 3600;
    const made = Array.from({ length: n }, (_, i) => {
      const uid = "perf-" + randomUUID(), sid = randomUUID();
      const email = uid + "@example.test", fullName = "Synthetic learner " + i;
      const joinedAt = new Date().toISOString(), expiresAt = new Date(exp * 1000).toISOString();
      const payload = Buffer.from(JSON.stringify({ sid, uid, provider: "server", iat, exp })).toString("base64url");
      const cookie = "unitest_session=" + payload + "." + createHmac("sha256", signingKey).update(payload).digest("base64url");
      return { uid, sid, email, expiresAt, cookie, profile: { uid, fullName, email, emailVerified: true, role: "student" },
        session: { uid, sid, provider: "server", expiresAt }, writer: randomUUID(),
        enrollment: { id: randomUUID(), studentId: uid, teacherId: teacherUid, classroomId: room.id,
          classroomName: "Synthetic Chemistry", teacherName: "Synthetic teacher", subject: "Chemistry",
          studentName: fullName, studentEmail: email, shareAssessments: true, joinedAt,
          consent: { id: randomUUID(), granted: true, policyVersion: 1, recordedAt: joinedAt } } };
    });
    const payload = JSON.stringify(made.map(({ uid, sid, email, expiresAt, profile, session, enrollment }) =>
      ({ uid, sid, email, expiresAt, profile, session, enrollment })));
    await pool.query(`WITH seed AS (SELECT * FROM jsonb_to_recordset($1) AS x(uid text,sid text,email text,"expiresAt" timestamptz,
      profile jsonb,session jsonb,enrollment jsonb)), u AS (
      INSERT INTO users(uid,email,role,email_verified,data) SELECT uid,email,'student',true,profile FROM seed RETURNING uid
    ), s AS (
      INSERT INTO auth_sessions(sid,uid,provider,expires_at,data)
      SELECT sid,seed.uid,'server',"expiresAt",session FROM seed JOIN u USING (uid)
    ) INSERT INTO enrollments(classroom_id,student_id,share_assessments,data)
      SELECT $2,seed.uid,true,enrollment FROM seed JOIN u USING (uid)`, [payload, room.id]);
    return made;
  }
  const assignmentPath = root + "/assignments/" + assignment.id;
  const consent = client => send(client, assignmentPath + "/consent", { action: "grant", classroomId: room.id,
    expectedConsentId: null, consentVersion: 1, rulesVersion: 1, acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true });
  const begin = client => send(client, assignmentPath + "/start", { classroomId: room.id,
    consentId: client.consent, writerKey: client.writer, startKey: client.startKey, preflight: proof });
  const attemptPath = client => root + "/attempts/" + client.attempt.id;
  const writer = client => ({ writerKey: client.writer, leaseEpoch: client.attempt.leaseEpoch });
  const contact = (client, next) => {
    if (next?.state === "in_progress") {
      const seen = Date.parse(next.lastSeenAt);
      client.maxContactGap = Math.max(client.maxContactGap ?? 0, Date.parse(next.serverNow) - (client.serverSeen ?? seen));
      client.serverSeen = seen;
      client.lastContact = performance.now();
    }
  };
  const adopt = (client, attempt) => {
    client.attempt = attempt;
    client.revision = attempt.answerRevision;
    contact(client, attempt.contact);
  };
  const heartbeat = async client => {
    const result = await send(client, attemptPath(client) + "/heartbeat", writer(client));
    contact(client, result.body?.contact);
    return result;
  };
  const save = async (client, index, answer) => {
    const questionId = client.attempt.questions[index].id;
    const result = await send(client, attemptPath(client), {
      ...writer(client), expectedRevision: client.revision, questionId, answer,
    }, "PATCH");
    if (result.status === 200) {
      assert.equal(result.body.revision, client.revision + 1);
      client.revision = result.body.revision;
      (client.acknowledged ??= []).push({ questionId, answer });
      contact(client, result.body.contact);
    }
    return result;
  };
  const warm = (await seed(1))[0];
  const auth = await send(warm, "/api/auth/me");
  assert.equal(auth.body?.user?.uid, warm.uid, "Real database-backed fixture session failed");
  warm.consent = (await consent(warm)).body.consentId;
  warm.startKey = randomUUID();
  adopt(warm, (await begin(warm)).body.attempt);
  await send(warm, root + "/assignments");
  await send(warm, attemptPath(warm));
  assert.equal((await heartbeat(warm)).body.contact.state, "in_progress");
  assert.equal((await save(warm, 0, { kind: "option", optionId: warm.attempt.questions[0].options[0].id })).status, 200);
  assert.equal((await save(warm, 1, { kind: "text", text: "Synthetic response" })).status, 200);
  assert.equal((await send(warm, attemptPath(warm) + "/submit", writer(warm))).status, 200);
  const warmGrade = await send(null, "/api/exams/internal/grade", null, "POST", worker);
  assert.equal(warmGrade.body?.outcome, "graded", "Dedicated worker warm-up did not grade");
  await api(teacher, "/api/exams/teacher/" + assignment.id);
  await api(teacher, "/api/exams/teacher/" + assignment.id + "?view=scores");

  const wire = await pool.connect();
  try {
    const elapsed = [], sql = [], outsideSql = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      const { rows } = await wire.query("EXPLAIN (ANALYZE, FORMAT JSON) SELECT 1 /* unitest-fixture-bridge-probe */");
      const wall = performance.now() - start;
      const plan = rows[0]["QUERY PLAN"][0];
      const server = plan["Planning Time"] + plan["Execution Time"];
      elapsed.push(wall);
      sql.push(server);
      outsideSql.push(Math.max(0, wall - server));
    }
    console.log("BENCH_BRIDGE " + JSON.stringify({ n: elapsed.length, total: percentiles(elapsed),
      planningAndExecution: percentiles(sql), outsidePlanningAndExecution: percentiles(outsideSql) }));
  } finally { wire.release(); }

  async function abuseProbes() {
    const [first, other] = await seed(2);
    const bucket = "exam_student_read:" + first.uid;
    await pool.query(`INSERT INTO rate_limit_counters(bucket_key,window_start,hit_count,expires_at)
      SELECT $1, date_bin(interval '1 minute', now(), '1970-01-01'::timestamptz), 90, now()+interval '2 minutes'`, [bucket]);
    const throttled = await send(first, root + "/assignments");
    assert.equal(throttled.status, 429);
    assert(Number(throttled.retryAfter) >= 1);
    assert.equal((await send(other, root + "/assignments")).status, 200);
    const body = { ...writer(warm), expectedRevision: 2, questionId: warm.attempt.questions[1].id,
      file: { mimeType: "image/png", base64Data: "c3ludGhldGlj" } };
    const unavailable = await send(warm, attemptPath(warm) + "/attachment", body);
    assert.equal(unavailable.status, 410);
    console.log("BENCH_RATE " + JSON.stringify({ readLimit: throttled.status, retryAfter: Number(throttled.retryAfter),
      otherAccount: 200, retiredAttachment: unavailable.status }));
  }

  async function verifyInterruptionReason() {
    const [client] = await seed(1);
    client.consent = (await consent(client)).body.consentId;
    client.startKey = randomUUID();
    adopt(client, (await begin(client)).body.attempt);
    try {
      await moveClock(46);
      const heard = await heartbeat(client);
      const write = await save(client, 0, { kind: "option", optionId: client.attempt.questions[0].options[0].id });
      const submitted = await send(client, attemptPath(client) + "/submit", writer(client));
      assert.equal(heard.status, 200);
      assert.equal(heard.body.contact.state, "interrupted");
      for (const result of [write, submitted]) {
        assert.equal(result.status, 409);
        assert(["EXAM_ATTEMPT_CLOSED", "EXAM_CONNECTION_INTERRUPTED"].includes(result.body.code));
      }
      console.log("BENCH_INTERRUPTION " + JSON.stringify({ heartbeat: heard.status, contact: heard.body.contact.state,
        save: write.body.code, submit: submitted.body.code }));
    } finally { await moveClock(0); }
  }

  async function analyticsBenchmark() {
    const route = "/api/exams/assignments";
    const analytics = (await api(teacher, route, { ...publication, publicationKey: randomUUID(),
      title: "Synthetic report workload" }, 201)).json.assignment;
    const teacherPath = "/api/exams/teacher/" + analytics.id;
    let previous = 0;
    for (const n of [25, 50, 100, 250, 500, 501]) {
      const clients = await seed(n - previous);
      const fixtures = clients.map(client => ({ uid: client.uid, enrollment: client.enrollment.id, sharing: client.enrollment.consent.id,
        participation: randomUUID(), consent: randomUUID(), first: randomUUID(), second: randomUUID() }));
      const payload = JSON.stringify(fixtures);
      await pool.query(`WITH seed AS (SELECT * FROM jsonb_to_recordset($1) AS s(uid text,enrollment text,sharing text,
          participation uuid,consent uuid,first uuid,second uuid)), participation AS (
        INSERT INTO exam_participations(id,assignment_id,classroom_id,student_id)
        SELECT participation,$2,$3,uid FROM seed RETURNING id
      ), consent AS (
        INSERT INTO exam_participation_consents(id,participation_id,classroom_id,enrollment_instance_id,classroom_consent_id,
          exam_consent_policy_version,rules_policy_version,acknowledged_at)
        SELECT consent,participation,$3,enrollment,sharing,1,1,now() FROM seed JOIN participation ON id=seed.participation RETURNING id
      ), attempts AS (
        INSERT INTO exam_attempts(id,participation_id,assignment_id,student_id,snapshot_id,consent_id,attempt_number,state,
          started_at,deadline_at,submitted_at,submission_reason,last_seen_at,start_key,writer_token_hash)
        SELECT ids.id,seed.participation,a.id,seed.uid,a.snapshot_id,seed.consent,ids.number,'finalized',
          now()-interval '10 minutes',now(),now()-interval '6 minutes','normal',now()-interval '6 minutes',ids.id,repeat('a',64)
          FROM seed JOIN consent ON consent.id=seed.consent JOIN classroom_assignments a ON a.id=$2
          CROSS JOIN LATERAL (VALUES (seed.first,1),(seed.second,2)) AS ids(id,number)
        RETURNING id
      ) INSERT INTO exam_results(attempt_id,schema_version,grading_payload,graded_at)
        SELECT attempts.id,1,e.grading_payload,now() FROM attempts CROSS JOIN exam_results e WHERE e.attempt_id=$4`,
      [payload, analytics.id, room.id, warm.attempt.id]);
      previous = n;
      const began = performance.now();
      const overview = await api(teacher, teacherPath);
      const overviewMs = round(performance.now() - began);
      const started = performance.now();
      const csv = await api(teacher, teacherPath + "?view=participation");
      const csvMs = round(performance.now() - started);
      const after = csv.headers["x-next-cursor"];
      const continuation = after ? await api(teacher, teacherPath + "?view=participation&after=" + after) : null;
      const expected = n > 500 ? "report-limit" : null;
      assert.equal(overview.json.suppression, expected);
      if (n <= 500) assert.equal(overview.json.metrics?.participants, n);
      const lines = csv.json.trim().split(/\r?\n/);
      const nextLines = continuation?.json.trim().split(/\r?\n/).slice(1) ?? [];
      assert.equal(lines.length - 1, Math.min(n, 100));
      assert(!nextLines.some(line => lines.includes(line)));
      console.log("BENCH_ANALYTICS " + JSON.stringify({ n, attempts: n * 2, overviewMs, csvMs, rows: lines.length - 1,
        nextRows: nextLines.length, continued: Boolean(after), suppression: overview.json.suppression }));
    }
  }

  const levels = (process.env.UNITEST_BENCH_LEVELS ?? "10,25,50").split(",").map(Number);
  assert(levels.every((n, i) => [1, 10, 25, 50].includes(n) && (i === 0 || n > levels[i - 1])));
  let peakConnections = 0, peakLocks = 0;
  let clockOffset = 0;
  let samplePending = false;
  const sample = setInterval(async () => {
    if (samplePending) return;
    samplePending = true;
    try {
      const { rows: [row] } = await pool.query(`SELECT count(*)::int AS connections,
        count(*) FILTER (WHERE wait_event_type='Lock')::int AS locks FROM pg_stat_activity
        WHERE datname=current_database() AND usename='exam_runtime'`);
      peakConnections = Math.max(peakConnections, row.connections);
      peakLocks = Math.max(peakLocks, row.locks);
    } catch {
      // A failed observation should not change the load being measured.
    } finally { samplePending = false; }
  }, 250);
  try {
    for (const n of levels) {
      const clients = await seed(n);
      const from = all.length;
      await report("discover", clients, client => send(client, root + "/assignments"), [200], 6);
      await report("consent", clients, async client => {
        const res = await consent(client);
        client.consent = res.body?.consentId;
        client.startKey = randomUUID();
        return res;
      });
      const ready = clients.filter(client => client.consent);
      await report("start", ready, async client => {
        const res = await begin(client);
        if (res.body?.attempt && res.body.writerAccepted !== false) adopt(client, res.body.attempt);
        return res;
      }, [201]);
      const active = ready.filter(client => client.attempt);
      // The browser sends an idle heartbeat 15 seconds after its last acknowledged contact.
      await report("heartbeat", active, heartbeat, [200], c => Math.max(0, 15_000 - (performance.now() - c.lastContact)));
      await report("attempt", active, c => send(c, attemptPath(c)), [200], 4);
      const saved = await report("mcq_save", active, c => save(c, 0, { kind: "option", optionId: c.attempt.questions[0].options[0].id }));
      const written = active.filter((_, i) => saved[i].status === 200);
      await report("subjective_save", written, c => save(c, 1, { kind: "text", text: "Synthetic response" }));
      const recovering = process.env.UNITEST_BENCH_RECOVERY === "1" ? active.slice(0, 2) : [];
      await report("submit", active.slice(recovering.length), async c => {
        const result = await send(c, attemptPath(c) + "/submit", writer(c));
        if (result.body?.receipt?.submittedAt) {
          c.maxContactGap = Math.max(c.maxContactGap, Date.parse(result.body.receipt.submittedAt) - c.serverSeen);
        }
        return result;
      });
      if (recovering.length) {
        clockOffset += 50;
        await moveClock(clockOffset);
        await report("recover", recovering, async client => {
          const next = randomUUID();
          const response = await send(client, attemptPath(client) + "/recover", {
            expectedEpoch: client.attempt.leaseEpoch, writerKey: next, preflight: proof,
          });
          if (response.body?.attempt) {
            client.writer = next;
            // The injected outage is outside the contact-gap budget for normal traffic.
            client.serverSeen = undefined;
            adopt(client, response.body.attempt);
          }
          return response;
        });
        await report("submit_recovered", recovering, c => send(c, attemptPath(c) + "/submit", writer(c)));
      }
      const { rows: [integrity] } = await pool.query(`SELECT count(*)::int AS attempts,
        count(*) FILTER(WHERE a.state='finalized')::int AS finalized,
        count(*) FILTER(WHERE a.submission_reason='normal')::int AS normal,
        count(j.attempt_id)::int AS jobs, COALESCE(sum((SELECT count(*) FROM exam_answers q WHERE q.attempt_id=a.id)),0)::int AS answers
        FROM exam_attempts a LEFT JOIN exam_grading_jobs j ON j.attempt_id=a.id WHERE a.student_id=ANY($1)`,
      [active.map(c => c.uid)]);
      const { rows: mismatches } = await pool.query(`SELECT count(*)::int AS n
        FROM jsonb_to_recordset($1::jsonb) AS expected(attempt uuid, "questionId" text, answer jsonb)
        LEFT JOIN exam_answers actual ON actual.attempt_id=expected.attempt AND actual.question_id=expected."questionId"
        WHERE actual.value IS DISTINCT FROM expected.answer`, [JSON.stringify(active.flatMap(c =>
        (c.acknowledged ?? []).map(answer => ({ ...answer, attempt: c.attempt.id }))))]);
      const { rows: [incidents] } = await pool.query(`SELECT count(*)::int AS n FROM exam_integrity_incidents i
        JOIN exam_attempts a ON a.id=i.attempt_id WHERE a.student_id=ANY($1)`, [active.map(c => c.uid)]);
      const drained = await drainGrades(n);
      const { rows: [grades] } = await pool.query(`SELECT count(r.attempt_id)::int AS n
        FROM exam_attempts a JOIN exam_results r ON r.attempt_id=a.id WHERE a.student_id=ANY($1)`, [active.map(c => c.uid)]);
      const embargo = await Promise.all(active.map(c => send(c, attemptPath(c) + "/result/details")));
      const embargoed = embargo.filter(r => r.status === 409).length;
      const maxContactGap = Math.max(0, ...active.map(c => c.maxContactGap ?? 0));
      console.log("BENCH_INTEGRITY " + JSON.stringify({ n, ...integrity, mismatches: mismatches[0].n,
        incidents: incidents.n, grades: grades.n, embargoed, maxContactGap,
        acknowledgedAnswers: active.reduce((sum, c) => sum + (c.acknowledged?.length ?? 0), 0) }));
      const beginReports = performance.now();
      const overview = await api(teacher, "/api/exams/teacher/" + assignment.id);
      const overviewMs = round(performance.now() - beginReports);
      const csvStart = performance.now();
      const csv = await api(teacher, "/api/exams/teacher/" + assignment.id + "?view=participation");
      console.log("BENCH_TEACHER " + JSON.stringify({ n, overviewMs, csvMs: round(performance.now() - csvStart),
        continued: Boolean(csv.headers["x-next-cursor"]), suppression: overview.json.suppression }));
      const preferred = { discover: 2_000, attempt: 2_000, heartbeat: 1_000, mcq_save: 1_000, subjective_save: 1_000, start: 3_000, submit: 3_000 };
      const budgets = { discover: 3_000, attempt: 3_000, heartbeat: 3_000, mcq_save: 2_000, subjective_save: 2_000, start: 5_000, submit: 5_000 };
      const missed = all.slice(from).filter(row => budgets[row.step] && row.p95 > budgets[row.step]).map(row => row.step);
      const missedPreferred = all.slice(from).filter(row => preferred[row.step] && row.p95 >= preferred[row.step]).map(row => row.step);
      const invalid = all.slice(from).some(row => row.unexpected || row.interrupted) ||
        [integrity.attempts, integrity.finalized, integrity.normal, integrity.jobs].some(count => count !== n) ||
        mismatches[0].n || incidents.n || drained.other || drained.graded !== n || grades.n !== n || embargoed !== n || maxContactGap >= 30_000;
      console.log("BENCH_QUALIFICATION " + JSON.stringify({ n, integrity: !invalid, missed, missedPreferred }));
      if (invalid || missed.length) {
        console.log("BENCH_STOP " + JSON.stringify({ n, reason: invalid ? "functional or integrity failure" : "latency target missed" }));
        break;
      }
    }
    if (process.env.UNITEST_BENCH_AI_FAULTS === "1") await workerFailureBurst();
    if (process.env.UNITEST_BENCH_INTERRUPT === "1") await verifyInterruptionReason();
    if (process.env.UNITEST_BENCH_ANALYTICS === "1") await analyticsBenchmark();
    if (process.env.UNITEST_BENCH_ABUSE === "1") await abuseProbes();
    const { rows: [databaseStats] } = await pool.query(`SELECT xact_commit, xact_rollback, deadlocks,
      pg_database_size(current_database()) AS bytes, (SELECT COALESCE(sum(octet_length(content)),0)
        FROM exam_answer_attachments) AS attachment_bytes FROM pg_stat_database WHERE datname=current_database()`);
    console.log("BENCH_DB " + JSON.stringify({ peakConnections, peakLocks, ...databaseStats }));
    const workloadQueries = [
      ["attempt_pk", "SELECT id, last_seen_at FROM exam_attempts WHERE id=$1", [warm.attempt.id]],
      ["student_due", "SELECT id FROM exam_attempts WHERE student_id=$1 AND state <> 'finalized' AND last_seen_at <= clock_timestamp()-interval '45 seconds'", [warm.uid]],
      ["answers_pk", "SELECT value FROM exam_answers WHERE attempt_id=$1 AND question_id=$2", [warm.attempt.id, warm.attempt.questions[0].id]],
      ["worker_due", "SELECT attempt_id FROM exam_grading_jobs WHERE state IN ('queued','retry') AND next_run_at <= now() ORDER BY next_run_at LIMIT 1", []],
      ["teacher_cohort", "SELECT id FROM exam_participations WHERE assignment_id=$1 ORDER BY id LIMIT 501", [assignment.id]],
    ];
    for (const [label, sql, values] of workloadQueries) {
      const data = (await pool.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql, values)).rows[0]["QUERY PLAN"][0];
      const nodes = [];
      function visit(node) {
        nodes.push(node["Index Name"] ?? node["Node Type"]);
        (node.Plans ?? []).forEach(visit);
      }
      visit(data.Plan);
      console.log("BENCH_PLAN " + JSON.stringify({ label, nodes, ms: data["Execution Time"] }));
    }
    await moveClock(0);
  } finally { clearInterval(sample); }

  async function drainGrades(n) {
    const started = performance.now();
    const startCalls = providerCalls();
    let graded = 0, other = 0;
    while (graded + other < n) {
      const batch = await Promise.all(Array.from({ length: 2 }, () => send(null, "/api/exams/internal/grade", null, "POST", worker)));
      for (const item of batch) {
        if (item.body?.outcome === "graded") graded++;
        else if (item.status !== 200 || item.body?.outcome) other++;
      }
      if (batch.every(item => item.status !== 200 || !item.body?.processed)) break;
    }
    const { rows: backlog } = await pool.query("SELECT state, count(*)::int AS count FROM exam_grading_jobs GROUP BY state ORDER BY state");
    console.log("BENCH_WORKER " + JSON.stringify({ n, graded, other, providerCalls: providerCalls() - startCalls,
      drainMs: round(performance.now() - started), backlog }));
    return { graded, other };
  }

  async function workerFailureBurst() {
    const labels = ["success", "transient-429", "transient-503", "exhausted"];
    const clients = await seed(labels.length);
    await Promise.all(clients.map(async (client, i) => {
      client.consent = (await consent(client)).body.consentId;
      client.startKey = randomUUID();
      const start = await begin(client);
      assert.equal(start.status, 201);
      adopt(client, start.body.attempt);
      assert.equal((await save(client, 1, { kind: "text", text: `Synthetic D2-${labels[i]}` })).status, 200);
      assert.equal((await send(client, attemptPath(client) + "/submit", writer(client))).status, 200);
    }));
    const ids = clients.map(c => c.attempt.id);
    const states = () => pool.query(`SELECT j.attempt_id,j.state,j.run_count,j.next_run_at,
      EXTRACT(epoch FROM (j.lease_expires_at - interval '90 seconds' - a.submitted_at))*1000 AS queue_ms,
      r.attempt_id IS NOT NULL AS result
      FROM exam_grading_jobs j JOIN exam_attempts a ON a.id=j.attempt_id
      LEFT JOIN exam_results r ON r.attempt_id=j.attempt_id WHERE j.attempt_id=ANY($1)`, [ids]);
    const sampled = new Map();
    const claimed = new Map();
    const tick = async () => {
      const sent = Date.now();
      const result = await send(null, "/api/exams/internal/grade", null, "POST", worker);
      assert.equal(result.status, 200);
      return { sent, outcome: result.body.outcome };
    };
    // First-wave waiting and dispatch-to-observed-claim use independent database connections.
    try {
      for (let wave = 0; wave < 2; wave++) {
        const sent = Date.now();
        let pending = true;
        const batch = Promise.all([tick(), tick()]).finally(() => { pending = false; });
        while (pending) {
          for (const row of (await states()).rows) if (row.state === "running" && !sampled.has(row.attempt_id)) {
            sampled.set(row.attempt_id, round(Number(row.queue_ms)));
            claimed.set(row.attempt_id, Date.now() - sent);
          }
          if (pending) await delay(25);
        }
        await batch;
      }
      const exhausted = () => states().then(result => result.rows.find(row => row.attempt_id === ids[3]));
      let prior = await exhausted();
      assert.equal(prior.state, "retry");
      assert.equal(prior.run_count, 1);
      assert((await tick()).outcome === undefined, "Worker claimed a retry before its scheduled time");
      for (const offset of [65, 190]) {
        await moveClock(offset);
        const result = await tick();
        assert.equal(result.outcome, offset === 65 ? "retry" : "needs_review");
        const current = await exhausted();
        assert.equal(current.run_count, prior.run_count + 1);
        assert(+new Date(current.next_run_at) > +new Date(prior.next_run_at));
        prior = current;
      }
      assert.equal((await tick()).outcome, undefined);
      const final = (await states()).rows;
      assert.equal(final.filter(row => row.result && row.state === "graded").length, 3);
      assert.equal(final.filter(row => !row.result && row.state === "needs_review" && row.run_count === 3).length, 1);
      for (const [label, status] of [["transient-429", 429], ["transient-503", 503]]) {
        const mock = gradingFaults.get(label);
        assert(mock.statuses.includes(status) && mock.statuses.includes(200));
      }
      const calls = Object.fromEntries(gradingFaults);
      console.log("BENCH_WORKER_FAILURE " + JSON.stringify({ jobs: final.length, results: 3, exhausted: 1,
        runs: final.reduce((sum, row) => sum + row.run_count, 0), calls,
        providerCallAmplification: round([...gradingFaults.values()].reduce((sum, item) => sum + item.calls, 0) / final.length),
        queueMs: [...sampled.values()], dispatchToObservedClaimMs: [...claimed.values()] }));
    } finally { await moveClock(0); }
  }
}
