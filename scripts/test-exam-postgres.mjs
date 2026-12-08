import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:net";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer, WebSocket } from "ws";

if (!process.argv.includes("--disposable")) throw new Error("Pass --disposable to create an isolated container.");
const label = "com.unitest.exam-wire";
const tag = randomUUID();
const name = `unitest-exam-${tag}`;
const password = () => randomUUID().replaceAll("-", "");
const admin = password(), owner = password(), runtime = password(), legacy = password(), workerPassword = password();
const root = new URL("../", import.meta.url);
let id;
let server;
const sockets = new Set();
const docker = (args, input) => {
  const result = spawnSync("docker", args, { encoding: "utf8", input, timeout: 45_000 });
  if (result.status !== 0) throw new Error(`Docker fixture command failed: ${args[0]}`);
  return result.stdout.trim();
};
const verifyContainer = () => {
  if (!id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Fixture container identity is unavailable.");
  const record = JSON.parse(docker(["inspect", id]))[0];
  if (record.Id !== id || record.Name !== "/" + name || record.Config.Labels[label] !== tag) {
    throw new Error("Fixture container identity mismatch.");
  }
};
const sql = (database, statement, user = "postgres") => {
  if (!["postgres", "unitest_exam_wire", "unitest_exam_fresh", "unitest_exam_restore", "unitest_exam_backup", "unitest_test"].includes(database)) {
    throw new Error("Fixture database name mismatch.");
  }
  return docker(["exec", "-i", id, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", database], statement);
};
const waitFor = async (condition, label) => {
  for (let i = 0; i < 80; i++) {
    if (condition()) return;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${label}.`);
};
function node(args, env, allowFailure = false) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { cwd: root, env, stdio: "inherit" });
    proc.once("error", reject);
    proc.once("exit", code => code === 0 || allowFailure ? resolve(code) : reject(new Error(`Fixture subprocess failed (${code}).`)));
  });
}
try {
  id = docker(["run", "--detach", "--pull=never", "--name", name, "--label", `${label}=${tag}`,
    "--publish", "127.0.0.1::5432", "-e", `POSTGRES_PASSWORD=${admin}`, "-e", "POSTGRES_HOST_AUTH_METHOD=password", "postgres:17-alpine"]);
  verifyContainer();
  if (process.env.UNITEST_BROWSER_FOCUS === "performance") {
    const record = JSON.parse(docker(["inspect", id]))[0];
    const info = JSON.parse(docker(["info", "--format", "{{json .}}"]));
    console.log("BENCH_DOCKER " + JSON.stringify({ containerMemoryBytes: record.HostConfig.Memory,
      containerNanoCpu: record.HostConfig.NanoCpus, engineCpu: info.NCPU, engineMemoryBytes: info.MemTotal }));
  }
  await waitFor(() => {
    try { return docker(["exec", id, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres"]) === ""; }
    catch { return false; }
  }, "isolated PostgreSQL");
  const binding = docker(["port", id, "5432/tcp"]);
  if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw new Error("PostgreSQL did not bind exclusively to loopback.");
  const databasePort = Number(binding.split(":")[1]);
  server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/unitest-disposable", maxPayload: 16 * 1024 * 1024 });
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const bridgeSamples = [];
  const ready = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
  server.on("connection", (ws, req) => {
    if (req.socket.remoteAddress !== "127.0.0.1") { ws.close(); return; }
    const tcp = connect(databasePort, "127.0.0.1");
    if (process.env.UNITEST_BROWSER_FOCUS === "performance" && process.env.UNITEST_BENCH_LEGACY_TRANSPORT !== "1") {
      // The bridge forwards small PostgreSQL protocol messages. Avoid adding Nagle delays on this extra test-only hop.
      tcp.setNoDelay(true);
    }
    let dropCommit = false;
    let frames = Buffer.alloc(0);
    let probeStarted;
    let probeTail = Buffer.alloc(0);
    const send = data => { if (ws.readyState === WebSocket.OPEN) ws.send(data); };
    sockets.add(tcp);
    tcp.once("close", () => { sockets.delete(tcp); ws.close(); });
    tcp.on("error", () => ws.close());
    tcp.on("data", data => {
      if (probeStarted !== undefined) {
        const tail = Buffer.concat([probeTail, data]).subarray(-ready.length);
        if (tail.equals(ready)) {
          bridgeSamples.push(performance.now() - probeStarted);
          probeStarted = undefined;
          probeTail = Buffer.alloc(0);
          if (bridgeSamples.length === 40) {
            const ordered = bridgeSamples.toSorted((a, b) => a - b);
            console.log("BENCH_BRIDGE_TCP " + JSON.stringify({ n: ordered.length, p50: ordered[19], p95: ordered[37], p99: ordered[39] }));
          }
        } else probeTail = tail;
      }
      if (!dropCommit) { send(data); return; }
      frames = Buffer.concat([frames, data]);
      while (frames.length >= 5) {
        const size = 1 + frames.readUInt32BE(1);
        if (size < 5 || size > 16 * 1024 * 1024) { tcp.destroy(); return; }
        if (frames.length < size) return;
        const frame = frames.subarray(0, size);
        frames = frames.subarray(size);
        if (frame[0] === 0x43 && frame.subarray(5).toString("ascii") === "COMMIT\0") {
          console.log("Disposable transport withheld PostgreSQL COMMIT acknowledgement.");
          tcp.destroy();
          ws.terminate();
          return;
        }
        send(frame);
      }
    });
    ws.on("message", data => {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
      if (bytes.includes("SELECT 'unitest-fixture-commit-drop'")) dropCommit = true;
      if (process.env.UNITEST_BROWSER_FOCUS === "performance" && bytes.includes("unitest-fixture-bridge-probe")) {
        probeStarted = performance.now();
      }
      tcp.write(bytes);
    });
    ws.once("close", () => tcp.destroy());
    ws.on("error", () => tcp.destroy());
  });
  const env = { ...process.env, UNITEST_DISPOSABLE_WIRE: "1", UNITEST_WIRE_BRIDGE_PORT: String(server.address().port),
    UNITEST_WIRE_DATABASE_PORT: String(databasePort), NODE_OPTIONS: `--import=${new URL("fixture-neon-loopback.mjs", import.meta.url).href}` };
  for (const key of Object.keys(env)) {
    if (/^(DATABASE_URL|PREVIEW_DATABASE_URL|TEST_DATABASE_URL|UNITEST_EXAM_WIRE.*|GEMINI_.*|SMTP_.*|VERCEL.*|K_SERVICE)$/i.test(key)) delete env[key];
  }
  const url = (user, secret, database) => `postgresql://${user}:${secret}@127.0.0.1:${databasePort}/${database}`;
  const migrate = (database, target, allowFailure = false) => node(
    ["scripts/apply-schema.mjs", "--apply", `--through=${target}`],
    { ...env, DATABASE_URL: url("exam_owner", owner, database) }, allowFailure,
  );
  sql("postgres", `CREATE ROLE exam_owner LOGIN PASSWORD '${owner}';
    CREATE ROLE exam_runtime LOGIN PASSWORD '${runtime}';
    CREATE ROLE exam_worker LOGIN PASSWORD '${workerPassword}';
    CREATE ROLE legacy_runtime LOGIN PASSWORD '${legacy}';
    CREATE DATABASE unitest_exam_wire OWNER exam_owner;
    CREATE DATABASE unitest_exam_fresh OWNER exam_owner;
    CREATE DATABASE unitest_exam_restore OWNER exam_owner;
    CREATE DATABASE unitest_exam_backup OWNER exam_owner;
    CREATE DATABASE unitest_test OWNER exam_owner;`);
  const first = "001_initial_schema", last = "008_exam_grading_recovery";
  if (process.argv.includes("--browser")) {
    await migrate("unitest_exam_wire", last);
  } else {
  await migrate("unitest_exam_wire", first);
  sql("unitest_exam_wire", `INSERT INTO users(uid,email,role,email_verified,data) VALUES
    ('upgrade-student','upgrade-student@example.test','student',true,'{}'),
    ('upgrade-teacher','upgrade-teacher@example.test','teacher',true,'{}');
    INSERT INTO auth_credentials(uid,email_normalized,password_hash,data) VALUES
      ('upgrade-student','upgrade-student@example.test','synthetic-fixture-hash','{}');
    INSERT INTO auth_sessions(sid,uid,provider,expires_at,data)
      VALUES ('upgrade-session','upgrade-student','server',now()+interval '1 hour','{}');
    INSERT INTO classrooms(id,teacher_id,enrollment_code,subject,data)
      VALUES ('upgrade-room','upgrade-teacher','UPGRADE1','Science','{}');
    INSERT INTO assessment_results(id,owner_user_id,assessment_id,data)
      VALUES ('upgrade-practice','upgrade-student','upgrade-paper','{}');`, "exam_owner");
  await Promise.all([migrate("unitest_exam_wire", last), migrate("unitest_exam_wire", last)]);
  const upgraded = sql("unitest_exam_wire", `SELECT count(*) FROM schema_migrations;
    SELECT count(*) FROM users WHERE uid IN ('upgrade-student','upgrade-teacher');
    SELECT count(*) FROM auth_credentials WHERE password_hash='synthetic-fixture-hash';
    SELECT count(*) FROM auth_sessions WHERE sid='upgrade-session';
    SELECT count(*) FROM classrooms WHERE id='upgrade-room';
    SELECT count(*) FROM assessment_results WHERE id='upgrade-practice';`).split(/\r?\n/);
  if (upgraded.join(",") !== "8,2,1,1,1,1") throw new Error("Upgrade lost a marker or existing fixture.");
  await migrate("unitest_exam_fresh", last);
  sql("unitest_exam_fresh", "DELETE FROM schema_migrations WHERE version='004_exam_finalization';");
  if (await migrate("unitest_exam_fresh", last, true) === 0) throw new Error("Migration runner accepted a marker gap.");
  sql("unitest_exam_fresh", "INSERT INTO schema_migrations(version) VALUES ('004_exam_finalization');");
  // Force 008 to fail after its first ALTER; its transaction must roll back the column.
  await migrate("unitest_exam_restore", "002_classroom_exams");
  const group = randomUUID(), snapshot = randomUUID(), assignment = randomUUID(), participation = randomUUID();
  sql("unitest_exam_restore", `INSERT INTO users(uid,email,role,data) VALUES
    ('fixture-student','student@example.test','student','{}'),('fixture-teacher','teacher@example.test','teacher','{}');
    INSERT INTO classrooms(id,teacher_id,enrollment_code,subject,data) VALUES ('fixture-room','fixture-teacher','PACKAGE1','Science','{}');
    INSERT INTO exam_disclosure_groups(id,teacher_id,authorization_cap_at) VALUES ('${group}','fixture-teacher',now()+interval '3 days');
    INSERT INTO exam_paper_snapshots(id,group_id,teacher_id,source_paper_id,source_revision,schema_version,content,question_count,max_marks)
      VALUES ('${snapshot}','${group}','fixture-teacher','synthetic-paper',repeat('a',64),1,'{}',1,2);
    INSERT INTO classroom_assignments(id,snapshot_id,teacher_id,publication_key,publication_hash,title,description,instructions,
      available_at,closes_at,duration_seconds) VALUES
      ('${assignment}','${snapshot}','fixture-teacher','${randomUUID()}',repeat('a',64),'Synthetic 002','','',now(),now()+interval '1 hour',600);
    INSERT INTO classroom_assignment_targets(assignment_id,classroom_id,teacher_id) VALUES ('${assignment}','fixture-room','fixture-teacher');
    INSERT INTO exam_participations(id,assignment_id,classroom_id,student_id) VALUES ('${participation}','${assignment}','fixture-room','fixture-student');
    INSERT INTO exam_participation_consents(id,participation_id,enrollment_instance_id,classroom_consent_id,
      exam_consent_policy_version,rules_policy_version,acknowledged_at)
      VALUES ('${randomUUID()}','${participation}','fixture-enrollment','fixture-consent',1,1,now());`, "exam_owner");
  if (await migrate("unitest_exam_restore", "003_exam_attempt_foundations", true) === 0 ||
      sql("unitest_exam_restore", "SELECT count(*) FROM information_schema.columns WHERE table_name='exam_attempts' AND column_name='start_key';") !== "0") {
    throw new Error("Migration 003 did not enforce its empty-table prerequisite atomically.");
  }
  verifyContainer();
  sql("unitest_exam_restore", "DELETE FROM exam_participation_consents WHERE participation_id='" + participation + "';", "exam_owner");
  await migrate("unitest_exam_restore", "007_teacher_exam_oversight");
  sql("unitest_exam_restore", "CREATE TABLE exam_grading_recoveries (sentinel int);", "exam_owner");
  if (await migrate("unitest_exam_restore", last, true) === 0 ||
      sql("unitest_exam_restore", "SELECT count(*) FROM information_schema.columns WHERE table_name='exam_grading_jobs' AND column_name='teacher_retry_cycles';") !== "0") {
    throw new Error("Failed migration did not roll back.");
  }
  verifyContainer();
  const dump = docker(["exec", id, "pg_dump", "-U", "exam_owner", "--no-owner", "--no-privileges", "unitest_exam_wire"]);
  sql("unitest_exam_backup", dump, "exam_owner");
  const restored = sql("unitest_exam_backup", "SELECT count(*) FROM schema_migrations; SELECT id FROM assessment_results WHERE id='upgrade-practice';");
  if (restored.split(/\r?\n/).join(",") !== "8,upgrade-practice") {
    throw new Error("Disposable backup/restore did not preserve the schema and practice fixture.");
  }
  await migrate("unitest_test", first);
  sql("unitest_test", "GRANT USAGE ON SCHEMA public TO legacy_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO legacy_runtime;");
  }
  await migrate("unitest_exam_wire", "009_exam_operator_recovery");
  sql("unitest_exam_wire", `GRANT USAGE ON SCHEMA public TO exam_runtime;
    GRANT SELECT ON schema_migrations, users, classrooms, enrollments, question_papers, assessment_results TO exam_runtime;
    GRANT UPDATE (data) ON users, classrooms, enrollments, question_papers TO exam_runtime;`);
  for (const file of ["publication", "attempts", "finalization", "integrity", "recovery-retakes"]) {
    sql("unitest_exam_wire", readFileSync(new URL(`../db/grant-exam-${file}.sql`, import.meta.url), "utf8").replaceAll(':"runtime_role"', "exam_runtime"));
  }
  for (const file of ["grant-teacher-exam-oversight", "grant-exam-grading-recovery", "grant-exam-operator-recovery"]) {
    sql("unitest_exam_wire", readFileSync(new URL(`../db/${file}.sql`, import.meta.url), "utf8").replaceAll(':"runtime_role"', "exam_runtime"));
  }
  sql("unitest_exam_wire", readFileSync(new URL("../db/grant-exam-worker.sql", import.meta.url), "utf8").replaceAll(':"worker_role"', "exam_worker"));
  const workerBoundaries = sql("unitest_exam_wire", `SELECT
    has_schema_privilege('exam_worker','public','CREATE'),
    pg_has_role('exam_worker','exam_owner','MEMBER'),
    has_any_column_privilege('exam_worker','users','UPDATE'),
    has_table_privilege('exam_worker','auth_sessions','SELECT'),
    has_any_column_privilege('exam_worker','exam_operator_recoveries','UPDATE'),
    has_any_column_privilege('exam_worker','exam_paper_snapshots','UPDATE'),
    has_any_column_privilege('exam_worker','exam_answers','UPDATE'),
    has_table_privilege('exam_worker','exam_answer_attachments','DELETE'),
    has_column_privilege('exam_worker','exam_grading_jobs','lease_token','UPDATE');`);
  if (workerBoundaries !== "f|f|f|f|f|f|f|f|t") throw new Error("Dedicated worker grants exceed their intended scope.");
  const attachmentBoundaries = sql("unitest_exam_wire", `SELECT
    has_table_privilege('exam_runtime','exam_answer_attachments','SELECT'),
    has_any_column_privilege('exam_runtime','exam_answer_attachments','INSERT'),
    has_any_column_privilege('exam_runtime','exam_answer_attachments','UPDATE'),
    has_table_privilege('exam_runtime','exam_answer_attachments','DELETE');`);
  if (attachmentBoundaries !== "t|f|f|f") throw new Error("Examination attachment evidence must be read-only for the app role.");
  if (!process.argv.includes("--browser")) {
    // Legacy wire cases construct pre-existing exam images in this disposable database only.
    sql("unitest_exam_wire", `GRANT INSERT, DELETE ON exam_answer_attachments TO exam_runtime;
      GRANT UPDATE (mime_type, content) ON exam_answer_attachments TO exam_runtime;`);
  }
  sql("unitest_exam_wire", `CREATE SCHEMA fixture_clock;
    CREATE FUNCTION fixture_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql STABLE AS
      'SELECT current_setting(''unitest.fixture_time'')::timestamptz';
    GRANT USAGE ON SCHEMA fixture_clock TO exam_runtime, exam_worker;`);
  console.log(process.argv.includes("--browser")
    ? "Disposable PostgreSQL initialized through migration 009 with dedicated worker grants."
    : "Disposable migrations, concurrent rerun, populated upgrade, gap rejection, 003 prerequisite, rollback and backup/restore verified.");
  const testEnv = { ...env, TEST_DATABASE_URL: url("legacy_runtime", legacy, "unitest_test"),
    UNITEST_EXAM_WIRE_URL: url("exam_runtime", runtime, "unitest_exam_wire"),
    UNITEST_EXAM_WIRE_OWNER_URL: url("exam_owner", owner, "unitest_exam_wire"),
    UNITEST_EXAM_WIRE_WORKER_URL: url("exam_worker", workerPassword, "unitest_exam_wire") };
  if (process.argv.includes("--browser")) {
    sql("unitest_exam_wire", `GRANT SELECT,INSERT,UPDATE,DELETE ON users, auth_credentials, auth_sessions,
      classrooms, enrollments, assessments, assessment_attempts, assessment_results, mastery_profiles,
      revision_plans, question_papers, tutor_conversations, rate_limit_counters, evaluation_locks TO exam_runtime`);
    sql("unitest_exam_wire", `CREATE SCHEMA browser_clock;
      CREATE TABLE browser_clock.offset_state (elapsed interval NOT NULL);
      INSERT INTO browser_clock.offset_state VALUES (interval '0 seconds');
      CREATE FUNCTION browser_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS
        'SELECT pg_catalog.clock_timestamp()+elapsed FROM browser_clock.offset_state';
      GRANT USAGE ON SCHEMA browser_clock TO exam_runtime, exam_worker;
      GRANT SELECT ON browser_clock.offset_state TO exam_runtime, exam_worker;
      ALTER ROLE exam_runtime IN DATABASE unitest_exam_wire SET search_path = browser_clock, pg_catalog, public;
      ALTER ROLE exam_worker IN DATABASE unitest_exam_wire SET search_path = browser_clock, pg_catalog, public;`, "postgres");
    // The owner updates only the fixture clock. Runtime credentials have SELECT access.
    sql("unitest_exam_wire", "GRANT USAGE ON SCHEMA browser_clock TO exam_owner; GRANT SELECT,UPDATE ON browser_clock.offset_state TO exam_owner;");
    try {
      await node(["scripts/verify-exam-browser-db.mjs"], testEnv);
    } catch (error) {
      const log = spawnSync("docker", ["logs", "--tail", "35", id], { encoding: "utf8" });
      for (const line of (log.stdout + log.stderr).split(/\r?\n/)) {
        if (/ERROR:.*(?:permission denied|does not exist|value too long|violates)/.test(line)) console.error(line);
      }
      throw error;
    }
  } else {
    const baseArgs = ["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1", "--testTimeout=90000", "--hookTimeout=90000"];
    if (process.env.UNITEST_WIRE_TEST_FILTER) baseArgs.push("--testNamePattern", process.env.UNITEST_WIRE_TEST_FILTER);
    const files = process.argv.includes("--full") ? [] : ["src/__tests__/exam-postgres-wire.test.ts", "src/__tests__/milestone5.test.ts"];
    await node([...baseArgs, ...files], testEnv);
  }
} finally {
  for (const ws of server?.clients ?? []) ws.terminate();
  for (const socket of sockets) socket.destroy();
  if (server) await new Promise(resolve => server.close(resolve));
  if (id) {
    verifyContainer();
    docker(["rm", "--force", "--volumes", id]);
  }
}
