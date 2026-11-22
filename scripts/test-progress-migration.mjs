/**
 * Legacy `progress.json` migration, one state at a time.
 *
 * `docs/PERSISTENCE.md` promises two renames: a usable legacy file becomes
 * `progress.json.migrated-<ts>`, a corrupt one becomes
 * `progress.json.corrupt-<ts>`. Only the first happened: `migrateLegacyJson()`
 * swallowed the parse error into `migrated = null` and renamed nothing, so the
 * `-corrupt` copy existed only on the `load()` fallback path (unusable
 * database) — the rare case. A user with a truncated file got an empty panel
 * and no way to tell which file used to hold their data.
 *
 * Asserted here, on the repository itself (isolated temp state dir per case):
 *   - usable JSON   → values imported, renamed `-migrated`, no `-corrupt`
 *   - corrupt JSON  → empty progress, renamed `-corrupt`, original bytes kept,
 *                     no `-migrated`, and the store still works afterwards
 *   - no file       → empty progress, nothing renamed, no crash
 *   - junk-but-valid JSON → renamed `-migrated` (unparseable is the only
 *                     corruption; an empty shell is not)
 *   - a second open of an already-migrated dir renames nothing twice
 *   - `storageInfo().legacyMigration` reports the outcome and the backup path the
 *     panel shows the learner (a rename nobody is told about is a secret kept on
 *     the user's own disk)
 *
 * Skipped (exit 0 with a WARN) when `node:sqlite` is missing, because the
 * migration only runs on the SQLite path; the JSON fallback never migrates.
 *
 * Usage: node scripts/test-progress-migration.mjs
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createProgressRepository } from '../src/host/infrastructure/progress-repository.js'

let checks = 0
function pass(label) {
  checks += 1
  process.stdout.write(`  ok ${label}\n`)
}

try {
  await import('node:sqlite')
} catch {
  process.stdout.write('  WARN node:sqlite unavailable here; migration path cannot run — skipping\n')
  process.exit(0)
}

async function makeStateDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-nce-migration-'))
  return {
    dir,
    progressFile: path.join(dir, 'progress.json'),
    dbFile: path.join(dir, 'nce.sqlite'),
  }
}

function repositoryFor({ dir, progressFile, dbFile }) {
  return createProgressRepository({ stateDir: dir, progressFile, dbFile })
}

async function filesIn(dir) {
  return (await fs.readdir(dir)).sort()
}

function renamedFiles(names, kind) {
  return names.filter((name) => name.startsWith(`progress.json.${kind}-`))
}

// 1. Usable legacy JSON: imported, then renamed `-migrated`.
{
  const state = await makeStateDir()
  const legacy = {
    lessons: { '7': { status: 'done', steps: { words: true, text: true }, updatedAt: 1, lastVisit: 2 } },
    words: { excuse: { starred: true, rightCount: 3, wrongCount: 1 } },
    streak: { lastDay: '2026-11-03', days: 2, totalDays: 2 },
    history: { '2026-11-03': 5 },
  }
  await fs.writeFile(state.progressFile, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8')

  const repository = repositoryFor(state)
  await repository.ensureReady()
  const progress = await repository.load()
  assert.equal(repository.storageMode, 'sqlite', 'migration only runs on the sqlite path')
  assert.equal(progress.lessons['7'].status, 'done', 'lesson status should be imported')
  assert.equal(progress.lessons['7'].steps.words, true, 'lesson steps should be imported')
  assert.equal(progress.words.excuse.starred, true, 'starred words should be imported')
  assert.equal(progress.streak.days, 2, 'streak should be imported')
  assert.equal(progress.history['2026-11-03'], 5, 'daily history should be imported')
  pass('usable legacy JSON is imported (lesson, word, streak, history)')

  const names = await filesIn(state.dir)
  assert.equal(renamedFiles(names, 'migrated').length, 1, `expected one -migrated file, got ${names.join(',')}`)
  assert.equal(renamedFiles(names, 'corrupt').length, 0, `a healthy file must not be called corrupt: ${names.join(',')}`)
  assert.equal(names.includes('progress.json'), false, 'the migrated source should be renamed away')
  pass('usable legacy JSON becomes progress.json.migrated-<ts>, never -corrupt')

  const storage = repository.storageInfo()
  assert.equal(storage.legacyMigration.outcome, 'migrated', 'a usable file is reported as migrated')
  assert.equal(
    storage.legacyMigration.backupFile,
    path.join(state.dir, renamedFiles(names, 'migrated')[0]),
    'the report must name the file that is actually on disk',
  )
  pass('storageInfo() reports the successful migration and its backup path')
  await fs.rm(state.dir, { recursive: true, force: true })
}

// 2. Corrupt legacy JSON: empty progress, file kept as `-corrupt`, store still works.
{
  const state = await makeStateDir()
  const broken = '{\n  "lessons": {\n    "7": { "status": "done"\n'
  await fs.writeFile(state.progressFile, broken, 'utf8')

  const repository = repositoryFor(state)
  await repository.ensureReady()
  const progress = await repository.load()
  assert.equal(repository.storageMode, 'sqlite', 'a corrupt file must not demote storage to json')
  assert.deepEqual(progress.lessons, {}, 'corrupt legacy progress starts empty')
  assert.deepEqual(progress.words, {}, 'corrupt legacy words start empty')
  pass('corrupt legacy JSON starts on empty progress without bricking the panel')

  const names = await filesIn(state.dir)
  const corrupt = renamedFiles(names, 'corrupt')
  assert.equal(corrupt.length, 1, `expected one -corrupt file, got ${names.join(',')}`)
  assert.equal(renamedFiles(names, 'migrated').length, 0, `an unparsable file is not a migration: ${names.join(',')}`)
  assert.equal(names.includes('progress.json'), false, 'the corrupt file must be moved aside, not left in place')
  const kept = await fs.readFile(path.join(state.dir, corrupt[0]), 'utf8')
  assert.equal(kept, broken, 'the corrupt bytes must survive verbatim so the user can recover them')
  pass('corrupt legacy JSON becomes progress.json.corrupt-<ts> with its bytes intact')

  const storage = repository.storageInfo()
  assert.equal(storage.legacyMigration.outcome, 'corrupt', 'the panel must be able to say the old file was unreadable')
  assert.equal(
    storage.legacyMigration.backupFile,
    path.join(state.dir, corrupt[0]),
    'the notice must name the backup file, not just claim one exists',
  )
  assert.equal(
    await fs.readFile(storage.legacyMigration.backupFile, 'utf8'),
    broken,
    'the reported path must be readable and hold the original bytes',
  )
  pass('storageInfo() names the corrupt backup, and that path really holds the old bytes')

  // The panel keeps working: a grade written after the corrupt start must persist.
  await repository.save({ ...progress, streak: { lastDay: '2026-11-04', days: 1, totalDays: 1 } })
  const reopened = repositoryFor(state)
  await reopened.ensureReady()
  const after = await reopened.load()
  assert.equal(after.streak.days, 1, 'saving after a corrupt migration must persist')
  const namesAfter = await filesIn(state.dir)
  assert.equal(renamedFiles(namesAfter, 'corrupt').length, 1, `reopening must not rename again: ${namesAfter.join(',')}`)
  pass('a corrupt start is written over normally and is never renamed twice')
  await fs.rm(state.dir, { recursive: true, force: true })
}

// 3. No legacy file at all: nothing to rename, nothing to say.
{
  const state = await makeStateDir()
  const repository = repositoryFor(state)
  await repository.ensureReady()
  const progress = await repository.load()
  assert.deepEqual(progress.lessons, {}, 'a fresh profile starts empty')
  const names = await filesIn(state.dir)
  assert.equal(renamedFiles(names, 'migrated').length, 0, `no legacy file, no -migrated copy: ${names.join(',')}`)
  assert.equal(renamedFiles(names, 'corrupt').length, 0, `a missing file is not a corrupt file: ${names.join(',')}`)
  pass('a missing legacy file renames nothing (ENOENT is not corruption)')

  const storage = repository.storageInfo()
  assert.equal(storage.legacyMigration.outcome, 'none', 'a fresh profile must not raise a "your file was corrupt" notice')
  assert.equal(storage.legacyMigration.backupFile, null, 'no file, no backup path')
  pass('a fresh profile reports no migration (so no notice is shown)')
  await fs.rm(state.dir, { recursive: true, force: true })
}

// 4. Parseable but shapeless JSON is a migration, not a corruption.
{
  const state = await makeStateDir()
  await fs.writeFile(state.progressFile, '42\n', 'utf8')
  const repository = repositoryFor(state)
  await repository.ensureReady()
  const progress = await repository.load()
  assert.deepEqual(progress.lessons, {}, 'shapeless JSON normalises to empty progress')
  const names = await filesIn(state.dir)
  assert.equal(renamedFiles(names, 'migrated').length, 1, `shapeless JSON should be migrated aside: ${names.join(',')}`)
  assert.equal(renamedFiles(names, 'corrupt').length, 0, `only unparsable files are corrupt: ${names.join(',')}`)
  pass('parseable-but-shapeless JSON counts as migrated, not corrupt')

  assert.equal(
    repository.storageInfo().legacyMigration.outcome,
    'migrated',
    'shapeless JSON migrated successfully, so the user must not be told it was corrupt',
  )
  pass('only unparsable JSON produces the corrupt notice')
  await fs.rm(state.dir, { recursive: true, force: true })
}

process.stdout.write(`\nprogress migration: ${checks} checks passed\n`)
