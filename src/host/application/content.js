/**
 * Read-only content use cases: `/api/info`, the bundled dataset and the stored
 * progress document.
 *
 * @module host/application/content
 */

import { lessonProgressOr } from '../domain/views.js'

/**
 * Run a dataset load without letting its rejection escape.
 *
 * `info()` is the operation a client (or a bug report) reads to find out *why*
 * nothing renders. If a missing dataset raised here, that call would answer 500
 * with no `dataset` — the report would be unreachable exactly at the level it
 * is meant to explain. The reporter must never sit behind a call that throws.
 *
 * @template T
 * @param {() => Promise<T>} load
 * @returns {Promise<{ value: T | null, error: string | null }>}
 */
async function attempt(load) {
  try {
    return { value: await load(), error: null }
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * @param {{
 *   dataRepository: import('../ports.js').DataRepository,
 *   progressRepository: import('../ports.js').ProgressRepository,
 *   progressService: ReturnType<typeof import('./progress.js').createProgressService>,
 *   speechEngine: import('../ports.js').SpeechEngine,
 *   translateHistorySource: import('../ports.js').TranslateHistorySource,
 *   RouteError: new (status: number, message: string) => Error,
 * }} deps
 */
export function createContentOperations({
  dataRepository,
  progressRepository,
  progressService,
  speechEngine,
  translateHistorySource,
  RouteError,
}) {
  return {
    async info() {
      // Neither load may reject: a dead dataset is *data* here, not an
      // exception. `ok: true` stays, the failures travel in `dataErrors`.
      const [index, bank] = await Promise.all([
        attempt(() => dataRepository.loadIndex()),
        attempt(() => dataRepository.loadWordbank()),
      ])
      await progressRepository.ensureReady()
      const words = Array.isArray(bank.value?.words) ? bank.value.words : []
      const storage = progressRepository.storageInfo()
      return {
        ok: true,
        book: index.value?.book ?? null,
        dataDir: dataRepository.dir,
        /** Which fallback level won and why the earlier ones were skipped. */
        dataset: dataRepository.dataset,
        /** Why the dataset could not be read, per file (`null` = it loaded). */
        dataErrors: { index: index.error, wordbank: bank.error },
        storage,
        // Kept for older clients; points at whichever store is active.
        progressFile: storage.mode === 'sqlite' ? storage.dbFile : storage.legacyFile,
        wordCount: words.length,
        hasPhonetics: await dataRepository.loadPhonetics().then(() => true).catch(() => false),
        ttsEngine: (await speechEngine.available()) ? 'say' : 'none',
        translateHistory: (await translateHistorySource.load()).records.length,
      }
    },

    async index() {
      return { ok: true, index: await dataRepository.loadIndex() }
    },

    async lesson(payload) {
      const id = Number(payload.id)
      if (!Number.isInteger(id) || id < 1 || id > 144) throw new RouteError(400, '课程 id 不合法')
      const lesson = await dataRepository.loadLesson(id)
      const progress = await progressService.load()
      return {
        ok: true,
        lesson: {
          ...lesson,
          lessonProgress: lessonProgressOr(progress, id),
          video: progress.videos[id] ?? '',
        },
      }
    },

    async wordbank() {
      return { ok: true, wordbank: await dataRepository.loadWordbank() }
    },

    async phonetics() {
      return { ok: true, phonetics: await dataRepository.loadPhonetics() }
    },

    async progress() {
      return { ok: true, progress: await progressService.load() }
    },
  }
}
