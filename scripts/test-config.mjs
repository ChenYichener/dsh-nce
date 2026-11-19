/**
 * Runtime-config unit tests: the dataset selector and its reporter.
 *
 * The bug these encode: `hasLessonIndex()` used to accept *any* `index.json`
 * that existed (`statSync().isFile()`), yet it decided which fallback level the
 * whole runtime would use. One empty/truncated file therefore pinned every
 * later level out of reach — the panel showed zero lessons and logged nothing.
 *
 * Two rules are asserted here, because they pull in opposite directions:
 *
 *   - **selector** (used to choose the directory) must be strict: an unusable
 *     `index.json` must never win, so a bad level falls through instead of
 *     silently winning.
 *   - **reporter** (used to explain the choice) must stay informative: a skipped
 *     level is reported with its reason, and an all-levels-failed install says
 *     `source: 'none'` rather than pretending the bundled path is fine.
 *
 * Usage: node scripts/test-config.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { createConfig, probeLessonIndex, resolveDataset } from '../src/host/config.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-nce-config-'))

const checks = []
let failed = 0

function check(name, run) {
  try {
    const result = typeof run === 'function' ? run() : run
    if (result === false) throw new Error('condition is false')
    checks.push({ name, ok: true })
    console.log(`PASS  ${name}`)
  } catch (error) {
    failed += 1
    checks.push({ name, ok: false, error })
    console.error(`FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function equal(name, actual, expected) {
  check(name, () => assert.deepEqual(actual, expected))
}

/** Write `body` (string or JSON-serializable value) as `<name>/index.json`. */
function fixture(name, body) {
  const dir = path.join(tempRoot, name)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'index.json')
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
  return dir
}

const validIndex = (ids) => ({ generatedAt: '2026-01-01', book: { id: 'nce1', lessonCount: ids.length }, groups: [], lessons: ids.map((id) => ({ id, titleEn: `L${id}` })) })

// ---------------------------------------------------------------------------
// 1. Selector: the four ways an `index.json` can be present but unusable
// ---------------------------------------------------------------------------

equal('probe: real bundled dataset is usable (144 lessons)', probeLessonIndex(path.join(root, 'data')), {
  ok: true,
  lessons: 144,
  book: JSON.parse(fs.readFileSync(path.join(root, 'data', 'index.json'), 'utf8')).book,
})

equal('probe: absent index.json → missing', probeLessonIndex(path.join(tempRoot, 'does-not-exist')), { ok: false, reason: 'missing' })

check('probe: empty file → unparseable (the 0.1.0 failure mode)', () => {
  assert.deepEqual(probeLessonIndex(fixture('empty', '')), { ok: false, reason: 'unparseable' })
  return true
})

equal('probe: truncated JSON → unparseable', probeLessonIndex(fixture('truncated', '{"lessons": [{"id": 1')), { ok: false, reason: 'unparseable' })

equal('probe: JSON array instead of object → not-an-index', probeLessonIndex(fixture('array', '[1,2,3]')), { ok: false, reason: 'not-an-index' })

equal('probe: object without lessons → no-lessons', probeLessonIndex(fixture('no-lessons', { book: { id: 'nce1' } })), { ok: false, reason: 'no-lessons' })

equal('probe: empty lessons array → no-lessons', probeLessonIndex(fixture('empty-lessons', validIndex([]))), { ok: false, reason: 'no-lessons' })

equal('probe: lessons without integer ids → not-an-index', probeLessonIndex(fixture('bad-ids', { lessons: [{ titleEn: 'x' }, { id: '2' }] })), { ok: false, reason: 'not-an-index' })

check('probe: a directory named index.json → not-an-index', () => {
  const dir = path.join(tempRoot, 'dir-index')
  fs.mkdirSync(path.join(dir, 'index.json'), { recursive: true })
  assert.deepEqual(probeLessonIndex(dir), { ok: false, reason: 'not-an-index' })
  return true
})

// ---------------------------------------------------------------------------
// 2. Selector + reporter: a broken level falls through, and says why
// ---------------------------------------------------------------------------

const goodPlugin = path.join(tempRoot, 'plugin-good')
fs.mkdirSync(path.join(goodPlugin, 'data'), { recursive: true })
fs.writeFileSync(path.join(goodPlugin, 'data', 'index.json'), JSON.stringify(validIndex([1, 2, 3])))
const brokenPlugin = path.join(tempRoot, 'plugin-broken')
fs.mkdirSync(path.join(brokenPlugin, 'data'), { recursive: true })
fs.writeFileSync(path.join(brokenPlugin, 'data', 'index.json'), '')

const previousEnv = process.env.DSH_NCE_DATA_DIR
process.env.DSH_NCE_DATA_DIR = fixture('env-broken', '')

check('resolve: broken DSH_NCE_DATA_DIR falls through to the bundled level (was: pinned forever)', () => {
  const { dataDir, dataset } = resolveDataset(goodPlugin)
  assert.equal(dataDir, path.join(goodPlugin, 'data'))
  assert.equal(dataset.source, 'bundled')
  assert.equal(dataset.lessons, 3)
  return true
})

check('resolve: the reporter names the skipped level and its reason', () => {
  const { dataset } = resolveDataset(goodPlugin)
  assert.deepEqual(dataset.skipped[0], {
    source: 'env',
    dir: path.resolve(process.env.DSH_NCE_DATA_DIR),
    reason: 'unparseable',
  })
  return true
})

check('resolve: a valid DSH_NCE_DATA_DIR still wins over the bundled level', () => {
  process.env.DSH_NCE_DATA_DIR = fixture('env-good', validIndex([7]))
  const { dataDir, dataset } = resolveDataset(goodPlugin)
  assert.equal(dataDir, path.resolve(process.env.DSH_NCE_DATA_DIR))
  assert.equal(dataset.source, 'env')
  assert.equal(dataset.lessons, 1)
  return true
})

check('resolve: no usable level → source "none", every level reported with a reason', () => {
  process.env.DSH_NCE_DATA_DIR = fixture('env-broken-2', '{"lessons":[]}')
  const packageInstalled = (() => {
    try {
      require.resolve('dsh-nce-data/package.json')
      return true
    } catch {
      return false
    }
  })()
  const { dataDir, dataset } = resolveDataset(brokenPlugin)
  assert.equal(dataDir, path.join(brokenPlugin, 'data'), 'dataDir must still point at a real path')
  if (packageInstalled) {
    // The optional package is present, so it legitimately wins over a broken level.
    assert.equal(dataset.source, 'package')
  } else {
    assert.equal(dataset.source, 'none')
    assert.equal(dataset.lessons, 0)
    assert.deepEqual(dataset.skipped.map((entry) => [entry.source, entry.reason]), [
      ['env', 'no-lessons'],
      ['bundled', 'unparseable'],
      ['package', 'package-absent'],
    ])
  }
  return true
})

// ---------------------------------------------------------------------------
// 3. The composition root sees the same record
// ---------------------------------------------------------------------------

if (previousEnv === undefined) delete process.env.DSH_NCE_DATA_DIR
else process.env.DSH_NCE_DATA_DIR = previousEnv

check('createConfig: reports the bundled dataset it actually resolved', () => {
  const config = createConfig()
  assert.equal(config.dataDir, path.join(root, 'data'))
  assert.equal(config.dataset.source, 'bundled')
  assert.equal(config.dataset.lessons, 144)
  assert.equal(config.dataset.dir, config.dataDir)
  return true
})

fs.rmSync(tempRoot, { recursive: true, force: true })

if (failed > 0) {
  console.error(`\ntest-config: ${failed} of ${checks.length} checks failed`)
  process.exit(1)
}
console.log(`\ntest-config: ok — ${checks.length} checks passed`)
