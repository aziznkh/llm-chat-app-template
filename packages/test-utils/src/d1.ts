/**
 * A D1-shaped adapter over `node:sqlite`, for tests.
 *
 * Workers tests could run under workerd via `@cloudflare/vitest-pool-workers`,
 * which is more faithful; this runs the *real* migration SQL against real
 * SQLite with no binary download and no workerd startup, which keeps the whole
 * suite in the low hundreds of milliseconds. It implements exactly the D1
 * surface this codebase uses — prepare/bind/run/all/first/batch/exec — so any
 * call outside that surface fails loudly rather than quietly diverging.
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// Loaded through `require` rather than a static import: Vite's resolver, which
// vitest runs on, does not yet know `node:sqlite` is a builtin and tries to
// resolve it from disk. A runtime require sidesteps that without pulling in a
// native dependency.
const { DatabaseSync: SqliteDatabase } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => DatabaseSync;
};

type Bindings = readonly unknown[];

interface RunMeta {
  changes: number;
  last_row_id: number;
  duration: number;
}

function meta(changes = 0, lastRowId = 0): RunMeta {
  return { changes, last_row_id: lastRowId, duration: 0 };
}

class ShimStatement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly bindings: Bindings = [],
  ) {}

  /** D1's `bind` returns a new statement rather than mutating this one. */
  bind(...values: unknown[]): ShimStatement {
    return new ShimStatement(this.db, this.sql, values);
  }

  private compile(): StatementSync {
    return this.db.prepare(this.sql);
  }

  private args(): unknown[] {
    // node:sqlite rejects `undefined` and booleans; D1 accepts null/number/
    // string/ArrayBuffer, so normalize the few types that actually show up.
    return this.bindings.map((value) => {
      if (value === undefined) return null;
      if (typeof value === 'boolean') return value ? 1 : 0;
      return value;
    });
  }

  run(): Promise<{ success: true; results: never[]; meta: RunMeta }> {
    const result = this.compile().run(...(this.args() as never[]));
    return Promise.resolve({
      success: true,
      results: [],
      meta: meta(Number(result.changes), Number(result.lastInsertRowid)),
    });
  }

  all<T>(): Promise<{ success: true; results: T[]; meta: RunMeta }> {
    const rows = this.compile().all(...(this.args() as never[])) as T[];
    // node:sqlite hands back null-prototype objects; spread them so tests can
    // use ordinary object matchers on the results.
    return Promise.resolve({ success: true, results: rows.map((row) => ({ ...row })), meta: meta() });
  }

  first<T>(column?: string): Promise<T | null> {
    const row = this.compile().get(...(this.args() as never[])) as Record<string, unknown> | undefined;
    if (row === undefined) return Promise.resolve(null);
    if (column) return Promise.resolve((row[column] ?? null) as T);
    return Promise.resolve({ ...row } as T);
  }

  raw(): Promise<unknown[][]> {
    const rows = this.compile().all(...(this.args() as never[])) as Record<string, unknown>[];
    return Promise.resolve(rows.map((row) => Object.values(row)));
  }
}

class ShimDatabase {
  constructor(private readonly db: DatabaseSync) {}

  prepare(sql: string): ShimStatement {
    return new ShimStatement(this.db, sql);
  }

  async batch<T = unknown>(statements: ShimStatement[]): Promise<T[]> {
    // D1 runs a batch as one implicit transaction; mirror that so a failing
    // statement rolls the whole batch back the way production would.
    this.db.exec('BEGIN');
    try {
      const results: unknown[] = [];
      for (const statement of statements) results.push(await statement.run());
      this.db.exec('COMMIT');
      return results as T[];
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  exec(sql: string): Promise<{ count: number; duration: number }> {
    this.db.exec(sql);
    return Promise.resolve({ count: 0, duration: 0 });
  }

  dump(): Promise<ArrayBuffer> {
    throw new Error('dump() is not supported by the test D1 shim');
  }

  withSession(): never {
    throw new Error('withSession() is not supported by the test D1 shim');
  }
}

export interface TestDatabase {
  /** Pass this where a `D1Database` binding is expected. */
  d1: D1Database;
  /** Escape hatch for direct assertions against stored rows. */
  raw: DatabaseSync;
  close(): void;
}

/**
 * Build an in-memory database with every migration in `migrationsDir` applied,
 * in filename order — the same order `wrangler d1 migrations apply` uses.
 */
export function createTestD1(migrationsDir: string): TestDatabase {
  const db = new SqliteDatabase(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');

  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
  }

  return {
    d1: new ShimDatabase(db) as unknown as D1Database,
    raw: db,
    close: () => db.close(),
  };
}
