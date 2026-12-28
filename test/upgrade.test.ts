import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Db, MIGRATIONS } from '../src/server/db.ts'

test('doses recorded before several ingredients were supported are kept and split', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'family-dash-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const path = join(dir, 'old.db')
  const old = new DatabaseSync(path)
  old.exec(`${MIGRATIONS.slice(0, 4).join(';')}; PRAGMA user_version = 4;
    INSERT INTO members (id, name, colour, role) VALUES ('m', 'Alex', '#d6453d', 'adult');
    INSERT INTO doses (id, member_id, name, ingredient, dose, at) VALUES
      ('1', 'm', 'Lemon drink', 'paracetamol and caffeine', '1', '2027-01-01'), ('2', 'm', 'Cold & Flu', 'cold & flu', '1', '2027-01-02');`)
  old.close()
  const db = new Db(path)
  t.after(() => db.raw.close())
  assert.deepEqual(db.all('SELECT ingredients FROM doses ORDER BY id').map((r) => r.ingredients), ['paracetamol\ncaffeine', 'cold & flu'])
})
