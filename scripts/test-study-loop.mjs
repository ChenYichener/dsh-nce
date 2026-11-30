/**
 * Study-loop tests (client half).
 *
 * The panel is organised around a learning loop instead of a content library:
 * 今日 says what to do now, each lesson is walked stage by stage (盲听 → 听写 →
 * 精读 → 跟读 → 回译 → 练习), and finished lessons come back as 课文回顾 on an
 * expanding ladder. This harness loads the real fragments with fake React
 * hooks + a fake store and locks:
 *
 *   - the pure model: stage plans by lesson parity, legacy lessons, the review
 *     queue, word-level dictation scoring, the habit chain and the forecast;
 *   - the lesson page opens unfinished lessons in the loop and finished ones as
 *     reference; `loop:<stage>` deep links land on that stage; every stage renders;
 *   - 今日 orders review before new material and offers the 2-minute version;
 *   - 课文回顾 renders listen → recall → rate for a due lesson.
 *
 * Usage: node scripts/test-study-loop.mjs
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clientDir = path.join(root, 'src/client')
const generatedDir = path.join(clientDir, 'generated')
const dataDir = path.join(root, 'data')

const failures = []
let checks = 0
function check(name, condition, detail) {
  checks += 1
  if (!condition) failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}
function equal(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

const fragmentCode = [
  ...readdirSync(clientDir).filter((name) => /^\d{2}-[\w.-]+\.js$/.test(name) && name !== '99-entry.js').map((name) => path.join(clientDir, name)),
  ...readdirSync(generatedDir).filter((name) => /^\d{2}-[\w.-]+\.js$/.test(name)).map((name) => path.join(generatedDir, name)),
].sort((left, right) => path.basename(left).localeCompare(path.basename(right)))
  .map((file) => readFileSync(file, 'utf8')).join('\n')

const lessonOdd = JSON.parse(readFileSync(path.join(dataDir, 'lessons', 'lesson-011.json'), 'utf8'))
const lessonFirst = JSON.parse(readFileSync(path.join(dataDir, 'lessons', 'lesson-001.json'), 'utf8'))
const lessonEven = JSON.parse(readFileSync(path.join(dataDir, 'lessons', 'lesson-012.json'), 'utf8'))
const indexFixture = JSON.parse(readFileSync(path.join(dataDir, 'index.json'), 'utf8'))
const DAY = 86_400_000
const NOW = Date.now()

// ---------------------------------------------------------------------------
// Fake browser, React and store
// ---------------------------------------------------------------------------
const storage = new Map()
let navState = { page: 'home', lessonId: 11, tab: '' }
let currentLesson = lessonOdd
const calls = []
const fakeNce = {
  get nav() { return navState },
  go: (page) => calls.push(['go', page]),
  openLesson: (id, tab) => calls.push(['openLesson', id, tab]),
  clearLessonTab() {},
  progress: null,
  progressError: null,
  reloadProgress() {},
  updateLesson: async () => ({}),
  starWord: async () => ({}),
  gradeWord: async () => ({}),
  saveVideo: async () => '',
  studyStage: async (...args) => { calls.push(['studyStage', ...args]); return { mastered: false } },
  rateLessonReview: async (...args) => { calls.push(['rate', ...args]); return {} },
  enrollLessons: async (ids) => { calls.push(['enroll', ids]); return ids },
  saveGoal: async (goal) => goal,
}
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: Symbol('Fragment'),
  Component: class { constructor(props) { this.props = props } setState() {} },
  createContext: () => ({ $$context: true, _value: fakeNce, Provider: Symbol('Provider') }),
  useContext: (context) => context?._value ?? null,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect() {},
  useLayoutEffect() {},
  useMemo(factory) { return factory() },
  useCallback(callback) { return callback },
  useRef: (initial) => ({ current: initial ?? null }),
}
const windowStub = {
  localStorage: {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  location: { href: 'http://127.0.0.1:50000/' },
}
const exported = new Function(
  'require', 'window', 'document', 'navigator', '__LESSON__', '__INDEX__',
  `${fragmentCode}
  useLesson = () => ({ data: __LESSON__(), loading: false, error: null, reload() {} })
  useIndex = () => ({ data: { index: __INDEX__ }, loading: false, error: null, reload() {} })
  useWordbank = () => ({ data: { wordbank: { words: [{ key: 'whose', word: 'whose', firstLesson: 11 }] } }, loading: false, error: null })
  useMistakeCount = () => 3
  return {
    stagesForLesson, lessonStudyOf, lessonReviewQueue, unscheduledDoneLessons, compareSentence, missedWords,
    activeDaySet, weekStrip, chainCalendar, currentChain, missedOnce, bookForecast, studySentences, recapPick,
    LessonPage, StudyFlow, TodayPage, RecapPage,
  }
`,
)((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected client module: ${name}`)
}, windowStub, undefined, undefined, () => currentLesson, indexFixture)

function expand(node, depth = 0) {
  if (node === null || node === undefined || depth > 150) return node
  if (typeof node === 'string' || typeof node === 'number') return { text: String(node) }
  if (Array.isArray(node)) return node.map((child) => expand(child, depth + 1))
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    const props = { ...(node.props || {}), children: node.children }
    const rendered = node.type.prototype?.render ? new node.type(props).render() : node.type(props)
    return expand(rendered, depth + 1)
  }
  return { ...node, children: (node.children || []).map((child) => expand(child, depth + 1)) }
}
function collect(node, visit, depth = 0) {
  if (node === null || node === undefined || depth > 200) return
  if (Array.isArray(node)) { for (const child of node) collect(child, visit, depth + 1); return }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children || []) collect(child, visit, depth + 1)
}
function render(element) {
  const tree = expand(element)
  const texts = []
  const classes = new Set()
  const buttons = []
  collect(tree, (node) => {
    if (node.text !== undefined) texts.push(node.text)
    const className = typeof node.props?.className === 'string' ? node.props.className : ''
    for (const name of className.split(/\s+/)) if (name !== '') classes.add(name)
    if (node.type === 'button' && typeof node.props.onClick === 'function') {
      const label = []
      collect(node, (item) => { if (item.text !== undefined) label.push(item.text) })
      buttons.push({ label: label.join(''), node })
    }
  })
  const all = texts.join('|')
  return { tree, texts, all, classes, buttons, has: (value) => all.includes(value), button: (label) => buttons.find((item) => item.label.includes(label)), exact: (label) => buttons.find((item) => item.label === label) }
}
const h = React.createElement

// ---------------------------------------------------------------------------
// 1. Pure model
// ---------------------------------------------------------------------------
{
  equal('odd lesson: six stages', exported.stagesForLesson(11), ['listen', 'dictation', 'intensive', 'shadow', 'backtrans', 'exercise'])
  equal('even lesson: drill stages only', exported.stagesForLesson(12), ['dictation', 'intensive', 'exercise'])

  const progress = {
    lessons: { 3: { status: 'done', steps: {} }, 11: { status: 'learning', steps: {} } },
    study: {
      lessons: {
        11: { stages: { listen: NOW - 1000, dictation: NOW - 500 }, scores: { dictation: 85 }, masteredAt: 0, review: null },
        5: { stages: {}, scores: {}, masteredAt: NOW - 5 * DAY, review: { step: 1, due: NOW - DAY, last: 0, count: 1, lapses: 0 } },
        7: { stages: {}, scores: {}, masteredAt: NOW - 5 * DAY, review: { step: 0, due: NOW - 2 * DAY, last: 0, count: 0, lapses: 0 } },
        9: { stages: {}, scores: {}, masteredAt: NOW - 5 * DAY, review: { step: 2, due: NOW + 3 * DAY, last: 0, count: 2, lapses: 0 } },
      },
      days: {},
      goal: { weeklyDays: 5, cue: '', action: '' },
    },
  }
  const loop = exported.lessonStudyOf(progress, 11)
  equal('loop: done stages and next stage', [loop.doneCount, loop.next], [2, 'intensive'])
  const legacy = exported.lessonStudyOf(progress, 3)
  equal('legacy finished lesson counts as walked through', [legacy.legacyDone, legacy.mastered, legacy.doneCount, legacy.next], [true, true, 6, ''])
  equal('review queue: due lessons only, oldest first', exported.lessonReviewQueue(progress, NOW).map((item) => item.id), [7, 5])
  equal('finished lessons without a review are offered for enrolment', exported.unscheduledDoneLessons(progress), [3])

  const perfect = exported.compareSentence("It's not my shirt.", 'it is not my shirt')
  equal('dictation: case, punctuation and contractions are not scored', [perfect.score, perfect.correct, perfect.total], [100, 5, 5])
  const typo = exported.compareSentence('Is this your shirt, Dave?', 'Is this you shirt dave')
  equal('dictation: a misspelling is one wrong word', typo.parts.map((part) => part.kind), ['ok', 'ok', 'wrong', 'ok', 'ok'])
  equal('dictation: score reflects the wrong word', typo.score, 80)
  const missing = exported.compareSentence('Whose shirt is that?', 'shirt is that')
  equal('dictation: a missed word is marked', missing.parts[0], { kind: 'miss', word: 'whose' })
  equal('dictation: an empty answer scores zero', exported.compareSentence('Thank you very much.', '').score, 0)
  equal('missed words feed the spelling list (≥3 letters)', exported.missedWords([typo, missing]), ['your', 'whose'])

  const today = new Date(NOW)
  const key = (offset) => {
    const date = new Date(today)
    date.setHours(12, 0, 0, 0)
    date.setDate(date.getDate() + offset)
    const pad = (value) => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }
  const active = exported.activeDaySet({ history: { [key(-1)]: 4, [key(-9)]: 0 }, study: { days: { [key(-2)]: 1, [key(-3)]: 2 } } })
  equal('active days merge word reviews and loop steps', [...active].sort(), [key(-3), key(-2), key(-1)])
  equal('chain counts back from yesterday while today is still open', exported.currentChain(active, NOW), 3)
  check('never miss twice: not triggered after one missed day', exported.missedOnce(active, NOW) === false)
  const lapsed = exported.activeDaySet({ history: { [key(-2)]: 1 } })
  check('never miss twice: yesterday missed after an active day', exported.missedOnce(lapsed, NOW) === true)
  const week = exported.weekStrip(active, NOW)
  equal('week strip is Monday-first with today marked once', [week.length, week[0].label, week.filter((day) => day.today).length], [7, '一', 1])
  const calendar = exported.chainCalendar(active, NOW, 16)
  equal('chain calendar is 16 × 7 with today inside', [calendar.length, calendar.every((col) => col.length === 7), calendar.flat().filter((day) => day.today).length], [16, true, 1])

  const forecast = exported.bookForecast({
    lessons: Object.fromEntries(Array.from({ length: 14 }, (_, index) => [String(index + 1), { status: 'done', updatedAt: NOW - index * DAY }])),
  }, 144, NOW)
  equal('forecast: pace from the last 14 days', [forecast.done, forecast.remaining, forecast.perWeek], [14, 130, 7])
  check('forecast: a finish date is projected', /^\d{4}-\d{2}-\d{2}$/.test(forecast.finish), forecast.finish)
  equal('forecast: no recent pace → no fake date', exported.bookForecast({ lessons: {} }, 144, NOW).finish, '')

  const lines = exported.studySentences(lessonOdd)
  check('study sentences come from the dialogue', lines.length === lessonOdd.dialogue.length && lines[0].en !== '')
  const pickA = exported.recapPick(lines, 11, '2026-11-23')
  equal('recap picks 3 lines, stable for the same day', [pickA.length, JSON.stringify(exported.recapPick(lines, 11, '2026-11-23')) === JSON.stringify(pickA)], [3, true])
}

// ---------------------------------------------------------------------------
// 2. Lesson page: loop vs reference, deep links, every stage renders
// ---------------------------------------------------------------------------
const renderFlow = (lesson, startStage) => h(exported.StudyFlow, { lesson, startStage })
{
  fakeNce.progress = { lessons: {}, words: {}, study: { lessons: {}, days: {}, goal: { weeklyDays: 5, cue: '', action: '' } } }
  navState = { page: 'home', lessonId: 11, tab: '' }
  currentLesson = lessonOdd
  const page = render(h(exported.LessonPage, { embedded: true, renderFlow }))
  check('unfinished lesson opens in the loop', page.classes.has('nce-flow') && !page.classes.has('nce-lesson-anchors'))
  check('mode switch offers loop + reference', page.has('学习闭环') && page.has('全课资料'))
  check('stepper lists all six stages', ['盲听', '听写', '精读', '跟读', '回译', '练习'].every((label) => page.has(label)))
  check('first stage is blind listening, with its reason', page.has('不看原文听 3 遍') && page.has('先听后说'))
  check('blind listening hides the text by default', !page.has(lessonOdd.dialogue[0].en))

  navState = { page: 'home', lessonId: 11, tab: 'loop:backtrans' }
  const deep = render(h(exported.LessonPage, { embedded: true, renderFlow }))
  check('loop:<stage> deep link opens that stage', deep.has('回译：看中文写回英文'))
  check('back-translation shows the Chinese prompt', deep.has(lessonOdd.dialogue.find((line) => line.zh)?.zh ?? '∅'))

  navState = { page: 'home', lessonId: 11, tab: 'exercise' }
  const anchored = render(h(exported.LessonPage, { embedded: true, renderFlow }))
  check('an anchor deep link opens the reference page', anchored.classes.has('nce-lesson-anchors') && !anchored.classes.has('nce-flow'))

  for (const stage of ['listen', 'dictation', 'intensive', 'shadow', 'backtrans', 'exercise']) {
    let error = null
    try {
      render(h(exported.StudyFlow, { lesson: lessonOdd, startStage: stage }))
    } catch (failure) {
      error = failure
    }
    check(`stage ${stage} renders`, error === null, error?.stack)
  }

  calls.length = 0
  const listen = render(h(exported.StudyFlow, { lesson: lessonOdd, startStage: 'listen' }))
  listen.button('完成「盲听」').node.props.onClick()
  equal('finishing a stage calls study/stage', calls.find((call) => call[0] === 'studyStage')?.slice(1, 4), [11, 'listen', true])

  fakeNce.progress = { lessons: { 11: { status: 'done', steps: {} } }, words: {}, study: { lessons: {}, days: {}, goal: { weeklyDays: 5, cue: '', action: '' } } }
  navState = { page: 'home', lessonId: 11, tab: '' }
  const finished = render(h(exported.LessonPage, { embedded: true, renderFlow }))
  check('finished lesson opens as reference', finished.classes.has('nce-lesson-anchors') && !finished.classes.has('nce-flow'))

  currentLesson = lessonEven
  fakeNce.progress = { lessons: {}, words: {}, study: { lessons: {}, days: {}, goal: { weeklyDays: 5, cue: '', action: '' } } }
  navState = { page: 'home', lessonId: 12, tab: '' }
  const even = render(h(exported.LessonPage, { embedded: true, renderFlow }))
  check('even lesson starts at dictation and has no 盲听/跟读/回译', even.has('听写：') && !even.has('盲听') && !even.has('回译'))
  currentLesson = lessonOdd
}

// ---------------------------------------------------------------------------
// 3. 今日 and 课文回顾
// ---------------------------------------------------------------------------
{
  fakeNce.progress = {
    lessons: { 1: { status: 'done', steps: {}, updatedAt: NOW - DAY, lastVisit: NOW - DAY }, 2: { status: 'learning', steps: {}, updatedAt: NOW, lastVisit: NOW } },
    words: {},
    history: {},
    streak: { lastDay: '', days: 0, totalDays: 0 },
    study: {
      lessons: { 1: { stages: {}, scores: {}, masteredAt: NOW - 3 * DAY, review: { step: 0, due: NOW - 1000, last: 0, count: 0, lapses: 0 } } },
      days: {},
      goal: { weeklyDays: 5, cue: '', action: '' },
    },
  }
  calls.length = 0
  const today = render(h(exported.TodayPage, null))
  const reviewAt = today.all.indexOf('课文回顾 1 课')
  const newAt = today.all.indexOf('新课：第 2 课')
  check('今日 lists the due lesson review', reviewAt >= 0)
  check('今日 lists the next lesson with its next stage', newAt >= 0 && today.has('下一步「听写」'))
  check('review comes before new material', reviewAt >= 0 && newAt > reviewAt)
  check('mistakes are part of the plan', today.has('错题回炉'))
  check('the 2-minute version is offered', today.has('2 分钟版本'))
  check('an empty habit anchor asks for a when-then plan', today.has('当') && today.has('，我就'))
  check('the methodology is one click away', today.has('为什么这样安排'))
  today.button('开始回顾').node.props.onClick()
  today.exact('开始').node.props.onClick()
  equal('task buttons route to recap and the lesson loop', calls.filter((call) => call[0] === 'go' || call[0] === 'openLesson'), [['go', 'recap'], ['openLesson', 2, 'loop:dictation']])

  currentLesson = lessonFirst
  const recap = render(h(exported.RecapPage, null))
  check('课文回顾 shows the due lesson', recap.has('第 1 课'))
  check('课文回顾 has listen → recall → rate', recap.has('盲听一遍') && recap.has('这一课还记得多少') && ['忘了', '模糊', '记得', '轻松'].every((label) => recap.has(label)))
  calls.length = 0
  recap.button('记得').node.props.onClick()
  equal('rating calls study/review', calls[0], ['rate', 1, 'good'])

  fakeNce.progress = { ...fakeNce.progress, study: { ...fakeNce.progress.study, lessons: {} } }
  const empty = render(h(exported.RecapPage, null))
  check('an empty review queue explains the ladder', empty.has('1、3、7、14、30、60 天'))
}

if (failures.length > 0) {
  console.error(`test-study-loop: ${failures.length} failure(s)`)
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
console.log(`test-study-loop: ok — ${checks} checks passed`)
