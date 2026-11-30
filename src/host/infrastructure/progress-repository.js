/**
 * Progress persistence: SQLite via `node:sqlite`, with the legacy JSON file as
 * fallback (and one-time migration source / mirror).
 *
 * The DB is opened lazily on first access; a missing `node:sqlite` (older
 * Electron) or an unusable database silently keeps the JSON store. A corrupt
 * JSON file is renamed aside so it can never brick the panel.
 *
 * @module host/infrastructure/progress-repository
 */

import { promises as fs, statSync } from 'node:fs'
import { safeJson, readJsonFile, writeAtomic } from './fs-utils.js'
import { emptyProgress, normalizeProgress } from '../domain/progress.js'

const DB_SCHEMA_VERSION = 1
const DB_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS lessons (
    lesson_id INTEGER PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'learning',
    steps_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL DEFAULT 0,
    last_visit INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS words (
    word_key TEXT PRIMARY KEY,
    starred INTEGER NOT NULL DEFAULT 0,
    right_count INTEGER NOT NULL DEFAULT 0,
    wrong_count INTEGER NOT NULL DEFAULT 0,
    srs_json TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS videos (lesson_id INTEGER PRIMARY KEY, url TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS daily_history (day TEXT PRIMARY KEY, reviews INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS streak (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    last_day TEXT NOT NULL DEFAULT '',
    days INTEGER NOT NULL DEFAULT 0,
    total_days INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS translation_cards (
    key TEXT PRIMARY KEY,
    record_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    source TEXT NOT NULL,
    translation TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    examples_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT '',
    added_at TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    word_key TEXT NOT NULL,
    grade TEXT NOT NULL,
    created_at TEXT NOT NULL,
    due_before TEXT,
    due_after TEXT
  );
`

function readProgressDb(database) {
  const progress = emptyProgress()
  for (const row of database.prepare('SELECT lesson_id, status, steps_json, updated_at, last_visit FROM lessons').all()) {
    progress.lessons[String(row.lesson_id)] = {
      status: row.status === 'done' ? 'done' : 'learning',
      steps: safeJson(row.steps_json, {}),
      updatedAt: Number(row.updated_at) || 0,
      lastVisit: Number(row.last_visit) || 0,
    }
  }
  for (const row of database.prepare('SELECT word_key, starred, right_count, wrong_count, srs_json FROM words').all()) {
    const entry = {}
    if (Number(row.starred) === 1) entry.starred = true
    if (typeof row.srs_json === 'string' && row.srs_json !== '') {
      const srs = safeJson(row.srs_json, null)
      if (srs !== null && typeof srs === 'object') entry.srs = srs
    }
    if (Number(row.right_count) > 0) entry.right = Number(row.right_count)
    if (Number(row.wrong_count) > 0) entry.wrong = Number(row.wrong_count)
    if (Object.keys(entry).length > 0) progress.words[row.word_key] = entry
  }
  for (const row of database.prepare('SELECT lesson_id, url FROM videos').all()) {
    if (typeof row.url === 'string' && row.url !== '') progress.videos[String(row.lesson_id)] = row.url
  }
  for (const row of database.prepare('SELECT day, reviews FROM daily_history').all()) {
    progress.history[row.day] = Number(row.reviews) || 0
  }
  for (const row of database.prepare('SELECT * FROM translation_cards').all()) {
    progress.translations[row.key] = {
      recordId: row.record_id,
      direction: row.direction === 'zh-en' ? 'zh-en' : 'en-zh',
      source: row.source,
      translation: row.translation,
      notes: row.notes,
      examples: safeJson(row.examples_json, []),
      createdAt: row.created_at,
      addedAt: row.added_at,
    }
  }
  const streak = database.prepare('SELECT last_day, days, total_days FROM streak WHERE singleton = 1').get()
  if (streak !== undefined) {
    progress.streak = {
      lastDay: typeof streak.last_day === 'string' ? streak.last_day : '',
      days: Number(streak.days) || 0,
      totalDays: Number(streak.total_days) || 0,
    }
  }
  const updated = database.prepare("SELECT value FROM meta WHERE key = 'updated_at'").get()
  progress.updatedAt = updated === undefined ? 0 : Number(updated.value) || 0
  const dismissed = database.prepare("SELECT value FROM meta WHERE key = 'translate_dismissed'").get()
  progress.translateDismissed = dismissed === undefined ? {} : safeJson(dismissed.value, {})
  const study = database.prepare("SELECT value FROM meta WHERE key = 'study'").get()
  progress.study = study === undefined ? null : safeJson(study.value, null)
  return normalizeProgress(progress)
}

function writeProgressDb(database, progress) {
  database.exec('BEGIN')
  try {
    database.exec('DELETE FROM lessons; DELETE FROM words; DELETE FROM videos; DELETE FROM daily_history; DELETE FROM translation_cards')
    const insertLesson = database.prepare('INSERT INTO lessons (lesson_id, status, steps_json, updated_at, last_visit) VALUES (?, ?, ?, ?, ?)')
    for (const [id, entry] of Object.entries(progress.lessons)) {
      insertLesson.run(Number(id), entry?.status === 'done' ? 'done' : 'learning', JSON.stringify(entry?.steps ?? {}), Number(entry?.updatedAt) || 0, Number(entry?.lastVisit) || 0)
    }
    const insertWord = database.prepare('INSERT INTO words (word_key, starred, right_count, wrong_count, srs_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    for (const [key, entry] of Object.entries(progress.words)) {
      insertWord.run(String(key), entry?.starred === true ? 1 : 0, Number(entry?.right) || 0, Number(entry?.wrong) || 0, entry?.srs ? JSON.stringify(entry.srs) : null, 0)
    }
    const insertVideo = database.prepare('INSERT INTO videos (lesson_id, url, updated_at) VALUES (?, ?, ?)')
    for (const [id, url] of Object.entries(progress.videos)) insertVideo.run(Number(id), String(url), 0)
    const insertHistory = database.prepare('INSERT INTO daily_history (day, reviews) VALUES (?, ?)')
    for (const [day, count] of Object.entries(progress.history)) insertHistory.run(String(day), Number(count) || 0)
    const insertTranslation = database.prepare(
      'INSERT INTO translation_cards (key, record_id, direction, source, translation, notes, examples_json, created_at, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    for (const [key, entry] of Object.entries(progress.translations ?? {})) {
      insertTranslation.run(
        key,
        String(entry.recordId ?? key.slice(3)),
        entry.direction === 'zh-en' ? 'zh-en' : 'en-zh',
        String(entry.source ?? ''),
        String(entry.translation ?? ''),
        String(entry.notes ?? ''),
        JSON.stringify(Array.isArray(entry.examples) ? entry.examples : []),
        String(entry.createdAt ?? ''),
        String(entry.addedAt ?? ''),
      )
    }
    database.prepare(
      'INSERT INTO streak (singleton, last_day, days, total_days) VALUES (1, ?, ?, ?) ON CONFLICT(singleton) DO UPDATE SET last_day = excluded.last_day, days = excluded.days, total_days = excluded.total_days',
    ).run(progress.streak?.lastDay ?? '', Number(progress.streak?.days) || 0, Number(progress.streak?.totalDays) || 0)
    const upsertMeta = database.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    upsertMeta.run('updated_at', String(progress.updatedAt ?? Date.now()))
    upsertMeta.run('schema_version', String(DB_SCHEMA_VERSION))
    upsertMeta.run('translate_dismissed', JSON.stringify(progress.translateDismissed ?? {}))
    upsertMeta.run('study', JSON.stringify(progress.study ?? {}))
    database.exec('COMMIT')
  } catch (error) {
    try {
      database.exec('ROLLBACK')
    } catch {
      // The transaction may already be gone.
    }
    throw error
  }
}

/**
 * @param {{ stateDir: string, progressFile: string, dbFile: string }} config runtime config from `host/config.js`
 * @returns {import('../ports.js').ProgressRepository} persistence adapter
 */
/**
 * Is there a *second* store on disk that this runtime is not reading?
 *
 * The store is chosen by availability, not by the user: `node:sqlite` exists
 * from Node 22.5, so the same profile opened under Node 20 reads `progress.json`
 * while the learner's real progress sits in `nce.sqlite` — and nothing says so.
 * The panel just looks empty, which is indistinguishable from "my progress was
 * deleted". Downgrading Node (nvm, a new Electron shell) is enough to get here,
 * and continuing to study then writes a fresh `progress.json`, forking the two
 * stores for good.
 *
 * Reporting the file is not the same as merging it: this only names what is
 * there (backend, path, size) so the panel can say it out loud. `statSync`
 * failures mean "cannot tell", which reads as "nothing to report".
 *
 * @param {{ mode: string, dbFile: string, progressFile: string, stat?: typeof statSync }} input
 * @returns {{ backend: 'sqlite'|'json', file: string, bytes: number }|null}
 */
export function describeOtherStore(input) {
  const mode = input?.mode
  const stat = typeof input?.stat === 'function' ? input.stat : statSync
  const candidate = mode === 'json'
    ? { backend: 'sqlite', file: input?.dbFile }
    : mode === 'sqlite'
      ? { backend: 'json', file: input?.progressFile }
      : null
  if (candidate === null || typeof candidate.file !== 'string' || candidate.file === '') return null
  let size = 0
  try {
    const info = stat(candidate.file)
    if (info?.isFile?.() === false) return null
    size = Number(info?.size) || 0
  } catch {
    return null
  }
  // An empty file holds no progress: a fresh `nce.sqlite` shell is not news.
  if (size <= 0) return null
  return { backend: candidate.backend, file: candidate.file, bytes: size }
}

export function createProgressRepository(config) {
  const stateDir = config.stateDir
  const progressFile = config.progressFile
  const dbFile = config.dbFile

  let db = null
  let dbLoadAttempted = false
  let storageMode = 'json'
  /** Serializes atomic write-behind of the latest JSON snapshot. */
  let progressWriteQueue = Promise.resolve()
  /**
   * What the one-time legacy import did, so the panel can say it out loud.
   *
   * `none` until the import runs (every profile opened after 0.1.x has a
   * `schema_version` row, so it never runs again). Renaming a corrupt file is
   * only half the job: the panel still starts empty, and the user has to be told
   * that a timestamped copy exists — otherwise the backup is a secret kept on
   * their own disk.
   */
  let legacyMigration = { outcome: 'none', backupFile: null }

  /**
   * First open on a fresh profile: import the legacy JSON progress once.
   *
   * Three outcomes, and the third used to be silent:
   *   - no file        → nothing to import, nothing to rename
   *   - usable JSON    → imported, file renamed `progress.json.migrated-<ts>`
   *   - unparsable file → empty progress, file renamed `progress.json.corrupt-<ts>`
   *
   * The corrupt case used to only write an empty snapshot and leave the file in
   * place, so the documented `-corrupt` backup appeared only on the `load()`
   * fallback path (unusable database). Renaming it here matters because the
   * panel starts empty either way: without the timestamped copy the user cannot
   * tell which file held their data when they go looking for it.
   * `ENOENT` is the one error that is not corruption.
   */
  async function migrateLegacyJson(database) {
    const existing = database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
    if (existing !== undefined) return
    let migration = 'absent'
    let migrated = null
    try {
      migrated = normalizeProgress(await readJsonFile(progressFile))
      migration = 'migrated'
    } catch (error) {
      migrated = null
      migration = error?.code === 'ENOENT' ? 'absent' : 'corrupt'
    }
    writeProgressDb(database, migrated ?? emptyProgress())
    if (migration === 'absent') return
    const backupFile = `${progressFile}.${migration}-${Date.now()}`
    try {
      await fs.rename(progressFile, backupFile)
      legacyMigration = { outcome: migration, backupFile }
    } catch {
      // Keeping the JSON file is harmless, but do not claim a copy that is not
      // there: the notice then says the file is unreadable without naming one.
      legacyMigration = { outcome: migration, backupFile: null }
    }
  }

  async function loadDatabase() {
    if (dbLoadAttempted) return db
    dbLoadAttempted = true
    try {
      const { DatabaseSync } = await import('node:sqlite')
      await fs.mkdir(stateDir, { recursive: true })
      db = new DatabaseSync(dbFile)
      db.exec('PRAGMA journal_mode = WAL;')
      db.exec('PRAGMA synchronous = NORMAL;')
      db.exec(DB_SCHEMA_SQL)
      await migrateLegacyJson(db)
      // The 计划/任务 feature is gone: old databases may still hold its table and
      // meta key. Drop them so no dead data lingers under the learning store.
      db.exec('DROP TABLE IF EXISTS tasks;')
      db.prepare("DELETE FROM meta WHERE key = 'plan'").run()
      storageMode = 'sqlite'
      return db
    } catch {
      // node:sqlite missing (older Electron) or the file is unusable: keep JSON.
      try {
        db?.close?.()
      } catch {
        // Ignore.
      }
      db = null
      storageMode = 'json'
      return null
    }
  }

  async function load() {
    const database = await loadDatabase()
    if (database !== null) {
      try {
        return readProgressDb(database)
      } catch {
        // A broken database should not block the panel; try the JSON fallback.
      }
    }
    try {
      const raw = await readJsonFile(progressFile)
      return normalizeProgress(raw)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // A corrupt file must not brick the panel; keep a backup and start fresh.
        const backupFile = `${progressFile}.corrupt-${Date.now()}`
        try {
          await fs.rename(progressFile, backupFile)
          legacyMigration = { outcome: 'corrupt', backupFile }
        } catch {
          legacyMigration = { outcome: 'corrupt', backupFile: null }
        }
      }
      return emptyProgress()
    }
  }

  async function save(progress) {
    if (db !== null && storageMode === 'sqlite') {
      try {
        writeProgressDb(db, progress)
        return
      } catch {
        // Fall through to the JSON mirror so a broken DB never loses a grade.
        storageMode = 'json'
      }
    }
    const snapshot = `${JSON.stringify(progress, null, 2)}\n`
    const write = () => writeAtomic(progressFile, snapshot)
    progressWriteQueue = progressWriteQueue.then(write, write)
    return progressWriteQueue
  }

  async function reset() {
    if (db === null || storageMode !== 'sqlite') return false
    try {
      db.exec("BEGIN; DELETE FROM lessons; DELETE FROM words; DELETE FROM videos; DELETE FROM daily_history; DELETE FROM reviews; DELETE FROM translation_cards; DELETE FROM meta WHERE key = 'study'; COMMIT;")
      db.prepare("INSERT INTO streak (singleton, last_day, days, total_days) VALUES (1, '', 0, 0) ON CONFLICT(singleton) DO UPDATE SET last_day = '', days = 0, total_days = 0").run()
      db.prepare("INSERT INTO meta (key, value) VALUES ('updated_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(Date.now()))
      return true
    } catch {
      return false
    }
  }

  /** Append one review event (used for stats later; best effort). */
  function recordReview(wordKey, grade, dueBefore, dueAfter) {
    if (db === null || storageMode !== 'sqlite') return
    try {
      db.prepare('INSERT INTO reviews (word_key, grade, created_at, due_before, due_after) VALUES (?, ?, ?, ?, ?)')
        .run(wordKey, grade, new Date().toISOString(), dueBefore ?? null, dueAfter ?? null)
    } catch {
      // Review logging must never break grading.
    }
  }

  function storageInfo() {
    return {
      mode: storageMode,
      file: storageMode === 'sqlite' ? dbFile : progressFile,
      legacyFile: progressFile,
      dbFile,
      /** `{ outcome: 'none'|'migrated'|'corrupt'|'absent', backupFile: string|null }` */
      legacyMigration: { outcome: legacyMigration.outcome, backupFile: legacyMigration.backupFile },
      /**
       * A store written by *another* runtime that this one cannot read.
       * `null` when the other file is absent or empty — silence is the default.
       */
      unreadable: describeOtherStore({ mode: storageMode, dbFile, progressFile }),
    }
  }

  return {
    async ensureReady() {
      await loadDatabase()
    },
    load,
    save,
    reset,
    recordReview,
    get storageMode() {
      return storageMode
    },
    storageInfo,
  }
}
