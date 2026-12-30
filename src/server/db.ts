import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

// Append only: each entry runs once, and PRAGMA user_version records how far we got.
export const MIGRATIONS = [`
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE members (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, colour TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('adult','child','guest')), pin_hash TEXT, sort INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  label TEXT NOT NULL, created_at TEXT NOT NULL, last_seen TEXT NOT NULL
) STRICT;
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  label TEXT NOT NULL, last_used TEXT
) STRICT;

CREATE TABLE google_accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, refresh_token TEXT NOT NULL, last_error TEXT) STRICT;
CREATE TABLE calendars (
  id TEXT PRIMARY KEY, account_id TEXT REFERENCES google_accounts(id) ON DELETE CASCADE, google_id TEXT,
  name TEXT NOT NULL, member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'family', adults_only INTEGER NOT NULL DEFAULT 0,
  writable INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
  sync_token TEXT, synced_at TEXT, full_synced_at TEXT, last_error TEXT,
  UNIQUE (account_id, google_id)
) STRICT;
CREATE TABLE events (
  id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  google_id TEXT, series_id TEXT, title TEXT NOT NULL, location TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  all_day INTEGER NOT NULL, start TEXT NOT NULL, "end" TEXT NOT NULL,
  repeat TEXT, skipped TEXT NOT NULL DEFAULT '[]',
  UNIQUE (calendar_id, google_id)
) STRICT;
CREATE INDEX events_range ON events (start, "end");

CREATE TABLE stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE shopping_items (
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE, name TEXT NOT NULL,
  qty TEXT NOT NULL DEFAULT '', aisle TEXT NOT NULL, checked_at TEXT, created_at TEXT NOT NULL,
  added_by TEXT REFERENCES members(id) ON DELETE SET NULL
) STRICT;
CREATE TABLE shopping_history (
  name_key TEXT PRIMARY KEY, name TEXT NOT NULL, aisle TEXT NOT NULL,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE, times INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
  assignee_id TEXT REFERENCES members(id) ON DELETE SET NULL, due TEXT, priority INTEGER NOT NULL DEFAULT 0,
  done_at TEXT, done_by TEXT REFERENCES members(id) ON DELETE SET NULL, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE subtasks (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL
) STRICT;
CREATE TABLE chores (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, freq TEXT NOT NULL, interval INTEGER NOT NULL CHECK (interval > 0),
  anchor TEXT NOT NULL, next_due TEXT NOT NULL, rotation TEXT NOT NULL DEFAULT '[]', turn INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE chore_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chore_id TEXT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
  done_at TEXT NOT NULL, done_by TEXT REFERENCES members(id) ON DELETE SET NULL,
  prev_due TEXT NOT NULL, prev_turn INTEGER NOT NULL
) STRICT;

CREATE TABLE notes (
  id TEXT PRIMARY KEY, body TEXT NOT NULL, adults_only INTEGER NOT NULL DEFAULT 0, expires_on TEXT,
  created_by TEXT REFERENCES members(id) ON DELETE SET NULL, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE countdowns (id TEXT PRIMARY KEY, title TEXT NOT NULL, date TEXT NOT NULL, yearly INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE dinners (date TEXT PRIMARY KEY, title TEXT NOT NULL, prep TEXT NOT NULL DEFAULT '', recipe_url TEXT NOT NULL DEFAULT '') STRICT;
`, `
-- Whose event it is, for events kept in the hub. Google events belong to whoever owns the calendar.
ALTER TABLE events ADD COLUMN member_id TEXT REFERENCES members(id) ON DELETE SET NULL;
`, `
-- Ingredients are kept as one line each.
CREATE TABLE recipes (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', ingredients TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '', prep TEXT NOT NULL DEFAULT ''
) STRICT;
ALTER TABLE dinners ADD COLUMN recipe_id TEXT REFERENCES recipes(id) ON DELETE SET NULL;
ALTER TABLE dinners ADD COLUMN shopped INTEGER NOT NULL DEFAULT 0;
`, `
CREATE TABLE medicines (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, ingredient TEXT NOT NULL DEFAULT '', dose TEXT NOT NULL DEFAULT '',
  gap_hours REAL, max_per_day INTEGER, tracked INTEGER NOT NULL DEFAULT 1, stock TEXT NOT NULL DEFAULT 'in', expires_on TEXT, notes TEXT NOT NULL DEFAULT ''
) STRICT;
-- Each dose keeps the name and limits it was given under, so the log stands on its own.
CREATE TABLE doses (
  id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  medicine_id TEXT REFERENCES medicines(id) ON DELETE SET NULL, name TEXT NOT NULL, ingredient TEXT NOT NULL, dose TEXT NOT NULL,
  at TEXT NOT NULL, given_by TEXT REFERENCES members(id) ON DELETE SET NULL, gap_hours REAL, max_per_day INTEGER
) STRICT;
CREATE INDEX doses_at ON doses (at);
`, `
-- A dose now lists each ingredient on its own line. Without an ingredient it holds the medicine's name, which stays whole.
UPDATE doses SET ingredient = replace(replace(replace(replace(ingredient, ' and ', char(10)), ', ', char(10)), ' + ', char(10)), ' & ', char(10))
  WHERE ingredient <> lower(name);
ALTER TABLE doses RENAME COLUMN ingredient TO ingredients;
`, `
CREATE TABLE pantry (id TEXT PRIMARY KEY, name TEXT NOT NULL, place TEXT NOT NULL, stock TEXT NOT NULL DEFAULT 'in') STRICT;
ALTER TABLE recipes ADD COLUMN minutes INTEGER;
`, `
-- Changes already applied, with the answer given, so a device can safely send one again.
CREATE TABLE changes (id TEXT PRIMARY KEY, member_id TEXT, reply TEXT NOT NULL, at TEXT NOT NULL) STRICT;
`, `
-- Settings of a wall display, as JSON. Empty on ordinary devices.
ALTER TABLE sessions ADD COLUMN display TEXT;
`, `
-- For signing in with Cloudflare Access: whose email it is, and which email a device signed in with.
ALTER TABLE members ADD COLUMN email TEXT;
CREATE UNIQUE INDEX members_email ON members (email) WHERE email IS NOT NULL;
ALTER TABLE sessions ADD COLUMN email TEXT;
-- Signed out from elsewhere. Kept, so that Cloudflare does not sign the device straight back in.
ALTER TABLE sessions ADD COLUMN ended INTEGER NOT NULL DEFAULT 0;
`]

export type Row = Record<string, any>

export class Db {
  readonly raw: DatabaseSync

  constructor(path: string) {
    this.raw = new DatabaseSync(path)
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;')
    const version = this.get('PRAGMA user_version')!.user_version as number
    MIGRATIONS.slice(version).forEach((sql, i) =>
      this.tx(() => this.raw.exec(`${sql}; PRAGMA user_version = ${version + i + 1};`)))
  }

  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] { return this.raw.prepare(sql).all(...params) as T[] }
  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined { return this.raw.prepare(sql).get(...params) as T | undefined }
  /** Returns the number of rows changed. */
  run(sql: string, ...params: SQLInputValue[]): number { return Number(this.raw.prepare(sql).run(...params).changes) }

  /** Column names come from our own code, never from a request. */
  insert(table: string, row: Record<string, SQLInputValue>): void {
    const keys = Object.keys(row)
    this.run(`INSERT INTO ${table} (${keys.map((k) => `"${k}"`)}) VALUES (${keys.map(() => '?')})`, ...Object.values(row))
  }
  /** Updates the defined columns of one row; false when there is no such row. */
  update(table: string, id: string, row: Record<string, SQLInputValue | undefined>): boolean {
    const set = Object.entries(row).filter((e): e is [string, SQLInputValue] => e[1] !== undefined)
    if (!set.length) return !!this.get(`SELECT 1 FROM ${table} WHERE id = ?`, id)
    return this.run(`UPDATE ${table} SET ${set.map(([k]) => `"${k}" = ?`)} WHERE id = ?`, ...set.map(([, v]) => v), id) > 0
  }

  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.raw.exec('COMMIT')
      return result
    } catch (error) {
      this.raw.exec('ROLLBACK')
      throw error
    }
  }

  setting(key: string): string | null { return this.get('SELECT value FROM settings WHERE key = ?', key)?.value ?? null }
  setSetting(key: string, value: string | null): void {
    if (value === null) this.run('DELETE FROM settings WHERE key = ?', key)
    else this.run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
  }
}

export const newId = (): string => randomUUID()
export const flag = (v: boolean | undefined) => (v === undefined ? undefined : v ? 1 : 0)
