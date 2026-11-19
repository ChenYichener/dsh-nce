/**
 * Runtime configuration for the dsh-nce host half.
 *
 * Every path and limit the adapters need lives here so the rest of the host
 * code never derives one from `import.meta.url` itself. Values are fixed when
 * the composition root calls `createConfig()`, exactly like the original
 * module-level constants.
 *
 * @module host/config
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

/** Preferred English voices, most natural first; only used when installed. */
const VOICE_PREFERENCE = ['Samantha', 'Ava', 'Karen', 'Allison', 'Susan', 'Tessa', 'Fiona', 'Moira', 'Serena', 'Daniel', 'Alex']

const require = createRequire(import.meta.url)

/**
 * Strict probe: is `dir` a *usable* lesson dataset, not merely a directory that
 * happens to contain a file named `index.json`?
 *
 * This runs in the **selector** position (see `docs/DATA-CONTRACT.md`): a false
 * positive does not merely mislabel a check, it pins the whole runtime to a
 * broken directory — every later fallback level is skipped forever and the
 * panel renders zero lessons. So the predicate is deliberately narrow: the file
 * must be a readable JSON object whose `lessons` field is a non-empty array of
 * entries carrying integer ids. A false negative only costs a fallback step.
 *
 * Reports *why* it said no, so the resolution can be surfaced verbatim instead
 * of a bare boolean.
 *
 * @param {string} dir candidate data directory
 * @returns {{ ok: true, lessons: number, book: object | null }
 *   | { ok: false, reason: 'missing' | 'unreadable' | 'unparseable' | 'not-an-index' | 'no-lessons' }} probe
 */
export function probeLessonIndex(dir) {
  const file = path.join(dir, 'index.json')
  let stats
  try {
    stats = fs.statSync(file)
  } catch (error) {
    const code = /** @type {{ code?: string }} */ (error).code
    return { ok: false, reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable' }
  }
  if (!stats.isFile()) return { ok: false, reason: 'not-an-index' }

  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return { ok: false, reason: 'unparseable' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'not-an-index' }
  }

  const lessons = /** @type {{ lessons?: unknown }} */ (parsed).lessons
  if (!Array.isArray(lessons) || lessons.length === 0) return { ok: false, reason: 'no-lessons' }
  const shaped = lessons.every((entry) => entry !== null && typeof entry === 'object' && Number.isInteger(/** @type {{ id?: unknown }} */ (entry).id))
  if (!shaped) return { ok: false, reason: 'not-an-index' }

  const book = /** @type {{ book?: unknown }} */ (parsed).book
  return {
    ok: true,
    lessons: lessons.length,
    book: book !== null && typeof book === 'object' ? /** @type {object} */ (book) : null,
  }
}

/**
 * Ordered dataset candidates. A level that cannot even be located keeps its
 * slot with a `reason`, so the report explains the gap instead of hiding it.
 *
 * @param {string} pluginDir directory of this plugin package
 * @returns {Array<{ source: 'env' | 'bundled' | 'package', dir: string | null, reason: string | null }>} candidates
 */
function datasetCandidates(pluginDir) {
  /** @type {Array<{ source: 'env' | 'bundled' | 'package', dir: string | null, reason: string | null }>} */
  const candidates = []
  const fromEnv = process.env.DSH_NCE_DATA_DIR
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    candidates.push({ source: 'env', dir: path.resolve(fromEnv), reason: null })
  }
  candidates.push({ source: 'bundled', dir: path.join(pluginDir, 'data'), reason: null })
  try {
    const dataPkg = path.dirname(require.resolve('dsh-nce-data/package.json'))
    candidates.push({ source: 'package', dir: path.join(dataPkg, 'data'), reason: null })
  } catch {
    candidates.push({ source: 'package', dir: null, reason: 'package-absent' })
  }
  return candidates
}

/**
 * Resolve the lesson dataset, keeping the code package free of textbook data.
 *
 * Order: explicit `DSH_NCE_DATA_DIR`, then a data directory bundled next to the
 * plugin (local builds), then the separate optional `dsh-nce-data` package that
 * ships the dataset on its own release channel.
 *
 * Two distinct jobs, deliberately not one predicate:
 *
 * - **selector** — `probeLessonIndex()` must be strict, because a wrong yes is
 *   silently fatal (see its docs).
 * - **reporter** — the returned `dataset` record names the winning level, how
 *   many lessons it holds, and every level skipped with its reason, so a broken
 *   install is diagnosable from `/api/info` instead of looking like an empty
 *   course list.
 *
 * When no level is usable, `dataDir` still points at the bundled path so reads
 * fail loudly on the real missing file, and `dataset.source` is `'none'`.
 *
 * @param {string} pluginDir directory of this plugin package
 * @returns {{ dataDir: string, dataset: {
 *   source: 'env' | 'bundled' | 'package' | 'none',
 *   dir: string,
 *   lessons: number,
 *   book: object | null,
 *   skipped: Array<{ source: string, dir: string | null, reason: string }>,
 * } }} resolved dataset location and how it was chosen
 */
export function resolveDataset(pluginDir) {
  const bundled = path.join(pluginDir, 'data')
  /** @type {Array<{ source: string, dir: string | null, reason: string }>} */
  const skipped = []

  for (const candidate of datasetCandidates(pluginDir)) {
    if (candidate.dir === null) {
      skipped.push({ source: candidate.source, dir: null, reason: candidate.reason ?? 'missing' })
      continue
    }
    const probe = probeLessonIndex(candidate.dir)
    if (probe.ok) {
      return {
        dataDir: candidate.dir,
        dataset: {
          source: candidate.source,
          dir: candidate.dir,
          lessons: probe.lessons,
          book: probe.book,
          skipped,
        },
      }
    }
    skipped.push({ source: candidate.source, dir: candidate.dir, reason: probe.reason })
  }

  return {
    dataDir: bundled,
    dataset: { source: 'none', dir: bundled, lessons: 0, book: null, skipped },
  }
}

/**
 * Build the runtime configuration object.
 *
 * @returns {{
 *   pluginDir: string,
 *   dataDir: string,
 *   stateDir: string,
 *   progressFile: string,
 *   dbFile: string,
 *   translateHistoryFile: string,
 *   ttsCacheDir: string,
 *   routePrefix: string,
 *   maxBodyBytes: number,
 *   sayBin: string,
 *   voicePreference: string[],
 *   dataset: { source: string, dir: string, lessons: number, book: object | null, skipped: Array<{ source: string, dir: string | null, reason: string }> },
 * }} runtime config
 */
export function createConfig() {
  const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const { dataDir, dataset } = resolveDataset(pluginDir)
  const stateDir = path.join(os.homedir(), '.dsh', 'dsh-nce')
  return {
    pluginDir,
    dataDir,
    dataset,
    stateDir,
    progressFile: path.join(stateDir, 'progress.json'),
    dbFile: path.join(stateDir, 'nce.sqlite'),
    /** Translation plugin history (read-only); used to build sentence cards. */
    translateHistoryFile: path.join(os.homedir(), '.dsh', 'dsh-translate', 'history.json'),
    ttsCacheDir: path.join(stateDir, 'tts-cache'),
    routePrefix: '/dsh-nce/api',
    /** One JSON request body bound (defense against unbounded reads). */
    maxBodyBytes: 1 << 16,
    sayBin: '/usr/bin/say',
    voicePreference: VOICE_PREFERENCE,
  }
}
