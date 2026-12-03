#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, neonConfig } from "@neondatabase/serverless";
import WebSocket from "ws";

const migration = readFileSync(new URL("../db/migrations/001_initial_schema.sql", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");
const version = "001_initial_schema";
const typeNames = {
  TEXT: "text",
  TIMESTAMPTZ: "timestamp with time zone",
  JSONB: "jsonb",
  BOOLEAN: "boolean",
  INTEGER: "integer",
  "NUMERIC(5,2)": "numeric(5,2)",
};

function expectedSchema() {
  const columns = new Map();
  const keys = new Set();
  for (const [, table, definition] of migration.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(\n([\s\S]*?)\n\);/g)) {
    for (const line of definition.split("\n").map((value) => value.trim())) {
      const grouped = /^(PRIMARY KEY|UNIQUE) \(([^)]+)\)/.exec(line);
      if (grouped) {
        keys.add([table, grouped[1] === "PRIMARY KEY" ? "p" : "u", grouped[2].replaceAll(" ", "")].join(":"));
        continue;
      }
      const column = /^(\w+) ([A-Z]+(?:\(\d+,\d+\))?)(.*)$/.exec(line);
      if (!column || !typeNames[column[2]]) throw new Error("Unrecognized migration definition.");
      const [, name, type, rest] = column;
      const primary = rest.includes("PRIMARY KEY");
      columns.set(`${table}.${name}`, { type: typeNames[type], required: primary || rest.includes("NOT NULL") });
      if (primary) keys.add(`${table}:p:${name}`);
      const relation = /REFERENCES (\w+)\((\w+)\) ON DELETE CASCADE/.exec(rest);
      if (relation) keys.add(`${table}:f:${name}:${relation[1]}:${relation[2]}`);
    }
  }
  const uniqueIndexes = new Map(Array.from(
    migration.matchAll(/CREATE UNIQUE INDEX IF NOT EXISTS (\w+)\s+ON (\w+) \((\w+\(\w+\))\);/g),
    ([, name, table, expression]) => [name, `${table}:${expression.toLowerCase()}`]
  ));
  if (!columns.has("schema_migrations.version") || !columns.has("evaluation_locks.expires_at")) {
    throw new Error("Migration contract could not be read.");
  }
  return { columns, keys, uniqueIndexes };
}

export async function inspectSchema(client) {
  const expected = expectedSchema();
  const { rows: [server] } = await client.query("SELECT current_setting('server_version_num')::int AS version");
  const { rows: columns } = await client.query(`
    SELECT c.relname || '.' || a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
      a.attnotnull AS required
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = current_schema() AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
  `);
  const actualColumns = new Map(columns.map((column) => [column.name, column]));
  const issues = [];
  for (const [name, column] of expected.columns) {
    const actual = actualColumns.get(name);
    if (actual?.type !== column.type || actual.required !== column.required) {
      issues.push(`Column missing or incompatible: ${name}`);
    }
  }
  if (server?.version < 150000) issues.push("PostgreSQL 15 or newer is required.");

  const { rows: keys } = await client.query(`
    SELECT own.relname AS name, k.contype AS kind,
      (SELECT string_agg(a.attname, ',' ORDER BY item.ord)
       FROM unnest(k.conkey) WITH ORDINALITY item(num, ord)
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = item.num) AS own_columns,
      CASE WHEN k.contype = 'f' AND k.confdeltype = 'c' AND target.relnamespace = own.relnamespace
           THEN target.relname END AS target,
      (SELECT string_agg(a.attname, ',' ORDER BY item.ord)
       FROM unnest(k.confkey) WITH ORDINALITY item(num, ord)
       JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = item.num) AS target_columns
    FROM pg_constraint k JOIN pg_class own ON own.oid = k.conrelid
    JOIN pg_namespace ns ON ns.oid = own.relnamespace
    LEFT JOIN pg_class target ON target.oid = k.confrelid
    WHERE ns.nspname = current_schema() AND k.contype IN ('p', 'u', 'f') AND k.convalidated
  `);
  const actualKeys = new Set(keys.map(({ name, kind, own_columns, target, target_columns }) =>
    [name, kind, own_columns, ...(kind === "f" ? [target, target_columns] : [])].join(":")
  ));
  for (const key of expected.keys) if (!actualKeys.has(key)) issues.push(`Required constraint missing: ${key}`);

  const { rows: indexes } = await client.query(`
    SELECT idx.relname AS name, t.relname || ':' ||
      pg_get_indexdef(idx.oid, 1, true) AS expression
    FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace ns ON ns.oid = t.relnamespace
    WHERE ns.nspname = current_schema() AND i.indisunique AND i.indisvalid
      AND i.indnkeyatts = 1 AND i.indpred IS NULL
  `);
  const actualIndexes = new Map(indexes.map(({ name, expression }) => [name, expression]));
  for (const [name, expression] of expected.uniqueIndexes) {
    if (actualIndexes.get(name) !== expression) issues.push(`Required unique index missing or incompatible: ${name}`);
  }

  const marker = actualColumns.get("schema_migrations.version")?.type === "text"
    ? (await client.query("SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $1) AS present", [version])).rows[0]?.present === true
    : false;
  return { version, marker, issues };
}

async function main() {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!process.argv.includes("--check") || !connectionString) {
    console.error("Select the intended branch explicitly via DATABASE_URL and pass --check.");
    process.exitCode = 1;
    return;
  }
  neonConfig.webSocketConstructor = class extends WebSocket {
    constructor(address) { super(address, { closeTimeout: 500, rejectUnauthorized: true }); }
  };
  neonConfig.useSecureWebSocket = true;
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 4_000 });
  pool.on("error", () => {});
  try {
    const client = await pool.connect();
    let discard = false;
    const timer = setTimeout(() => {
      discard = true;
      void client.end().catch(() => {});
    }, 12_000);
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = 5000; SET LOCAL lock_timeout = 2000");
      const report = await inspectSchema(client);
      console.log(JSON.stringify(report, null, 2));
      if (!report.marker || report.issues.length) process.exitCode = 1;
    } finally {
      if (!discard) await client.query("ROLLBACK").catch(() => { discard = true; });
      clearTimeout(timer);
      client.release(discard);
    }
  } finally {
    await pool.end();
  }
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || "")) {
  main().catch(() => {
    console.error("Schema preflight failed. Verify the selected branch and the role's read access.");
    process.exitCode = 1;
  });
}
