#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = class extends ws {
  constructor(address) {
    super(address, { closeTimeout: 500, rejectUnauthorized: true });
  }
};
neonConfig.useSecureWebSocket = true;

async function main() {
  const connectionString = process.env.DATABASE_URL?.trim();
  const migrations = ["001_initial_schema", "002_classroom_exams", "003_exam_attempt_foundations", "004_exam_finalization", "005_exam_integrity", "006_exam_recovery_retakes", "007_teacher_exam_oversight", "008_exam_grading_recovery", "009_exam_operator_recovery"];
  const throughArgs = process.argv.slice(2).filter(arg => arg.startsWith("--through="));
  const target = throughArgs[0]?.slice("--through=".length) ?? migrations[0];
  const lastMigration = migrations.indexOf(target);
  if (!process.argv.includes("--apply") || !connectionString) {
    console.error("Set DATABASE_URL explicitly for the intended database and pass --apply.");
    process.exitCode = 1;
    return;
  }
  if (throughArgs.length > 1 || lastMigration < 0) {
    console.error(`Choose one supported --through migration: ${migrations.join(", ")}.`);
    process.exitCode = 1;
    return;
  }

  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  pool.on("error", () => {});
  try {
    const client = await pool.connect();
    let discard = false;
    const timer = setTimeout(() => {
      discard = true;
      void client.end().catch(() => {});
    }, 40_000);
    try {
      await client.query("BEGIN; SET LOCAL statement_timeout = 30000; SET LOCAL lock_timeout = 5000");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('unitest-schema-migration', 0))");
      const { rows: [catalog] } = await client.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS present");
      const versions = catalog.present ? (await client.query("SELECT version FROM schema_migrations")).rows : [];
      const applied = new Set(versions.map(row => row.version));
      if (migrations.some((version, index) =>
        applied.has(version) && migrations.slice(0, index).some(required => !applied.has(required)))) {
        throw new Error("Migration history is inconsistent.");
      }
      for (const version of migrations.slice(0, lastMigration + 1)) {
        if (applied.has(version)) continue;
        const sql = readFileSync(new URL(`../db/migrations/${version}.sql`, import.meta.url), "utf8");
        await client.query(sql);
      }
      await client.query("COMMIT");
      console.log(`Database schema confirmed through ${target}.`);
    } catch (error) {
      if (!discard) await client.query("ROLLBACK").catch(() => { discard = true; });
      throw error;
    } finally {
      clearTimeout(timer);
      client.release(discard);
    }
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error("Migration did not confirm completion. Check the selected database's schema_migrations table before retrying.");
  process.exitCode = 1;
});
