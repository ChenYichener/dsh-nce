/**
 * `/api/info` resilience tests: the report must survive the failure it reports.
 *
 * The hole these encode: `info()` used to `await Promise.all([loadIndex(),
 * loadWordbank()])` *before* returning `{ dataset }`. With the data package
 * missing, the await rejected first, so `/api/info` answered 500 and the
 * `dataset` report (`source: 'none'` + every skipped level's reason) was
 * unreachable — the reporter was gated behind a call that throws. Unit tests of
 * `resolveDataset()` never caught it because they call the reporter directly;
 * only the composed operation shows the ordering bug.
 *
 * Asserted here, on the composed use case:
 *   - both files dead  → still resolves, `ok: true`, `dataset` intact,
 *                        `dataErrors` carries both messages, zero counts
 *   - one file dead    → the other half is still reported (wordCount, book)
 *   - nothing dead     → `dataErrors` is `{ index: null, wordbank: null }`
 *   - non-Error throw  → normalised to a string instead of becoming `undefined`
 *
 * Usage: node scripts/test-info-resilience.mjs
 */
import assert from 'node:assert/strict'

import { createContentOperations } from '../src/host/application/content.js'

class TestRouteError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
    this.name = 'RouteError'
  }
}

const INDEX = { book: { id: 'nce1', title: 'New Concept English 1', lessonCount: 144 }, lessons: [{ id: 1 }, { id: 2 }] }
const BANK = { words: [{ key: 'a' }, { key: 'b' }, { key: 'c' }] }

/** Build the use cases over a data repository whose loads succeed or fail on demand. */
function build({ index = { value: INDEX }, bank = { value: BANK }, phonetics = { value: { words: [] } }, dataset = { source: 'package', dir: '/data', lessons: 144, book: { id: 'nce1' }, skipped: [] } } = {}) {
  const load = (outcome, label) =>
    outcome.error === undefined
      ? async () => outcome.value
      : async () => {
          throw outcome.error
        }

  const dataRepository = {
    dir: '/data',
    dataset,
    loadIndex: load(index, 'index'),
    loadWordbank: load(bank, 'wordbank'),
    loadPhonetics: load(phonetics, 'phonetics'),
  }

  return createContentOperations({
    dataRepository,
    progressRepository: {
      ensureReady: async () => {},
      storageInfo: () => ({ mode: 'json', file: '/tmp/progress.json', legacyFile: '/tmp/progress.json', dbFile: null }),
    },
    progressService: { load: async () => ({}) },
    speechEngine: { available: async () => false },
    translateHistorySource: { load: async () => ({ records: [] }) },
    RouteError: TestRouteError,
  })
}

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

// ---- both dataset files missing: the 500 we are removing --------------------

test('data package missing: info still answers and names the reason', async () => {
  const error = new Error("ENOENT: no such file or directory, open '/data/index.json'")
  const info = await build({ index: { error }, bank: { error }, phonetics: { error: new Error("ENOENT: no such file or directory, open '/data/phonetics.json'") }, dataset: { source: 'none', dir: '/data', lessons: 0, book: null, skipped: [{ source: 'env', dir: null, reason: 'missing' }, { source: 'bundled', dir: '/data', reason: 'missing' }, { source: 'package', dir: null, reason: 'package-absent' }] } }).info()

  assert.equal(info.ok, true, 'info must not reject when the dataset is missing')
  assert.equal(info.book, null)
  assert.equal(info.dataDir, '/data', 'the resolved dir is what a bug report needs')
  assert.deepEqual(info.dataset, {
    source: 'none',
    dir: '/data',
    lessons: 0,
    book: null,
    skipped: [
      { source: 'env', dir: null, reason: 'missing' },
      { source: 'bundled', dir: '/data', reason: 'missing' },
      { source: 'package', dir: null, reason: 'package-absent' },
    ],
  }, 'the fallback report must reach the caller')
  assert.match(info.dataErrors.index, /ENOENT/)
  assert.match(info.dataErrors.wordbank, /ENOENT/)
  assert.equal(info.wordCount, 0)
  assert.equal(info.hasPhonetics, false)
})

// ---- half-dead data: report the half that works ---------------------------

test('index missing but wordbank fine: counts survive, only the dead half errors', async () => {
  const info = await build({ index: { error: new Error('unparseable index.json') } }).info()

  assert.equal(info.ok, true)
  assert.equal(info.book, null, 'no fabricated book when index is dead')
  assert.match(info.dataErrors.index, /unparseable/)
  assert.equal(info.dataErrors.wordbank, null, 'a healthy load reports null, not an empty string')
  assert.equal(info.wordCount, 3)
})

test('wordbank missing but index fine: book survives', async () => {
  const info = await build({ bank: { error: new Error('ENOENT: wordbank.json') } }).info()

  assert.equal(info.dataErrors.index, null)
  assert.match(info.dataErrors.wordbank, /ENOENT/)
  assert.deepEqual(info.book, INDEX.book)
  assert.equal(info.wordCount, 0)
})

// ---- happy path unchanged -------------------------------------------------

test('healthy dataset: both errors null, no behaviour change', async () => {
  const info = await build().info()

  assert.equal(info.ok, true)
  assert.deepEqual(info.book, INDEX.book)
  assert.deepEqual(info.dataErrors, { index: null, wordbank: null })
  assert.equal(info.wordCount, 3)
  assert.equal(info.hasPhonetics, true)
  assert.equal(info.dataset.source, 'package')
})

// ---- non-Error rejections stay printable --------------------------------

test('non-Error rejection is normalised to a string', async () => {
  const info = await build({ index: { error: 'boom' } }).info()

  assert.equal(info.dataErrors.index, 'boom')
})

let failed = 0
for (const { name, run } of cases) {
  try {
    await run()
    process.stdout.write(`  ok   ${name}\n`)
  } catch (error) {
    failed += 1
    process.stdout.write(`  FAIL ${name}\n    ${error instanceof Error ? error.message.split('\n')[0] : String(error)}\n`)
  }
}

if (failed > 0) {
  console.error(`\ntest-info-resilience: ${failed} of ${cases.length} failing`)
  process.exit(1)
}
console.log(`\ntest-info-resilience: ok — ${cases.length} cases passed`)
