import { mkdir } from "node:fs/promises";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { digest } from "./config.js";
import type { Config } from "./config.js";

// Identical SQL in embedded PostgreSQL and managed PostgreSQL. A locked row
// serializes a store's fixture updates, approval consumption and audit entry.
type Db = { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> };
export class Tx {
  constructor(
    private db: Db,
    private mode: string,
  ) {}
  async state<T>(store: string, seed: () => T): Promise<T> {
    const params = [this.mode, store];
    let result = await this.db.query(
      "select body from mcp_store where mode=$1 and store_id=$2 for update",
      params,
    );
    if (!result.rows[0]) {
      await this.db.query(
        "insert into mcp_store(mode,store_id,body) values ($1,$2,$3) on conflict do nothing",
        [...params, JSON.stringify(seed())],
      );
      result = await this.db.query(
        "select body from mcp_store where mode=$1 and store_id=$2 for update",
        params,
      );
    }
    return result.rows[0].body as T;
  }
  async save(store: string, state: unknown) {
    await this.db.query(
      "update mcp_store set body=$3,updated_at=now() where mode=$1 and store_id=$2",
      [this.mode, store, JSON.stringify(state)],
    );
  }
  async put(kind: string, key: string, data: unknown, ttl: number) {
    await this.db.query(
      "insert into mcp_auth (mode,kind,hash,body,expires_at) values ($1,$2,$3,$4,$5)",
      [
        this.mode,
        kind,
        digest(key),
        JSON.stringify(data),
        new Date(Date.now() + ttl).toISOString(),
      ],
    );
  }
  async get<T>(
    kind: string,
    key: string,
    consume = false,
  ): Promise<T | undefined> {
    const where = " where mode=$1 and kind=$2 and hash=$3 and expires_at>now()";
    const sql = consume
      ? "delete from mcp_auth" + where + " returning body"
      : "select body from mcp_auth" + where;
    return (await this.db.query(sql, [this.mode, kind, digest(key)])).rows[0]
      ?.body;
  }
  async purge() {
    await this.db.query("delete from mcp_auth where expires_at<=now()");
  }
}
export async function openDb(cfg: Config) {
  const pg = cfg.database
    ? new Pool({
        connectionString: cfg.database,
        max: 10,
        connectionTimeoutMillis: 5000,
        statement_timeout: 15000,
      })
    : null;
  if (!pg && cfg.dir !== "memory://") await mkdir(cfg.dir, { recursive: true });
  const lite = pg ? null : new PGlite(cfg.dir);
  async function run<T>(f: (tx: Tx) => Promise<T>): Promise<T> {
    if (lite) return lite.transaction(async (tx) => f(new Tx(tx, cfg.mode)));
    const client = await pg!.connect();
    try {
      await client.query("begin");
      const v = await f(new Tx(client, cfg.mode));
      await client.query("commit");
      return v;
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  }
  const client: Db = pg ?? lite!;
  for (const sql of [
    "create table if not exists mcp_store(mode text not null, store_id text not null, body jsonb not null, updated_at timestamptz default now(), primary key(mode,store_id))",
    "create table if not exists mcp_auth(mode text not null, kind text not null, hash text not null, body jsonb not null, expires_at timestamptz not null, primary key(mode,kind,hash))",
    "create index if not exists mcp_auth_expiry on mcp_auth(expires_at)",
  ])
    await client.query(sql);
  await run((tx) => tx.purge());
  const timer = setInterval(
    () =>
      void run((tx) => tx.purge()).catch(() =>
        console.error("Credential cleanup failed"),
      ),
    600000,
  ).unref();
  return {
    run,
    async ping() {
      await client.query("select 1 from mcp_store limit 1");
    },
    async close() {
      clearInterval(timer);
      if (lite) await lite.close();
      if (pg) await pg.end();
    },
  };
}
export type Database = Awaited<ReturnType<typeof openDb>>;
