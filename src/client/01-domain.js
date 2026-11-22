// Layer: 01 domain — depends on: 00-platform (`normWord`) only; no React, DOM, storage or network.
// Pure lesson/word view-models, the fixed lesson metadata and the COPY strings.

/**
 * The three study steps a lesson tracks. The single-page lesson merges video,
 * text, words, grammar and the exercise paper, so 预习 / 复习 are no longer part
 * of it: only 单词 / 语法 / 练习 can be ticked, and selecting 已学习 in the
 * course list ticks all three.
 */
const LESSON_STEPS = [
  { id: 'words', label: '单词' },
  { id: 'grammar', label: '语法' },
  { id: 'exercise', label: '练习' },
]

/** Anki-style grade buttons: Again / Hard / Good / Easy. */
const GRADES = [
  { id: 'again', label: '重来', hint: '1 分钟后', tone: 'again' },
  { id: 'hard', label: '困难', hint: '10 分钟后', tone: 'hard' },
  { id: 'good', label: '良好', hint: '明天', tone: 'good' },
  { id: 'easy', label: '简单', hint: '4 天后', tone: 'easy' },
]

/** Split a printed answer into the question / answer rows the book rules for 提问并回答 exercises. */
function paperAskAnswerRows(segments) {
  const text = (Array.isArray(segments) ? segments : []).map((segment) => String(segment ?? '').trim()).filter(Boolean).join(' ')
    .replace(/\s*\/\s*(?=[A-Z("'])/g, ' ')
  const rows = []
  for (const sentence of text.split(/(?<=[.?!])\s+(?=[A-Z("'])/).map((part) => part.trim()).filter(Boolean)) {
    if (sentence.endsWith('?') || rows.length === 0 || rows[rows.length - 1].endsWith('?')) rows.push(sentence)
    else rows[rows.length - 1] += ` ${sentence}`
  }
  return rows
}

const COPY = {
  panel: 'NCE',
  panelSub: '新概念英语 1',
  home: '课程',
  plan: '计划',
  words: '记忆卡',
  review: '复习',
  phonetics: '音标',
  lessons: '课程',
}

/** Human due hint for a card. */
function dueLabel(card) {
  if (card === null || typeof card !== 'object' || card.state === 0) return '新卡'
  const at = Date.parse(card.due)
  if (!Number.isFinite(at)) return '新卡'
  const days = Math.ceil((at - Date.now()) / 86_400_000)
  if (at <= Date.now()) return '待复习'
  if (days <= 1) return '今天稍后'
  return `${days} 天后`
}

function lessonTitle(lesson) {
  if (lesson === null || lesson === undefined) return ''
  const en = String(lesson.titleEn ?? '').trim()
  const zh = String(lesson.titleZh ?? '').trim()
  if (en !== '' && zh !== '') return `${en} · ${zh}`
  return en || zh || `第 ${lesson.id ?? ''} 课`
}

const DONE_STEP_KEYS = LESSON_STEPS.map((step) => step.id)

/** Normalize one lesson's progress with defaults for a missing entry. */
function lessonStateOf(progress, id) {
  const raw = progress !== null && progress !== undefined && progress.lessons !== null && progress.lessons !== undefined
    ? progress.lessons[String(id)] ?? progress.lessons[id]
    : undefined
  const steps = {}
  for (const key of DONE_STEP_KEYS) steps[key] = raw?.steps?.[key] === true
  const doneSteps = DONE_STEP_KEYS.filter((key) => steps[key]).length
  // Three study states: never opened (unseen), in progress, finished.
  const state = raw?.status === 'done' ? 'done' : raw !== undefined ? 'learning' : 'unseen'
  return {
    state,
    status: state === 'done' ? 'done' : 'learning',
    steps,
    doneSteps,
    updatedAt: Number(raw?.updatedAt) || 0,
    lastVisit: Number(raw?.lastVisit) || 0,
  }
}

function doneLessonCount(progress) {
  if (progress === null || progress === undefined || progress.lessons === undefined) return 0
  return Object.values(progress.lessons).filter((item) => item?.status === 'done').length
}

/** Lessons the learner has started; a fresh profile unlocks lesson 1. */
function startedLessonIds(progress) {
  const ids = new Set()
  for (const [id, entry] of Object.entries(progress?.lessons ?? {})) {
    const value = Number(id)
    if (Number.isInteger(value) && value > 0 && entry !== null && typeof entry === 'object') ids.add(value)
  }
  if (ids.size === 0) ids.add(1)
  return [...ids].sort((left, right) => left - right)
}

/** A word joins the review rotation once any of its lessons has been started. */
function isWordUnlocked(word, startedSet) {
  const first = Number(word?.firstLesson)
  if (Number.isInteger(first) && startedSet.has(first)) return true
  const lessons = Array.isArray(word?.lessons) ? word.lessons : []
  return lessons.some((id) => startedSet.has(Number(id)))
}

/** First not-yet-started lesson that holds locked new words (0 = none). */
function nextUnlockLessonId(words, startedSet) {
  const maxStarted = startedSet.size === 0 ? 1 : Math.max(...startedSet)
  let best = 0
  for (const word of words) {
    const first = Number(word?.firstLesson)
    if (!Number.isInteger(first) || first <= maxStarted || startedSet.has(first)) continue
    if (best === 0 || first < best) best = first
  }
  return best
}

/** Words whose card is due now (or new cards not seen yet are excluded). */
function dueWordCount(progress, wordbank) {
  if (progress === null || progress === undefined || wordbank === null || wordbank === undefined) return 0
  const words = Array.isArray(wordbank.words) ? wordbank.words : []
  const now = Date.now()
  let count = 0
  for (const word of words) {
    const key = word?.key ?? normWord(word?.word)
    const card = progress.words?.[key]?.srs
    if (card === undefined || card === null) continue
    if (card.state === 0) continue
    const at = Date.parse(card.due)
    if (Number.isFinite(at) && at <= now) count += 1
  }
  return count
}

/** Bilibili / YouTube watch URLs → embeddable player URLs; null otherwise. */
function videoEmbedUrl(rawUrl) {
  const url = String(rawUrl ?? '').trim()
  if (url === '') return null
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./, '')
    if (host === 'bilibili.com' || host === 'm.bilibili.com') {
      const match = /BV[0-9A-Za-z]+/.exec(parsed.pathname)
      if (match !== null) {
        const part = Number(parsed.searchParams.get('p') ?? parsed.searchParams.get('page') ?? '')
        const suffix = Number.isFinite(part) && part > 0 ? `&page=${Math.round(part)}` : ''
        return `https://player.bilibili.com/player.html?bvid=${match[0]}${suffix}&high_quality=1&autoplay=0`
      }
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const id = parsed.searchParams.get('v')
      if (id !== null && id !== '') return `https://www.youtube.com/embed/${id}`
    }
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1)
      if (id !== '') return `https://www.youtube.com/embed/${id}`
    }
  } catch {
    return null
  }
  return null
}

function LessonArray(value) {
  return Array.isArray(value) ? value : []
}

// ---- dataset health (the client view of `/api/info`) ----------------------
//
// `/api/info` is the only op that still answers when the dataset is dead (see
// P3-3): it carries `dataset.source:'none'` plus a `dataErrors` entry per file.
// Those helpers turn that payload into the two things a stuck learner needs —
// what broke, and what to do — instead of a bare `ENOENT: no such file`. Pure
// on purpose (no fetch, no React) so the notice can be unit-tested directly.

/** Why the host skipped a fallback level, in the learner's words. */
const DATASET_SKIP_REASONS = {
  missing: '这里没有 index.json',
  unreadable: '文件读不出来（权限或已损坏）',
  unparseable: 'index.json 不是合法 JSON',
  'not-an-index': 'index.json 里没有 lessons 数组',
  'no-lessons': 'index.json 的 lessons 是空的',
  'package-absent': '依赖包没有安装',
}

/** The three levels the host tries, in its own order. */
const DATASET_SOURCE_LABELS = {
  env: '环境变量 DSH_NCE_DATA_DIR',
  bundled: '插件自带 data/',
  package: 'dsh-nce-data 数据包',
}

/** One long path/stack line must not push the fix off the screen. */
const DATASET_DETAIL_MAX = 140

function DatasetClip(message) {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim()
  return text.length > DATASET_DETAIL_MAX ? `${text.slice(0, DATASET_DETAIL_MAX)}…` : text
}

/**
 * Turn an `/api/info` payload into a diagnosis, or `null` when the dataset is
 * healthy — or when there is no payload yet (an older host answers 500, so
 * callers then keep their plain error box).
 *
 * @param {unknown} info
 * @returns {null | { title: string, summary: string, detail: string | null, steps: string[] }}
 */
function DatasetDiagnosis(info) {
  if (info === null || typeof info !== 'object') return null
  const dataset = info.dataset !== null && typeof info.dataset === 'object' ? info.dataset : null
  const errors = info.dataErrors !== null && typeof info.dataErrors === 'object' ? info.dataErrors : null
  const indexError = errors !== null && typeof errors.index === 'string' && errors.index !== '' ? errors.index : null
  const bankError = errors !== null && typeof errors.wordbank === 'string' && errors.wordbank !== '' ? errors.wordbank : null
  const empty = dataset !== null && dataset.source === 'none'
  // The index is the panel's only way in: if it cannot be read now, nothing
  // renders, whatever the startup probe said.
  if (!empty && indexError === null) return null

  const skipped = dataset !== null && Array.isArray(dataset.skipped) ? dataset.skipped : []
  const steps = skipped.map((level) => {
    const source = DATASET_SOURCE_LABELS[level?.source] ?? String(level?.source ?? '未知位置')
    const reason = DATASET_SKIP_REASONS[level?.reason] ?? String(level?.reason ?? '原因未知')
    return `${source}：${reason}`
  })
  if (bankError !== null) steps.push(`单词数据：${DatasetClip(bankError)}`)
  // `<profile>` is not decoration: `dsh plugin` refuses to run without --profile
  // (it forwards to pnpm inside one profile dir), so a fix line that omits the
  // flag hands the user a command that exits before doing anything.
  steps.push('修法：先 `dsh plugin --profile <你的 profile> remove dsh-nce`，再 `dsh plugin --profile <你的 profile> add dsh-nce`，确认依赖 dsh-nce-data 一起装上了。')
  steps.push('还是打不开，把上面几行贴到 GitHub issue（搜 dsh-nce）就能定位。')

  return {
    title: '课程数据没有加载出来',
    summary: empty
      ? '三级回退全部失败：插件自带 data/、dsh-nce-data 数据包、DSH_NCE_DATA_DIR 都没有可用的课程索引。'
      : '课程索引在启动之后读不到了，文件可能被移动或删除。',
    detail: indexError === null ? null : DatasetClip(indexError),
    steps,
  }
}

/**
 * Last path segment, for both `/` and `\` (the host path may be a Windows one).
 * @param {unknown} filePath
 */
function FileLeaf(filePath) {
  const text = String(filePath ?? '').trim()
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return cut === -1 ? text : text.slice(cut + 1)
}

/**
 * What to say when the one-time legacy import found a `progress.json` it could
 * not parse and renamed it aside.
 *
 * The rename is invisible by design: the panel just starts empty, the API still
 * answers 200, and the only trace is a timestamped file on disk. A learner who
 * opens the panel one day and finds their lessons gone has no way to learn that
 * their data is still there — this notice is that way.
 *
 * Returns `null` for every other outcome, including a healthy install, a
 * successful migration, and an older host with no `storage` block at all: nobody
 * is told about a backup that does not exist.
 *
 * @param {unknown} info `/api/info` payload
 * @returns {null | { title: string, text: string, detail: string | null, steps: string[], backupFile: string | null }}
 */
function LegacyBackupNotice(info) {
  if (info === null || typeof info !== 'object') return null
  const storage = info.storage !== null && typeof info.storage === 'object' ? info.storage : null
  if (storage === null) return null
  const migration = storage.legacyMigration !== null && typeof storage.legacyMigration === 'object'
    ? storage.legacyMigration
    : null
  if (migration === null || migration.outcome !== 'corrupt') return null
  const backupFile = typeof migration.backupFile === 'string' && migration.backupFile.trim() !== ''
    ? migration.backupFile.trim()
    : null
  const legacyFile = typeof storage.legacyFile === 'string' && storage.legacyFile.trim() !== ''
    ? storage.legacyFile.trim()
    : null
  const steps = []
  if (backupFile !== null) {
    steps.push(`旧文件没有被覆盖：字节原样保留，只是改名为 ${FileLeaf(backupFile)}。`)
    steps.push(`它就在进度文件旁边（同一个目录），完整路径见上面那行。`)
    steps.push('要找回里面的进度：按 docs/PERSISTENCE.md 的「备份 / 恢复 / 重置」操作。')
  } else {
    steps.push(`没能另存一份（可能没有写权限），原文件没有被删除：${DatasetClip(legacyFile ?? '进度文件同目录')}。`)
  }
  steps.push('不确定怎么弄：把这条提示连同文件名贴到 GitHub issue（搜 dsh-nce）里。')

  return {
    title: '旧进度文件读不出来，已另存一份',
    text: backupFile === null
      ? '这次从空进度开始。旧进度文件读不出来，也没能另存一份。'
      : `这次从空进度开始。旧进度文件读不出来，已原样另存为 ${FileLeaf(backupFile)}，数据没有丢。`,
    detail: backupFile === null ? null : DatasetClip(backupFile),
    steps,
    backupFile,
  }
}

/**
 * What to say when the progress store on disk belongs to a *different* runtime.
 *
 * The store is picked by capability, not by the learner: `node:sqlite` ships
 * from Node 22.5, so the same profile opened under Node 20 reads
 * `progress.json` and silently ignores `nce.sqlite`, where the real progress is.
 * The panel simply starts at zero — indistinguishable from "my progress is
 * gone" — and studying then writes a second store, forking the two for good.
 *
 * Silence is the default: `unreadable` is `null` on a healthy install and on any
 * host older than 0.1.2, and an older host must not be told to reinstall.
 *
 * @param {object|null} info `/api/info` payload
 * @returns {{title: string, text: string, detail: string|null, steps: string[], noticeKey: string}|null}
 */
function StorageMismatchNotice(info) {
  if (info === null || typeof info !== 'object') return null
  const storage = info.storage !== null && typeof info.storage === 'object' ? info.storage : null
  const other = storage?.unreadable
  if (other === null || typeof other !== 'object') return null
  const backend = other.backend === 'sqlite' || other.backend === 'json' ? other.backend : null
  const file = typeof other.file === 'string' && other.file.trim() !== '' ? other.file.trim() : null
  const bytes = Number(other.bytes)
  if (backend === null || file === null || Number.isFinite(bytes) === false || bytes <= 0) return null
  const size = bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`
  const currentFile = typeof storage.file === 'string' && storage.file.trim() !== '' ? storage.file.trim() : null
  const noticeKey = `store-mismatch:${backend}:${file}:${bytes}`

  if (backend === 'sqlite') {
    return {
      title: '进度存在 SQLite 里，当前 Node 读不到',
      text: `这次从空进度开始，但进度没有丢：之前用 Node 22.5 以上写下的那份在 ${FileLeaf(file)}（${size}）里。`,
      detail: DatasetClip(file),
      steps: [
        currentFile === null
          ? '先别在这个 Node 版本里继续写：一写就会另建一份进度文件，两套存储从此分叉。'
          : `先别在这个 Node 版本里继续写：一写就会新建 ${FileLeaf(currentFile)}，两套存储从此分叉。`,
        '换回 Node 22.5 或更新版本再打开面板（node -v 看一眼），这份进度会被照常读出来。',
        '要立刻接着学：先把整个进度目录复制一份备份，见 docs/PERSISTENCE.md。',
        '不确定怎么弄：把这条提示连同文件名贴到 GitHub issue（搜 dsh-nce）里。',
      ],
      noticeKey,
    }
  }

  return {
    title: '有一份 JSON 进度没有被读进来',
    text: `当前用的是 SQLite 进度库；同一目录下还有一份 ${FileLeaf(file)}（${size}），由没有 SQLite 的 Node 写下，里面可能还有更新的进度。`,
    detail: DatasetClip(file),
    steps: [
      '别删它：那份文件是唯一的副本，删了就真的没有了。',
      '不会自动合并（自动合并会静默覆盖掉两边之一）：先备份整个进度目录，再按 docs/PERSISTENCE.md 的说明处理。',
      '不确定怎么弄：把这条提示连同文件名贴到 GitHub issue（搜 dsh-nce）里。',
    ],
    noticeKey,
  }
}
