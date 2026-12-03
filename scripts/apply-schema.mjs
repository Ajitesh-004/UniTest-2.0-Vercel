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
  if (!process.argv.includes("--apply") || !connectionString) {
    console.error("Set DATABASE_URL explicitly for the intended database and pass --apply to run migration 001.");
    process.exitCode = 1;
    return;
  }

  const sql = readFileSync(new URL("../db/migrations/001_initial_schema.sql", import.meta.url), "utf8");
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
      await client.query(sql);
      await client.query("COMMIT");
      console.log("Applied schema version 001_initial_schema.");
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
  console.error("Migration 001 did not confirm completion. Check the selected database's schema_migrations table before retrying.");
  process.exitCode = 1;
});
