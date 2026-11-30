/**
 * Generate `src/client/generated/13-nce-audio.js` — the built-in NCE Book 1
 * original human audio catalog (MP3 URLs + pre-aligned sentence timestamps)
 * sourced from https://nce.hoothin.com/ (GitHub Pages, CORS-enabled).
 *
 * Book 1 has 72 odd/even lesson pairs (001&002 .. 143&144); each recording
 * covers the odd-numbered text lesson (1, 3, 5, ..., 143) with an `.lrc`
 * subtitle track. We align each lesson's `question` and `dialogue` lines
 * against its `.lrc` cues at build time so the client needs zero extra LRC
 * network requests and gets crisp sentence-level point-and-read clips.
 *
 * Usage:
 *   node scripts/build-audio.mjs           fetch LRC tracks and regenerate
 *   node scripts/build-audio.mjs --check   fail when the fragment is stale
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const target = path.join(root, 'src', 'client', 'generated', '13-nce-audio.js')
const lessonsDir = path.join(root, 'data', 'lessons')

const ORIGIN = 'https://nce.hoothin.com'
const BOOK = 'NCE1'
const DATA_URL = `${ORIGIN}/static/data.json`
const CHECK_ONLY = process.argv.includes('--check')

function roundTime(seconds) {
  return Math.round(seconds * 100) / 100
}

/** Normalize English text into comparable tokens (splitting glued alnum like "312G"). */
function normTokens(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

function tokenF1(a, b) {
  if (a.length === 0 || b.length === 0) return 0
  const counts = new Map()
  for (const token of a) counts.set(token, (counts.get(token) ?? 0) + 1)
  let common = 0
  for (const token of b) {
    const left = counts.get(token) ?? 0
    if (left > 0) {
      common += 1
      counts.set(token, left - 1)
    }
  }
  return (2 * common) / (a.length + b.length)
}

function parseLrc(text) {
  const cues = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const match = /^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/.exec(raw.trim())
    if (match === null) continue
    const t = roundTime(Number(match[1]) * 60 + Number(match[2]))
    const body = match[3].trim()
    const pipe = body.indexOf('|')
    const en = (pipe === -1 ? body : body.slice(0, pipe)).trim()
    if (en === '') continue
    cues.push({ t, en, tokens: normTokens(en) })
  }
  return cues
}

function cueRange(cues, startIdx, endIdx) {
  const start = cues[startIdx].t
  const end = endIdx + 1 < cues.length ? cues[endIdx + 1].t : 0
  return [start, end]
}

/**
 * Align one lesson's question and dialogue lines onto its ordered LRC cues.
 * Picture captions (e.g. "APRIL", "GREENGROCER • BUTCHER") that are not spoken
 * in the recording stay `null` so the client falls back cleanly.
 */
function alignLesson(lesson, cues) {
  let cursor = 0
  for (let i = 0; i < Math.min(5, cues.length); i += 1) {
    if (/^(?:lesson\s+\d+|listen to the tape)/i.test(cues[i].en)) {
      cursor = i + 1
    }
  }

  // Match the comprehension question (strip leading "Listen to the tape..." if bundled in question.en).
  const rawQ = String(lesson.question?.en ?? '')
    .replace(/^listen to the tape[^.?!]*[.?!]?\s*/i, '')
    .trim()
  const qTokens = normTokens(rawQ)
  let questionRange = null
  if (qTokens.length > 0) {
    let bestQ = null
    for (let start = Math.max(0, cursor - 1); start < Math.min(cues.length, cursor + 3); start += 1) {
      let acc = []
      for (let end = start; end < Math.min(cues.length, start + 3); end += 1) {
        acc = acc.concat(cues[end].tokens)
        const score = tokenF1(acc, qTokens)
        if (bestQ === null || score > bestQ.score) bestQ = { start, end, score }
      }
    }
    if (bestQ !== null && bestQ.score >= 0.65) {
      questionRange = cueRange(cues, bestQ.start, bestQ.end)
      cursor = bestQ.end + 1
    }
  }

  const dialogue = Array.isArray(lesson.dialogue) ? lesson.dialogue : []
  const lines = []
  let cIdx = cursor
  let matchedCount = 0
  let spokenCount = 0

  for (let i = 0; i < dialogue.length; i += 1) {
    const en = String(dialogue[i]?.en ?? '').trim()
    const dTokens = normTokens(en)
    if (dTokens.length === 0) {
      lines.push(null)
      continue
    }
    // Pure uppercase caption like "APRIL" or "GREENGROCER • BUTCHER" before dialogue starts.
    const isCaption = i === 0 && /^[A-Z0-9\s•·\-.,]+$/.test(en) && !/[.?!]$/.test(en)
    let best = null
    for (let start = cIdx; start < Math.min(cues.length, cIdx + 3); start += 1) {
      let acc = []
      for (let end = start; end < Math.min(cues.length, start + 8); end += 1) {
        acc = acc.concat(cues[end].tokens)
        const score = tokenF1(acc, dTokens)
        if (best === null || score > best.score) best = { start, end, score }
      }
    }
    if (best !== null && best.score >= 0.65) {
      lines.push(cueRange(cues, best.start, best.end))
      cIdx = best.end + 1
      matchedCount += 1
      spokenCount += 1
    } else {
      lines.push(null)
      if (!isCaption) spokenCount += 1
    }
  }

  const firstSpoken = lines.find((range) => range !== null)
  const bodyStart = firstSpoken !== undefined ? firstSpoken[0] : (cues[cursor]?.t ?? 0)

  // Match grammar textNotes that quote a full sentence from the lesson's recording.
  const rawNotes = Array.isArray(lesson.textNotes) ? lesson.textNotes : []
  const notes = {}
  let matchedNotes = 0
  for (let nIdx = 0; nIdx < rawNotes.length; nIdx += 1) {
    const nTokens = normTokens(rawNotes[nIdx]?.en)
    if (nTokens.length === 0) continue
    let bestN = null
    for (let start = Math.min(2, cues.length); start < cues.length; start += 1) {
      let acc = []
      for (let end = start; end < Math.min(cues.length, start + 3); end += 1) {
        acc = acc.concat(cues[end].tokens)
        const score = tokenF1(acc, nTokens)
        if (bestN === null || score > bestN.score) bestN = { start, end, score }
      }
    }
    if (bestN !== null && bestN.score >= 0.85) {
      notes[nIdx] = cueRange(cues, bestN.start, bestN.end)
      matchedNotes += 1
    }
  }

  return {
    bodyStart,
    questionRange,
    lines,
    notes: matchedNotes > 0 ? notes : null,
    matchedCount,
    spokenCount,
    matchedNotes,
    totalNotes: rawNotes.length,
  }
}

const dataRes = await fetch(DATA_URL)
if (!dataRes.ok) throw new Error(`data.json HTTP ${dataRes.status}`)
const catalog = await dataRes.json()
const book1 = catalog?.['1']
if (!Array.isArray(book1) || book1.length === 0) {
  throw new Error('unexpected nce.hoothin.com data.json payload')
}

const tracks = await Promise.all(book1.map(async (entry, idx) => {
  const filename = String(entry?.filename ?? '').trim()
  const lead = /^(\d{3})&(\d{3})/.exec(filename)
  const lessonId = lead !== null ? Number(lead[1]) : idx * 2 + 1
  const lrcUrl = `${ORIGIN}/${BOOK}/${encodeURIComponent(filename)}.lrc`
  const res = await fetch(lrcUrl)
  if (!res.ok) throw new Error(`LRC HTTP ${res.status} for ${filename}`)
  const cues = parseLrc(await res.text())
  const lessonFile = path.join(lessonsDir, `lesson-${String(lessonId).padStart(3, '0')}.json`)
  const lesson = JSON.parse(await fsp.readFile(lessonFile, 'utf8'))
  const aligned = alignLesson(lesson, cues)
  return { lessonId, filename, ...aligned }
}))

tracks.sort((a, b) => a.lessonId - b.lessonId)

let totalSpoken = 0
let totalMatched = 0
let totalNotes = 0
let matchedNotes = 0
let missingQuestions = 0
for (const item of tracks) {
  totalSpoken += item.spokenCount
  totalMatched += item.matchedCount
  totalNotes += item.totalNotes
  matchedNotes += item.matchedNotes
  if (item.questionRange === null) missingQuestions += 1
  if (item.matchedCount !== item.spokenCount) {
    console.warn(`build-audio: lesson ${item.lessonId} matched ${item.matchedCount}/${item.spokenCount} spoken lines`)
  }
}

const rows = tracks.map((item) => {
  const tuple = item.notes !== null
    ? [item.filename, item.bodyStart, item.questionRange, item.lines, item.notes]
    : [item.filename, item.bodyStart, item.questionRange, item.lines]
  return `  ${item.lessonId}: ${JSON.stringify(tuple)},`
})

const syncedAt = new Date().toISOString().slice(0, 10)
const fragment = `// ---------------------------------------------------------------------------
// Built-in original human audio tracks for New Concept English Book 1.
//
// GENERATED by scripts/build-audio.mjs from ${ORIGIN}
// — do not edit by hand; re-run the script to refresh.
// ${tracks.length} odd lessons mapped, ${totalMatched}/${totalSpoken} dialogue lines and ${matchedNotes}/${totalNotes} text notes aligned
// (${missingQuestions} without a question cue), synced ${syncedAt}.
// ---------------------------------------------------------------------------

const NCE_AUDIO_SOURCE = {
  origin: ${JSON.stringify(ORIGIN)},
  book: ${JSON.stringify(BOOK)},
  lessons: ${tracks.length},
}

/** lessonId -> [filename, bodyStartSec, questionRange | null, lineRanges, noteRanges?] */
const NCE_AUDIO_TRACKS = {
${rows.join('\n')}
}

function nceAudioTrack(lessonId) {
  const entry = NCE_AUDIO_TRACKS[Number(lessonId)]
  if (!Array.isArray(entry)) return null
  const [filename, bodyStart, question, lines, notes] = entry
  const slug = encodeURIComponent(filename)
  return {
    id: Number(lessonId),
    filename,
    mp3Url: \`\${NCE_AUDIO_SOURCE.origin}/\${NCE_AUDIO_SOURCE.book}/\${slug}.mp3\`,
    pageUrl: \`\${NCE_AUDIO_SOURCE.origin}/lesson.html#\${NCE_AUDIO_SOURCE.book}/\${slug}\`,
    bodyStart,
    question,
    lines,
    notes: notes !== undefined && notes !== null ? notes : {},
  }
}
`

if (CHECK_ONLY) {
  const current = await fsp.readFile(target, 'utf8').catch(() => '')
  const strip = (text) => text.replace(/^\s*\/\/ .*$/gm, '').trim()
  if (strip(current) !== strip(fragment)) {
    console.error('build-audio: src/client/generated/13-nce-audio.js is stale — run node scripts/build-audio.mjs')
    process.exit(1)
  }
  console.log(`build-audio: up to date (${tracks.length} lessons, ${totalMatched}/${totalSpoken} lines)`)
  process.exit(0)
}

await fsp.writeFile(target, fragment, 'utf8')
const kib = (Buffer.byteLength(fragment) / 1024).toFixed(1)
console.log(`build-audio: wrote src/client/generated/13-nce-audio.js (${tracks.length} lessons, ${totalMatched}/${totalSpoken} lines, ${kib} KiB)`)
