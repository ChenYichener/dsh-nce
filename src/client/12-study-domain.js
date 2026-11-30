// Layer: 12 study domain — depends on: 00-platform (`dayKey`, `clamp`), 01-domain (`lessonStateOf`); pure, no React/DOM/storage/network.
// The learning-loop model the panel is organised around: loop stages and the
// method behind each, lesson-level spaced review, dictation / back-translation
// scoring, the habit chain and the finish-date forecast.

/**
 * One lesson = one loop. Order follows the most-agreed NCE routine (盲听 →
 * 听写 → 精读 → 跟读 → 回译 → 练习) and Alexander's own preface: 先听后说、
 * 先说后读、先读后写. Each stage names the evidence it leans on, so the panel
 * can say *why* instead of only *what*.
 */
const STUDY_STAGE_META = {
  listen: {
    id: 'listen', label: '盲听', icon: 'headphones', minutes: 5,
    goal: '不看原文听 3 遍，先抓大意',
    why: '先听后说：先让耳朵接触完整语流，再看文字（亚历山大前言；Krashen 可理解输入）。',
  },
  dictation: {
    id: 'dictation', label: '听写', icon: 'pen', minutes: 10,
    goal: '逐句听写，对照原文标出听错 / 拼错的词',
    why: '主动注意到「差距」才会学进去（Schmidt 注意假说）；同时练听力和拼写。',
  },
  intensive: {
    id: 'intensive', label: '精读', icon: 'book', minutes: 15,
    goal: '看视频 + 课文 + 生词 + 语法，逐句弄懂',
    why: '先理解再记忆：不理解的死记会很快遗忘（避雷清单第 2 条）。',
  },
  shadow: {
    id: 'shadow', label: '跟读', icon: 'sound', minutes: 10,
    goal: '逐句模仿语音语调，录音和原声对比',
    why: 'Shadowing 训练语音与语块自动化（Kadota 2019），直接对抗哑巴英语。',
  },
  backtrans: {
    id: 'backtrans', label: '回译', icon: 'translate', minutes: 8,
    goal: '看中文写回英文，再和原文逐词对比',
    why: '提取练习（testing effect）是被验证最有效的学习法之一（Roediger & Karpicke 2006）；富兰克林式回译。',
  },
  exercise: {
    id: 'exercise', label: '练习', icon: 'list', minutes: 15,
    goal: '做练习卷，AI 批改，错题进错题本',
    why: '即时反馈 + 针对弱点的刻意练习（Ericsson）；错题必须回到语法点。',
  },
}

const STUDY_STAGE_ORDER = ['listen', 'dictation', 'intensive', 'shadow', 'backtrans', 'exercise']

/** Odd lessons carry the text; even lessons are drill lessons (no recitation needed). */
function stagesForLesson(id) {
  return Number(id) % 2 === 1 ? STUDY_STAGE_ORDER.slice() : ['dictation', 'intensive', 'exercise']
}

/** Lesson review ladder (days) — mirrors the host's `LESSON_REVIEW_DAYS`. */
const LESSON_REVIEW_LADDER = [1, 3, 7, 14, 30, 60]

const LESSON_REVIEW_RATINGS = [
  { id: 'again', label: '忘了', hint: '明天再来' },
  { id: 'hard', label: '模糊', hint: '间隔减半' },
  { id: 'good', label: '记得', hint: '进入下一档' },
  { id: 'easy', label: '轻松', hint: '跳一档' },
]

/** The learner's study-loop state for one lesson, with legacy lessons folded in. */
function lessonStudyOf(progress, id) {
  const raw = progress?.study?.lessons?.[String(id)] ?? null
  const plan = stagesForLesson(id)
  const stages = {}
  for (const name of plan) stages[name] = Number(raw?.stages?.[name]) > 0
  const lesson = lessonStateOf(progress, id)
  // Lessons finished before the loop existed count as walked through.
  const legacyDone = lesson.status === 'done' && (raw === null || Object.keys(raw.stages ?? {}).length === 0)
  const doneCount = legacyDone ? plan.length : plan.filter((name) => stages[name]).length
  const next = legacyDone ? '' : plan.find((name) => !stages[name]) ?? ''
  return {
    plan,
    stages,
    doneCount,
    next,
    legacyDone,
    mastered: Number(raw?.masteredAt) > 0 || legacyDone,
    scores: raw?.scores ?? {},
    review: raw?.review ?? null,
  }
}

/** Mastered lessons whose review is due by `now`, oldest due first. */
function lessonReviewQueue(progress, now) {
  const due = []
  for (const [id, entry] of Object.entries(progress?.study?.lessons ?? {})) {
    const at = Number(entry?.review?.due)
    if (Number.isFinite(at) && at > 0 && at <= now) due.push({ id: Number(id), due: at, step: Number(entry.review.step) || 0 })
  }
  return due.sort((left, right) => left.due - right.due || left.id - right.id)
}

/** Finished lessons that never entered the review ladder (studied before v0.2). */
function unscheduledDoneLessons(progress) {
  const ids = []
  for (const [id, entry] of Object.entries(progress?.lessons ?? {})) {
    if (entry?.status !== 'done') continue
    if (progress?.study?.lessons?.[id]?.review) continue
    ids.push(Number(id))
  }
  return ids.sort((left, right) => left - right)
}

function nextReviewLabel(review, now) {
  const at = Number(review?.due)
  if (!Number.isFinite(at) || at <= 0) return ''
  const days = Math.ceil((at - now) / 86_400_000)
  if (days <= 0) return '今天回顾'
  if (days === 1) return '明天回顾'
  return `${days} 天后回顾`
}

// ---- dictation / back-translation scoring ----------------------------------

const STUDY_CONTRACTIONS = {
  "it's": 'it is', "that's": 'that is', "what's": 'what is', "where's": 'where is', "who's": 'who is',
  "he's": 'he is', "she's": 'she is', "there's": 'there is', "here's": 'here is', "how's": 'how is',
  "i'm": 'i am', "you're": 'you are', "we're": 'we are', "they're": 'they are',
  "isn't": 'is not', "aren't": 'are not', "wasn't": 'was not', "weren't": 'were not',
  "don't": 'do not', "doesn't": 'does not', "didn't": 'did not', "can't": 'can not', 'cannot': 'can not',
  "won't": 'will not', "haven't": 'have not', "hasn't": 'has not', "i've": 'i have', "you've": 'you have',
  "we've": 'we have', "they've": 'they have', "i'll": 'i will', "you'll": 'you will', "let's": 'let us',
}

/** Lower-case word tokens; punctuation and common contractions are not scored. */
function studyTokens(text) {
  const words = String(text ?? '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean)
  const out = []
  for (const word of words) {
    const expanded = STUDY_CONTRACTIONS[word]
    if (expanded !== undefined) out.push(...expanded.split(' '))
    else out.push(word)
  }
  return out
}

/**
 * Word-level diff of an answer against the original (LCS alignment).
 * Returns `{ parts, score, correct, total }`; each part is
 * `{ kind: 'ok' | 'miss' | 'wrong' | 'extra', word, typed? }`.
 */
function compareSentence(expected, typed) {
  const want = studyTokens(expected)
  const got = studyTokens(typed)
  const rows = want.length + 1
  const cols = got.length + 1
  const table = new Array(rows * cols).fill(0)
  for (let i = want.length - 1; i >= 0; i -= 1) {
    for (let j = got.length - 1; j >= 0; j -= 1) {
      table[i * cols + j] = want[i] === got[j]
        ? table[(i + 1) * cols + j + 1] + 1
        : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1])
    }
  }
  const raw = []
  let i = 0
  let j = 0
  while (i < want.length || j < got.length) {
    if (i < want.length && j < got.length && want[i] === got[j]) {
      raw.push({ kind: 'ok', word: want[i] })
      i += 1
      j += 1
    } else if (j < got.length && (i >= want.length || table[i * cols + j + 1] >= table[(i + 1) * cols + j])) {
      raw.push({ kind: 'extra', word: got[j] })
      j += 1
    } else {
      raw.push({ kind: 'miss', word: want[i] })
      i += 1
    }
  }
  // A missed word next to an extra one is a misspelling / mishearing.
  const parts = []
  for (let index = 0; index < raw.length; index += 1) {
    const part = raw[index]
    const peer = raw[index + 1]
    if (peer !== undefined && ((part.kind === 'miss' && peer.kind === 'extra') || (part.kind === 'extra' && peer.kind === 'miss'))) {
      const missed = part.kind === 'miss' ? part : peer
      const extra = part.kind === 'extra' ? part : peer
      parts.push({ kind: 'wrong', word: missed.word, typed: extra.word })
      index += 1
    } else {
      parts.push(part)
    }
  }
  const correct = parts.filter((part) => part.kind === 'ok').length
  const extras = parts.filter((part) => part.kind === 'extra').length
  const total = want.length
  const score = total === 0 ? 100 : clamp(Math.round((correct / (total + extras * 0.5)) * 100), 0, 100)
  return { parts, score, correct, total }
}

/** Words the learner got wrong or missed — the spelling list worth drilling. */
function missedWords(results) {
  const seen = new Set()
  for (const result of results) {
    for (const part of result?.parts ?? []) {
      if ((part.kind === 'wrong' || part.kind === 'miss') && part.word.length > 2) seen.add(part.word)
    }
  }
  return [...seen]
}

// ---- habit chain ------------------------------------------------------------

/** Days with any study action: word reviews (`history`) or loop/review steps (`study.days`). */
function activeDaySet(progress) {
  const days = new Set()
  for (const [day, count] of Object.entries(progress?.history ?? {})) if (Number(count) > 0) days.add(day)
  for (const [day, count] of Object.entries(progress?.study?.days ?? {})) if (Number(count) > 0) days.add(day)
  return days
}

function studyDayOffset(now, offset) {
  const date = new Date(now)
  date.setHours(12, 0, 0, 0)
  date.setDate(date.getDate() + offset)
  return date
}

/** Monday-first week of `now`: `[{ key, label, active, today, future }]`. */
function weekStrip(active, now) {
  const weekday = (new Date(now).getDay() + 6) % 7
  const labels = ['一', '二', '三', '四', '五', '六', '日']
  return labels.map((label, index) => {
    const key = dayKey(studyDayOffset(now, index - weekday))
    return { key, label, active: active.has(key), today: index === weekday, future: index > weekday }
  })
}

/** `weeks` columns of 7 days ending this week, for the chain heat-map. */
function chainCalendar(active, now, weeks) {
  const weekday = (new Date(now).getDay() + 6) % 7
  const start = -weekday - (weeks - 1) * 7
  const columns = []
  for (let week = 0; week < weeks; week += 1) {
    const days = []
    for (let day = 0; day < 7; day += 1) {
      const offset = start + week * 7 + day
      const key = dayKey(studyDayOffset(now, offset))
      days.push({ key, active: active.has(key), future: offset > 0, today: offset === 0 })
    }
    columns.push(days)
  }
  return columns
}

/** Current run of active days ending today (or yesterday, if today is still open). */
function currentChain(active, now) {
  let offset = active.has(dayKey(studyDayOffset(now, 0))) ? 0 : -1
  let count = 0
  while (active.has(dayKey(studyDayOffset(now, offset)))) {
    count += 1
    offset -= 1
  }
  return count
}

/** "Never miss twice": yesterday was missed but the day before was not. */
function missedOnce(active, now) {
  return !active.has(dayKey(studyDayOffset(now, 0)))
    && !active.has(dayKey(studyDayOffset(now, -1)))
    && active.has(dayKey(studyDayOffset(now, -2)))
}

// ---- progress forecast --------------------------------------------------------

/** Finished lessons and a finish-date forecast from the last 14 days' pace. */
function bookForecast(progress, total, now) {
  let done = 0
  let recent = 0
  for (const [id, entry] of Object.entries(progress?.lessons ?? {})) {
    if (entry?.status !== 'done') continue
    done += 1
    const at = Number(progress?.study?.lessons?.[id]?.masteredAt) || Number(entry.updatedAt) || 0
    if (at > now - 14 * 86_400_000) recent += 1
  }
  const remaining = Math.max(0, total - done)
  const perDay = recent / 14
  if (remaining === 0) return { done, remaining, perWeek: Math.round(perDay * 70) / 10, finish: '' }
  if (perDay <= 0) return { done, remaining, perWeek: 0, finish: '' }
  const finish = dayKey(studyDayOffset(now, Math.ceil(remaining / perDay)))
  return { done, remaining, perWeek: Math.round(perDay * 70) / 10, finish }
}

/** The NCE1 phase a lesson belongs to (matches the book's four groups). */
function studyPhaseOf(id) {
  const value = Number(id) || 1
  if (value <= 30) return { index: 1, label: '基础', focus: '音标、this/that、a/an、所有格、现在进行时' }
  if (value <= 67) return { index: 2, label: '句型', focus: '一般现在时、情态动词、there be、句型转换' }
  if (value <= 111) return { index: 3, label: '扩展', focus: '过去时、将来时、完成体初步、长课文复述' }
  return { index: 4, label: '综合', focus: '被动、条件、比较；输出与结业' }
}
