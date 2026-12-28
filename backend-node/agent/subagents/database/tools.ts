import knexLib, { type Knex } from 'knex';
import { resolveInWorkspace } from '../../tools';

interface DbSession {
  knex: Knex;
  client: string;
}

const sessions = new Map<string, DbSession>();

function errText(e: unknown): string {
  if (e instanceof Error) {
    if (e.message) return e.message;
    // A connection failure (wrong host/port) surfaces as an AggregateError
    // with an EMPTY top-level .message -- verified live -- the real detail
    // is in .errors (one per resolved address tried) and/or .code.
    const err = e as { errors?: unknown[]; code?: string };
    if (Array.isArray(err.errors) && err.errors.length > 0) {
      return err.errors.map((x) => (x instanceof Error ? x.message : String(x))).join('; ');
    }
    if (err.code) return `${e.name || 'Error'} (${err.code})`;
    return e.name || String(e);
  }
  return String(e);
}

function normalizeDriver(driver: string): string {
  const d = driver.trim().toLowerCase();
  if (d === 'postgres' || d === 'postgresql' || d === 'pg') return 'pg';
  if (d === 'mysql' || d === 'mysql2' || d === 'mariadb') return 'mysql2';
  if (d === 'mssql' || d === 'sqlserver' || d === 'sql-server') return 'mssql';
  if (d === 'sqlite' || d === 'sqlite3' || d === 'better-sqlite3') return 'better-sqlite3';
  return '';
}

function buildKnexConfig(client: string, args: Record<string, unknown>, workspaceDir: string): Knex.Config {
  const connStr = typeof args.connection_string === 'string' && args.connection_string.trim() ? args.connection_string.trim() : undefined;

  if (client === 'better-sqlite3') {
    const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : connStr;
    if (!file) throw new Error('sqlite requires "file" (a path to a .sqlite/.db file, or ":memory:").');
    const filename = file === ':memory:' ? file : resolveInWorkspace(workspaceDir, file, 'database');
    return { client, connection: { filename }, useNullAsDefault: true, pool: { min: 0, max: 5 } };
  }

  if (connStr) {
    return { client, connection: connStr, pool: { min: 0, max: 5 } };
  }

  const host = typeof args.host === 'string' && args.host.trim() ? args.host.trim() : 'localhost';
  const port = typeof args.port === 'number' ? args.port : undefined;
  const user = typeof args.user === 'string' ? args.user : undefined;
  const password = typeof args.password === 'string' ? args.password : undefined;
  const database = typeof args.database === 'string' ? args.database : undefined;
  if (!database) throw new Error('database is required (unless connection_string is given).');

  if (client === 'mssql') {
    return {
      client,
      connection: {
        server: host,
        port: port ?? 1433,
        user,
        password,
        database,
        options: { trustServerCertificate: true, encrypt: false }
      },
      pool: { min: 0, max: 5 }
    };
  }
  return {
    client,
    connection: { host, port: port ?? (client === 'pg' ? 5432 : 3306), user, password, database },
    pool: { min: 0, max: 5 }
  };
}

async function toolConnect(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawDriver = typeof args.driver === 'string' ? args.driver : '';
  const client = normalizeDriver(rawDriver);
  if (!client) return `Refused: unknown driver "${rawDriver}" -- use "postgres", "mysql", "mssql", or "sqlite".`;
  const alias = typeof args.alias === 'string' && args.alias.trim() ? args.alias.trim() : 'default';

  let config: Knex.Config;
  try {
    config = buildKnexConfig(client, args, workspaceDir);
  } catch (e) {
    return `Refused: ${errText(e)}`;
  }

  const knex = knexLib(config);
  try {
    await knex.raw(client === 'mssql' ? 'SELECT 1 AS ok' : 'SELECT 1');
  } catch (e) {
    await knex.destroy().catch(() => {});
    return `Error: connection failed -- ${errText(e)}`;
  }

  const existing = sessions.get(alias);
  if (existing) await existing.knex.destroy().catch(() => {});
  sessions.set(alias, { knex, client });
  return `Connected (alias "${alias}", driver ${client}). Use this alias with db_query/db_list_tables/db_describe_table.`;
}

async function toolListConnections(): Promise<string> {
  if (sessions.size === 0) return 'No active database connections.';
  return Array.from(sessions.entries())
    .map(([alias, s]) => `- ${alias} (${s.client})`)
    .join('\n');
}

async function toolDisconnect(args: Record<string, unknown>): Promise<string> {
  const alias = typeof args.alias === 'string' && args.alias.trim() ? args.alias.trim() : 'default';
  const s = sessions.get(alias);
  if (!s) return `Refused: no active connection with alias "${alias}".`;
  await s.knex.destroy().catch(() => {});
  sessions.delete(alias);
  return `Disconnected "${alias}".`;
}

function getSession(args: Record<string, unknown>): { session: DbSession; alias: string } | string {
  const alias = typeof args.alias === 'string' && args.alias.trim() ? args.alias.trim() : 'default';
  const session = sessions.get(alias);
  if (!session) {
    return sessions.size === 0
      ? `Refused: no active database connection -- call db_connect first.`
      : `Refused: no connection with alias "${alias}". Active: ${Array.from(sessions.keys()).join(', ')}.`;
  }
  return { session, alias };
}

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number | null;
  isSelect: boolean;
}

function normalizeRawResult(client: string, raw: unknown, sql: string): QueryResult {
  const isSelect = /^\s*(SELECT|SHOW|PRAGMA|EXPLAIN|WITH|DESCRIBE)\b/i.test(sql);
  if (client === 'pg') {
    const r = raw as { rows?: Record<string, unknown>[]; rowCount?: number };
    return { rows: r.rows ?? [], rowCount: r.rowCount ?? null, isSelect };
  }
  if (client === 'mysql2') {
    const arr = raw as [unknown, unknown];
    const first = arr?.[0];
    if (Array.isArray(first)) return { rows: first as Record<string, unknown>[], rowCount: first.length, isSelect: true };
    const info = (first ?? {}) as { affectedRows?: number };
    return { rows: [], rowCount: info.affectedRows ?? null, isSelect: false };
  }
  if (client === 'better-sqlite3') {
    if (Array.isArray(raw)) return { rows: raw as Record<string, unknown>[], rowCount: raw.length, isSelect: true };
    const info = (raw ?? {}) as { changes?: number };
    return { rows: [], rowCount: info.changes ?? null, isSelect: false };
  }
  if (client === 'mssql') {
    // Verified live: Knex's mssql .raw() returns a plain array of rows for a
    // SELECT, and an EMPTY array for anything else -- no rowsAffected/
    // recordset wrapper actually comes through this path (unlike the raw
    // `mssql` package's own documented shape), and no affected-row count is
    // available at all for a non-SELECT statement.
    if (Array.isArray(raw) && (raw.length > 0 || isSelect)) {
      return { rows: raw as Record<string, unknown>[], rowCount: raw.length, isSelect: true };
    }
    return { rows: [], rowCount: null, isSelect: false };
  }
  return { rows: [], rowCount: null, isSelect };
}

function formatRows(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '(0 rows)';
  const MAX = 200;
  const shown = rows.slice(0, MAX);
  const text = shown.map((r) => JSON.stringify(r)).join('\n');
  const suffix = rows.length > MAX ? `\n[...${rows.length - MAX} more row(s) not shown -- narrow the query]` : '';
  return text + suffix;
}

async function toolQuery(args: Record<string, unknown>): Promise<string> {
  const sql = typeof args.sql === 'string' ? args.sql.trim() : '';
  if (!sql) return 'Refused: sql is empty.';
  const resolved = getSession(args);
  if (typeof resolved === 'string') return resolved;
  const { session } = resolved;
  const params = Array.isArray(args.params) ? args.params : undefined;
  let raw: unknown;
  try {
    raw = params ? await session.knex.raw(sql, params) : await session.knex.raw(sql);
  } catch (e) {
    return `Error: query failed -- ${errText(e)}`;
  }
  const result = normalizeRawResult(session.client, raw, sql);
  if (result.isSelect) {
    return `${result.rows.length} row(s):\n${formatRows(result.rows)}`;
  }
  return `Statement executed. Rows affected: ${result.rowCount ?? 'unknown'}.`;
}

async function toolListTables(args: Record<string, unknown>): Promise<string> {
  const resolved = getSession(args);
  if (typeof resolved === 'string') return resolved;
  const { session } = resolved;
  const schema = typeof args.schema === 'string' && args.schema.trim() ? args.schema.trim() : undefined;
  let sql: string;
  if (session.client === 'pg') {
    sql = `SELECT table_name FROM information_schema.tables WHERE table_schema = '${schema ?? 'public'}' ORDER BY table_name`;
  } else if (session.client === 'mysql2') {
    sql = 'SHOW TABLES';
  } else if (session.client === 'mssql') {
    sql = `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = '${schema ?? 'dbo'}' ORDER BY TABLE_NAME`;
  } else {
    sql = "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";
  }
  let raw: unknown;
  try {
    raw = await session.knex.raw(sql);
  } catch (e) {
    return `Error: could not list tables -- ${errText(e)}`;
  }
  const result = normalizeRawResult(session.client, raw, sql);
  const names = result.rows.map((r) => String(Object.values(r)[0]));
  return names.length === 0 ? '(no tables found)' : names.join('\n');
}

async function toolDescribeTable(args: Record<string, unknown>): Promise<string> {
  const table = typeof args.table === 'string' ? args.table.trim() : '';
  if (!table) return 'Refused: table is empty.';
  const resolved = getSession(args);
  if (typeof resolved === 'string') return resolved;
  const { session } = resolved;
  const schema = typeof args.schema === 'string' && args.schema.trim() ? args.schema.trim() : undefined;
  let sql: string;
  if (session.client === 'pg') {
    sql = `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = '${table}' AND table_schema = '${schema ?? 'public'}' ORDER BY ordinal_position`;
  } else if (session.client === 'mysql2') {
    sql = `DESCRIBE \`${table}\``;
  } else if (session.client === 'mssql') {
    sql = `SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = '${table}' AND TABLE_SCHEMA = '${schema ?? 'dbo'}' ORDER BY ORDINAL_POSITION`;
  } else {
    sql = `PRAGMA table_info(${table})`;
  }
  let raw: unknown;
  try {
    raw = await session.knex.raw(sql);
  } catch (e) {
    return `Error: could not describe table -- ${errText(e)}`;
  }
  const result = normalizeRawResult(session.client, raw, sql);
  if (result.rows.length === 0) return `Error: table "${table}" not found (or has no columns).`;
  return formatRows(result.rows);
}

export async function runDatabaseAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'db_connect':
        return await toolConnect(args, workspaceDir);
      case 'db_list_connections':
        return await toolListConnections();
      case 'db_disconnect':
        return await toolDisconnect(args);
      case 'db_query':
        return await toolQuery(args);
      case 'db_list_tables':
        return await toolListTables(args);
      case 'db_describe_table':
        return await toolDescribeTable(args);
      default:
        return `Refused: unknown database tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${errText(e)}`;
  }
}

export async function closeAllDbSessions(): Promise<void> {
  for (const [, s] of sessions) {
    await s.knex.destroy().catch(() => {});
  }
  sessions.clear();
}
