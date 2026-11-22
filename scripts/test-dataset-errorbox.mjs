/**
 * Dataset error box render tests: does the diagnosis actually reach the screen?
 *
 * `test-dataset-notice.mjs` locks the *text* that `DatasetDiagnosis()` produces
 * (a pure function: no React, no DOM). That leaves one step untested, and it is
 * the step a learner actually looks at: `ErrorBox` spreading
 * `title / text / detail / steps` into nodes, and `DatasetErrorBox` choosing
 * between "explain the dead dataset" and "plain box". A pure-function test
 * cannot fail when a prop is dropped on the floor.
 *
 * So this harness renders both components for real: the fragments are loaded the
 * same way `scripts/build-client.mjs` loads them, with a fake `React` whose
 * `createElement` returns a plain tree. `useInfo()` is replaced (appended after
 * the fragments, last declaration wins) with a stub that returns
 * `globalThis.__NCE_INFO_PAYLOAD__`, because the real one fetches over IPC and
 * this must stay a pure, offline test.
 *
 * What is pinned:
 *   - dead dataset → the learner reads the title, the summary, the clipped raw
 *     error in small type, and one `<li>` per step, in that document order;
 *   - healthy payload → no diagnosis, no "reinstall" steps, the raw error stays
 *     whatever the caller passed (a working install is never told to reinstall);
 *   - unreadable payload (an older host answers 500, so `data` is null) → same
 *     plain box, no invented diagnosis;
 *   - `onRetry` reaches the rendered button through `DatasetErrorBox`.
 *
 * Usage: node scripts/test-dataset-errorbox.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clientDir = path.join(root, 'src/client')
const generatedDir = path.join(clientDir, 'generated')

let checks = 0
function ok(name, condition, detail) {
  checks += 1
  assert.ok(condition, `${name}${detail === undefined ? '' : ` — ${detail}`}`)
}
function equal(name, actual, expected) {
  checks += 1
  assert.equal(actual, expected, `${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

// ---------------------------------------------------------------------------
// Load the fragments exactly like scripts/build-client.mjs, then append a
// stub `useInfo` (fragments are plain script: the last declaration wins).
// ---------------------------------------------------------------------------
const fragmentFiles = [
  ...readdirSync(clientDir)
    .filter((name) => /^\d{2}-[\w.-]+\.js$/.test(name) && name !== '99-entry.js')
    .map((name) => path.join(clientDir, name)),
  ...readdirSync(generatedDir)
    .filter((name) => /^\d{2}-[\w.-]+\.js$/.test(name))
    .map((name) => path.join(generatedDir, name)),
].sort((left, right) => path.basename(left).localeCompare(path.basename(right)))
const fragmentCode = fragmentFiles.map((file) => readFileSync(file, 'utf8')).join('\n')

// The stub only works while `useInfo` is a hoisted declaration in this scope;
// a rename or a `const` would otherwise make this file pass for the wrong
// reason (data: null forever = the fallback branch every time).
ok('the client still declares `function useInfo()` (stub target)',
  /function useInfo\s*\(/.test(fragmentCode))
ok('DatasetErrorBox resolves its diagnosis through it',
  fragmentCode.includes('const infoState = useInfo()'))

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: Symbol('Fragment'),
  Component: class { constructor(props) { this.props = props } setState() {} },
  createContext: () => ({ $$context: true, _value: null, Provider: Symbol('Provider') }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect() {},
  useMemo(factory) { return factory() },
  useCallback(callback) { return callback },
  useContext: () => null,
  useRef: (initial) => ({ current: initial ?? null }),
}
const windowStub = {
  localStorage: {
    getItem: () => null, setItem() {}, removeItem() {},
  },
  addEventListener() {}, removeEventListener() {},
  location: { href: 'http://127.0.0.1:50000/' },
}
globalThis.__NCE_INFO_PAYLOAD__ = null

const exported = new Function('require', 'window', 'document', 'navigator', `${fragmentCode}
function useInfo() {
  return { data: globalThis.__NCE_INFO_PAYLOAD__, loading: false, error: null }
}
return { ErrorBox, DatasetErrorBox, DatasetDiagnosis, DatasetClip, LegacyBackupNotice }
`)((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected client module: ${name}`)
}, windowStub, undefined, undefined)

// ---------------------------------------------------------------------------
// Render + inspect helpers (mirroring scripts/test-paper-ui.mjs)
// ---------------------------------------------------------------------------
function expand(node, depth = 0) {
  if (node === null || node === undefined || depth > 90) return node
  if (typeof node === 'string' || typeof node === 'number') return { text: String(node) }
  if (Array.isArray(node)) return node.map((child) => expand(child, depth + 1))
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    return expand(node.type({ ...(node.props || {}), children: node.children }), depth + 1)
  }
  return { ...node, children: (node.children || []).map((child) => expand(child, depth + 1)) }
}

/** Flattened nodes in document order, with the text of each class block. */
function render(element) {
  const nodes = []
  const walk = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (typeof node !== 'object') return
    const classes = typeof node.props?.className === 'string'
      ? node.props.className.split(/\s+/).filter(Boolean)
      : []
    nodes.push({ type: node.type, classes, node, text: textOf(node) })
    for (const child of node.children || []) walk(child)
  }
  walk(expand(element))
  return {
    nodes,
    /** The rendered text of every node carrying `className` (exact class match). */
    blocksOf(className) {
      return nodes.filter((entry) => entry.classes.includes(className)).map((entry) => entry.text)
    },
    /** Text of the whole tree, in document order. */
    get text() { return nodes.map((entry) => entry.text).join('') },
  }
}
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  if (node.text !== undefined && node.children === undefined) return String(node.text)
  return (node.children || []).map(textOf).join('')
}

/** First index of a node carrying `className`, for document-order checks. */
function orderOf(rendered, className) {
  return rendered.nodes.findIndex((entry) => entry.classes.includes(className))
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const RAW = "ENOENT: no such file or directory, open '/pkg/node_modules/dsh-nce/data/index.json'"
const DEAD_INFO = {
  ok: true,
  dataset: {
    source: 'none',
    dir: null,
    lessons: 0,
    skipped: [
      { source: 'bundled', reason: 'missing' },
      { source: 'package', reason: 'package-absent' },
    ],
  },
  dataErrors: { index: RAW, wordbank: null },
}
const HEALTHY_INFO = {
  ok: true,
  dataset: { source: 'bundled', dir: '/pkg/data', lessons: 144, skipped: [] },
  dataErrors: { index: null, wordbank: null },
}

const diagnosis = exported.DatasetDiagnosis(DEAD_INFO)
ok('fixture produces a diagnosis at all', diagnosis !== null)

// ---------------------------------------------------------------------------
// 1. Dead dataset: every prop reaches the right node
// ---------------------------------------------------------------------------
globalThis.__NCE_INFO_PAYLOAD__ = DEAD_INFO

{
  let retried = 0
  const rendered = render(exported.DatasetErrorBox({ error: new Error(RAW), onRetry: () => { retried += 1 } }))

  equal('title is the diagnosis title',
    rendered.blocksOf('nce-errorbox-title').join('|'), diagnosis.title)
  equal('the summary is the paragraph, not the raw error',
    rendered.blocksOf('nce-errorbox-text').join('|'), diagnosis.summary)
  equal('the clipped raw error sits in the small-type detail line',
    rendered.blocksOf('nce-errorbox-detail').join('|'), diagnosis.detail)
  ok('the raw error is not repeated in the main paragraph',
    !rendered.blocksOf('nce-errorbox-text').join('').includes('ENOENT'),
    rendered.blocksOf('nce-errorbox-text').join(''))

  const steps = rendered.blocksOf('nce-errorbox-steps')
  equal('exactly one ordered-list of steps', steps.length, 1)
  const items = rendered.nodes.filter((entry) => entry.type === 'li')
  equal('one <li> per diagnosis step', items.length, diagnosis.steps.length)
  equal('each <li> text equals its step verbatim',
    JSON.stringify(items.map((entry) => entry.text)), JSON.stringify(diagnosis.steps))
  ok('the steps still carry the fix and the issue hint',
    steps[0].includes('修法') && steps[0].includes('GitHub issue'), steps[0])

  const order = ['nce-errorbox-title', 'nce-errorbox-text', 'nce-errorbox-detail', 'nce-errorbox-steps']
    .map((name) => orderOf(rendered, name))
  ok('title → summary → detail → steps in document order',
    order.every((value, index) => value >= 0 && (index === 0 || value > order[index - 1])), JSON.stringify(order))

  const buttons = rendered.nodes.filter((entry) => entry.type === 'button')
  equal('a retry button is rendered when the caller passes onRetry', buttons.length, 1)
  equal('the button is the retry label', buttons[0]?.text, '重试')
  buttons[0]?.node.props?.onClick?.()
  equal('its onClick is the caller callback', retried, 1)

  ok('nothing renders the string "undefined" or "null"',
    !/\bundefined\b|\bnull\b/.test(rendered.text), rendered.text)
}

// ---------------------------------------------------------------------------
// 2. Healthy payload: fall back, never tell a working install to reinstall
// ---------------------------------------------------------------------------
globalThis.__NCE_INFO_PAYLOAD__ = HEALTHY_INFO

{
  const rendered = render(exported.DatasetErrorBox({ error: new Error(RAW) }))
  ok('no diagnosis is invented for a healthy payload', exported.DatasetDiagnosis(HEALTHY_INFO) === null)
  equal('no detail line is rendered', rendered.blocksOf('nce-errorbox-detail').length, 0)
  equal('no steps are rendered', rendered.blocksOf('nce-errorbox-steps').length, 0)
  ok('the plain box keeps the caller\'s raw error',
    rendered.blocksOf('nce-errorbox-text').join('').includes('ENOENT'))
  ok('the plain box keeps the generic title',
    rendered.blocksOf('nce-errorbox-title').join('').includes('加载失败'))
  ok('no "reinstall" advice leaks into a healthy install',
    !rendered.text.includes('dsh-nce-data') && !rendered.text.includes('修法'))
  equal('no retry button without onRetry',
    rendered.nodes.filter((entry) => entry.type === 'button').length, 0)
}

// ---------------------------------------------------------------------------
// 3. Unreadable payload (an older host answers 500 → data is null)
// ---------------------------------------------------------------------------
globalThis.__NCE_INFO_PAYLOAD__ = null

{
  const rendered = render(exported.DatasetErrorBox({ error: new Error(RAW), title: '课程加载失败' }))
  equal('no detail line is rendered', rendered.blocksOf('nce-errorbox-detail').length, 0)
  equal('no steps are rendered', rendered.blocksOf('nce-errorbox-steps').length, 0)
  equal('the caller title is passed through',
    rendered.blocksOf('nce-errorbox-title').join('|'), '课程加载失败')
  ok('the raw error survives', rendered.blocksOf('nce-errorbox-text').join('').includes('ENOENT'))
}

// ---------------------------------------------------------------------------
// 4. ErrorBox itself: steps/detail are optional and typed defensively
// ---------------------------------------------------------------------------
{
  const bare = render(exported.ErrorBox({ error: new Error('boom') }))
  equal('a bare ErrorBox renders no detail', bare.blocksOf('nce-errorbox-detail').length, 0)
  equal('a bare ErrorBox renders no steps', bare.blocksOf('nce-errorbox-steps').length, 0)

  const blank = render(exported.ErrorBox({ error: 'boom', detail: '', steps: [] }))
  equal('an empty detail string is not rendered', blank.blocksOf('nce-errorbox-detail').length, 0)
  equal('an empty steps array is not rendered', blank.blocksOf('nce-errorbox-steps').length, 0)

  const typed = render(exported.ErrorBox({ error: 'boom', detail: 'EACCES', steps: ['先做 A', '再做 B'] }))
  equal('an explicit detail renders once', typed.blocksOf('nce-errorbox-detail').join('|'), 'EACCES')
  equal('explicit steps render one <li> each',
    JSON.stringify(typed.nodes.filter((entry) => entry.type === 'li').map((entry) => entry.text)),
    JSON.stringify(['先做 A', '再做 B']))
}

// ---------------------------------------------------------------------------
// 5. The legacy-backup notice: a dismissable ErrorBox, not a new banner type
//
// `LegacyBackupNotice()` produces the text (locked in test-dataset-notice.mjs);
// this checks the half a learner sees — that ErrorBox really paints it, that the
// dismiss button exists and is the caller's callback, and that ordinary error
// boxes never grow a "知道了" button.
// ---------------------------------------------------------------------------
{
  const corruptPayload = {
    ok: true,
    dataset: { source: 'bundled', lessons: 144, skipped: [] },
    dataErrors: { index: null, wordbank: null },
    storage: {
      mode: 'sqlite',
      legacyFile: '/home/u/.dsh/dsh-nce/progress.json',
      dbFile: '/home/u/.dsh/dsh-nce/nce.sqlite',
      legacyMigration: { outcome: 'corrupt', backupFile: '/home/u/.dsh/dsh-nce/progress.json.corrupt-1795294443102' },
    },
  }
  const notice = exported.LegacyBackupNotice(corruptPayload)
  ok('a corrupt legacy import still produces a notice payload', notice !== null)

  let dismissed = 0
  const rendered = render(exported.ErrorBox({
    title: notice.title,
    text: notice.text,
    detail: notice.detail ?? '',
    steps: notice.steps,
    onDismiss: () => { dismissed += 1 },
  }))
  equal('the notice title is painted', rendered.blocksOf('nce-errorbox-title').join(''), notice.title)
  equal('the notice prose is painted, not just passed', rendered.blocksOf('nce-errorbox-text').join(''), notice.text)
  ok('the prose names the backup file',
    rendered.blocksOf('nce-errorbox-text').join('').includes('progress.json.corrupt-1795294443102'))
  equal('the full backup path is painted in the detail line',
    rendered.blocksOf('nce-errorbox-detail').join(''), '/home/u/.dsh/dsh-nce/progress.json.corrupt-1795294443102')
  equal('one <li> per step, verbatim',
    JSON.stringify(rendered.nodes.filter((entry) => entry.type === 'li').map((entry) => entry.text)),
    JSON.stringify(notice.steps))

  const buttons = rendered.nodes.filter((entry) => entry.type === 'button')
  equal('the notice carries exactly one button (dismiss)', buttons.length, 1)
  equal('that button says how to make the notice go away', buttons[0]?.text, '知道了')
  buttons[0]?.node.props?.onClick?.()
  equal('its onClick is the caller callback', dismissed, 1)
  ok('no retry button is invented for the notice', buttons.every((entry) => entry.text !== '重试'))
  ok('nothing renders a bare undefined/null',
    !/\bundefined\b|\bnull\b/.test(rendered.text), rendered.text)

  // The failure boxes predate this prop: they must not sprout a dismiss button.
  const plain = render(exported.ErrorBox({ error: 'boom', onRetry: () => {} }))
  ok('a plain error box has no dismiss button',
    plain.nodes.filter((entry) => entry.type === 'button').map((entry) => entry.text).join('|') === '重试')
}

// ---------------------------------------------------------------------------
// 6. Wiring guard: the home page must actually mount the notice
//
// Rendering `HomePage` needs the whole app context (nav store, index fetch, IPC),
// which this offline harness does not have. So this part is a source guard, not a
// render test — it fails loudly if the notice is computed and then dropped, and
// it pins that dismissal is keyed by the backup file (a second corrupt file must
// not be hidden by the first dismissal).
// ---------------------------------------------------------------------------
{
  const home = readFileSync(path.join(clientDir, '40-home.js'), 'utf8')
  ok('the home page computes the legacy-backup notice', home.includes('LegacyBackupNotice('))
  ok('the home page passes a dismiss handler into ErrorBox', /onDismiss:\s*\(\)\s*=>/.test(home))
  ok('the notice is rendered through ErrorBox', /h\(ErrorBox,\s*\{/.test(home))
  ok('dismissal is keyed by the backup file, not a single flag',
    /legacy-backup:\$\{(backupNotice\?\.)?backupFile/.test(home), home.match(/legacy-backup[^\n]*/)?.[0])
  ok('the key is read on render (survives a panel remount)', home.includes('readUiFlag(noticeKey)'))
  ok('the key is written on dismiss', /writeUiFlag\(noticeKey,\s*true\)/.test(home))
  ok('the notice is not shown while there is nothing to say',
    home.includes('backupNotice !== null && noticeDismissed === false'))
  const ui = readFileSync(path.join(clientDir, '07-ui.js'), 'utf8')
  ok('ErrorBox renders the dismiss button only when asked',
    /props\.onDismiss !== undefined \? h\(Btn/.test(ui))
  ok('the dismiss button is labelled for humans', ui.includes("'知道了'"))
}

console.log(`test-dataset-errorbox: ok — ${checks} checks passed`)
