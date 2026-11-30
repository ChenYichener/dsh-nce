// Layer: 16 audio player — depends on: 00-platform, 02-persistence (`readPrefs`), 04-tts (`playText`/`stopSpeech`/`registerAudioStopper`),
// 07-ui (`Icon`/`Btn`/`Badge`), 13-nce-audio (`nceAudioTrack`).
// Native HTML5 MP3 playback for New Concept English Book 1 original human recordings
// (sourced from https://nce.hoothin.com), with sentence-level cue seeking, live line
// tracking, speed control, and automatic fallback to TTS when offline or unavailable.

const NCE_AUDIO_RATES = [0.75, 1, 1.25]
/** Tiny pre-roll / early-stop margins so sentence clips never clip consonants or bleed into the next speaker. */
const AUDIO_CLIP_LEAD = 0.05
const AUDIO_CLIP_TAIL = 0.04

const lessonAudioState = {
  lessonId: 0,
  playing: false,
  loading: false,
  mode: '',
  lineIndex: -1,
  currentTime: 0,
  duration: 0,
  rate: 1,
  error: '',
}
const lessonAudioListeners = new Set()
let lessonAudioEl = null
let lessonAudioSrc = ''
let lessonAudioRun = 0
let lessonAudioTick = 0
let lessonAudioResolve = null
let lessonAudioClipEnd = 0

function emitLessonAudio() {
  const snapshot = { ...lessonAudioState }
  for (const listener of lessonAudioListeners) {
    try {
      listener(snapshot)
    } catch {
      // Keep the other subscribers alive.
    }
  }
}

function patchLessonAudio(patch) {
  Object.assign(lessonAudioState, patch)
  emitLessonAudio()
}

function clearAudioTick() {
  if (lessonAudioTick !== 0) {
    clearInterval(lessonAudioTick)
    lessonAudioTick = 0
  }
}

function resolveLessonAudio(outcome) {
  const done = lessonAudioResolve
  lessonAudioResolve = null
  if (typeof done === 'function') done(outcome)
}

/** Map a timestamp on `track` to the dialogue line index currently being spoken (`-1` if in intro/question). */
function lineIndexAtTime(track, seconds) {
  if (track === null || !Array.isArray(track.lines)) return -1
  let found = -1
  for (let index = 0; index < track.lines.length; index += 1) {
    const range = track.lines[index]
    if (!Array.isArray(range)) continue
    const [start, end] = range
    if (seconds + 0.04 >= start && (end === 0 || seconds < end - 0.02)) {
      found = index
      break
    }
  }
  return found
}

function formatAudioTime(seconds) {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

function nceAudioEnabled(lessonId) {
  return readPrefs().useOriginalAudio !== false && nceAudioTrack(lessonId) !== null
}

function stopLessonAudio() {
  lessonAudioRun += 1
  lessonAudioClipEnd = 0
  clearAudioTick()
  if (lessonAudioEl !== null) {
    try {
      lessonAudioEl.pause()
    } catch {
      // Best effort.
    }
  }
  resolveLessonAudio('stopped')
  if (lessonAudioState.playing || lessonAudioState.loading) {
    patchLessonAudio({ playing: false, loading: false, mode: '', lineIndex: -1 })
  }
}

registerAudioStopper(stopLessonAudio)

function ensureLessonAudioEl() {
  if (lessonAudioEl !== null) return lessonAudioEl
  if (typeof Audio === 'undefined') return null
  const el = new Audio()
  el.preload = 'metadata'
  el.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(el.duration) && el.duration > 0) {
      patchLessonAudio({ duration: el.duration })
    }
  })
  el.addEventListener('ended', () => {
    clearAudioTick()
    lessonAudioClipEnd = 0
    patchLessonAudio({
      playing: false,
      loading: false,
      mode: '',
      lineIndex: -1,
      currentTime: Number.isFinite(el.duration) ? el.duration : lessonAudioState.currentTime,
    })
    resolveLessonAudio('ended')
  })
  el.addEventListener('pause', () => {
    if (el.paused && lessonAudioState.playing && lessonAudioResolve !== null) {
      clearAudioTick()
      patchLessonAudio({ playing: false, loading: false })
      resolveLessonAudio('stopped')
    }
  })
  lessonAudioEl = el
  return el
}

function waitAudioMetadata(el, run) {
  if (el.readyState >= 1) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      el.removeEventListener('loadedmetadata', onReady)
      el.removeEventListener('canplay', onReady)
      el.removeEventListener('error', onFail)
      resolve(ok && lessonAudioRun === run)
    }
    const onReady = () => finish(true)
    const onFail = () => finish(false)
    const timer = setTimeout(() => finish(false), 12_000)
    el.addEventListener('loadedmetadata', onReady)
    el.addEventListener('canplay', onReady)
    el.addEventListener('error', onFail)
  })
}

/**
 * Play a full lesson or a timed `[start, end]` clip from the official MP3.
 * Resolves `'ended' | 'stopped' | 'fallback'`. If the MP3 cannot load (offline
 * or blocked), automatically falls back to `playText(fallbackText)` when given.
 */
async function playLessonClip(lessonId, options) {
  const track = nceAudioTrack(lessonId)
  const fallbackText = String(options?.fallbackText ?? '').trim()
  const fallback = async () => {
    if (fallbackText !== '') await playText(fallbackText, options?.fallbackRate ? { rate: options.fallbackRate } : undefined)
    return 'fallback'
  }
  if (track === null) return fallback()
  const el = ensureLessonAudioEl()
  if (el === null) return fallback()

  stopSpeech({ keepExternal: true })
  stopLessonAudio()

  lessonAudioRun += 1
  const run = lessonAudioRun
  const mode = String(options?.mode ?? 'full')
  const rate = Number.isFinite(Number(options?.playbackRate)) && Number(options.playbackRate) > 0
    ? clamp(Number(options.playbackRate), 0.5, 2)
    : lessonAudioState.rate
  const startRaw = Number(options?.start)
  const start = Number.isFinite(startRaw) && startRaw > 0
    ? (mode === 'line' || mode === 'question' ? Math.max(0, startRaw - AUDIO_CLIP_LEAD) : startRaw)
    : 0
  const endRaw = Number(options?.end)
  const clipEnd = Number.isFinite(endRaw) && endRaw > start
    ? Math.max(start + 0.15, endRaw - AUDIO_CLIP_TAIL)
    : 0
  const fixedLine = Number.isInteger(options?.lineIndex) ? options.lineIndex : -1

  lessonAudioClipEnd = clipEnd
  const sameTrack = lessonAudioSrc === track.mp3Url
  patchLessonAudio({
    lessonId: track.id,
    playing: false,
    loading: true,
    mode,
    lineIndex: fixedLine,
    currentTime: start,
    duration: sameTrack && Number.isFinite(el.duration) ? el.duration : 0,
    error: '',
  })

  if (!sameTrack) {
    lessonAudioSrc = track.mp3Url
    el.src = track.mp3Url
    el.load()
  }

  const ready = await waitAudioMetadata(el, run)
  if (lessonAudioRun !== run) return 'stopped'
  if (!ready) {
    lessonAudioSrc = ''
    patchLessonAudio({ playing: false, loading: false, mode: '', lineIndex: -1, error: '原声音频加载失败，已回退 TTS 朗读' })
    return fallback()
  }

  try {
    el.playbackRate = rate
    if (Math.abs((el.currentTime || 0) - start) > 0.08) el.currentTime = start
  } catch {
    // Some browsers disallow seeking before play; retry after play if needed.
  }

  return new Promise((resolve) => {
    lessonAudioResolve = resolve
    const syncTick = () => {
      if (lessonAudioRun !== run) {
        clearAudioTick()
        return
      }
      const now = el.currentTime || 0
      if (lessonAudioClipEnd > 0 && now >= lessonAudioClipEnd) {
        clearAudioTick()
        lessonAudioClipEnd = 0
        try {
          el.pause()
        } catch {
          // Best effort.
        }
        patchLessonAudio({ playing: false, loading: false, mode: '', lineIndex: -1, currentTime: now })
        resolveLessonAudio('ended')
        return
      }
      const nextLine = mode === 'line' ? fixedLine : (mode === 'full' || mode === 'body' ? lineIndexAtTime(track, now) : -1)
      patchLessonAudio({
        playing: !el.paused,
        loading: false,
        currentTime: now,
        duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : lessonAudioState.duration,
        lineIndex: nextLine,
      })
    }

    el.play()
      .then(() => {
        if (lessonAudioRun !== run) {
          try {
            el.pause()
          } catch {
            // Best effort.
          }
          resolveLessonAudio('stopped')
          return
        }
        patchLessonAudio({
          playing: true,
          loading: false,
          duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : lessonAudioState.duration,
          lineIndex: mode === 'line' ? fixedLine : lineIndexAtTime(track, el.currentTime || start),
        })
        clearAudioTick()
        lessonAudioTick = setInterval(syncTick, 45)
      })
      .catch(() => {
        if (lessonAudioRun !== run) {
          resolveLessonAudio('stopped')
          return
        }
        clearAudioTick()
        lessonAudioClipEnd = 0
        patchLessonAudio({ playing: false, loading: false, mode: '', lineIndex: -1, error: '原声音频播放受阻，已回退 TTS 朗读' })
        resolveLessonAudio('fallback')
        if (fallbackText !== '') playText(fallbackText, options?.fallbackRate ? { rate: options.fallbackRate } : undefined)
      })
  })
}

/** Play one dialogue line via original MP3 when enabled & aligned, else TTS. */
async function playLessonLine(lessonId, lineIndex, fallbackText, options) {
  const text = String(fallbackText ?? '').trim()
  const track = nceAudioEnabled(lessonId) ? nceAudioTrack(lessonId) : null
  const range = track !== null && Number.isInteger(lineIndex) ? track.lines[lineIndex] : null
  if (Array.isArray(range)) {
    if (options?.toggle === true && lessonAudioState.playing && lessonAudioState.lessonId === track.id && lessonAudioState.mode === 'line' && lessonAudioState.lineIndex === lineIndex) {
      stopLessonAudio()
      return 'stopped'
    }
    return playLessonClip(track.id, {
      mode: 'line',
      lineIndex,
      start: range[0],
      end: range[1],
      playbackRate: options?.playbackRate,
      fallbackText: text,
      fallbackRate: options?.fallbackRate,
    })
  }
  if (text !== '') {
    await playText(text, options?.fallbackRate ? { rate: options.fallbackRate } : undefined)
  }
  return 'fallback'
}

/** Play the lesson's comprehension question via original MP3 when enabled & aligned, else TTS. */
async function playLessonQuestion(lessonId, fallbackText) {
  const text = String(fallbackText ?? '').trim()
  const track = nceAudioEnabled(lessonId) ? nceAudioTrack(lessonId) : null
  if (track !== null && Array.isArray(track.question)) {
    if (lessonAudioState.playing && lessonAudioState.lessonId === track.id && lessonAudioState.mode === 'question') {
      stopLessonAudio()
      return 'stopped'
    }
    return playLessonClip(track.id, {
      mode: 'question',
      start: track.question[0],
      end: track.question[1],
      fallbackText: text,
    })
  }
  if (text !== '') await playText(text)
  return 'fallback'
}

/** Play a grammar textNote via original MP3 when aligned to this lesson's recording, else TTS. */
async function playLessonNote(lessonId, noteIndex, fallbackText) {
  const text = String(fallbackText ?? '').trim()
  const track = nceAudioEnabled(lessonId) ? nceAudioTrack(lessonId) : null
  const range = track !== null && Number.isInteger(noteIndex) ? track.notes?.[noteIndex] : null
  if (Array.isArray(range)) {
    if (lessonAudioState.playing && lessonAudioState.lessonId === track.id && lessonAudioState.mode === `note:${noteIndex}`) {
      stopLessonAudio()
      return 'stopped'
    }
    return playLessonClip(track.id, {
      mode: `note:${noteIndex}`,
      start: range[0],
      end: range[1],
      fallbackText: text,
    })
  }
  if (text !== '') await playText(text)
  return 'fallback'
}

function toggleLessonFullAudio(lessonId) {
  const track = nceAudioTrack(lessonId)
  if (track === null) return
  if (lessonAudioState.lessonId === track.id && lessonAudioState.playing && lessonAudioState.mode === 'full') {
    stopLessonAudio()
    return
  }
  const resumeAt = lessonAudioState.lessonId === track.id
    && lessonAudioState.currentTime > 0
    && (lessonAudioState.duration <= 0 || lessonAudioState.currentTime < lessonAudioState.duration - 0.5)
    ? lessonAudioState.currentTime
    : 0
  playLessonClip(track.id, { mode: 'full', start: resumeAt, end: 0 })
}

function seekLessonAudio(lessonId, seconds) {
  const track = nceAudioTrack(lessonId)
  if (track === null) return
  const target = Math.max(0, Number(seconds) || 0)
  if (lessonAudioEl !== null && lessonAudioSrc === track.mp3Url && lessonAudioState.playing) {
    try {
      lessonAudioEl.currentTime = target
      patchLessonAudio({ currentTime: target, lineIndex: lineIndexAtTime(track, target) })
      return
    } catch {
      // Fall through to restarting at target.
    }
  }
  playLessonClip(track.id, { mode: 'full', start: target, end: 0 })
}

function cycleLessonAudioRate() {
  const idx = NCE_AUDIO_RATES.indexOf(lessonAudioState.rate)
  const next = NCE_AUDIO_RATES[(idx + 1) % NCE_AUDIO_RATES.length]
  if (lessonAudioEl !== null) {
    try {
      lessonAudioEl.playbackRate = next
    } catch {
      // Best effort.
    }
  }
  patchLessonAudio({ rate: next })
}

function useLessonAudio() {
  const [snapshot, setSnapshot] = useState(() => ({ ...lessonAudioState }))
  useEffect(() => {
    lessonAudioListeners.add(setSnapshot)
    return () => {
      lessonAudioListeners.delete(setSnapshot)
    }
  }, [])
  return snapshot
}

/** Compact original-recording player bar shown above odd lessons' dialogue text. */
function LessonAudioBar(props) {
  const lessonId = Number(props.lessonId)
  const track = nceAudioTrack(lessonId)
  const audio = useLessonAudio()
  if (track === null) return null

  const active = audio.lessonId === lessonId
  const playing = active && audio.playing
  const loading = active && audio.loading
  const current = active ? audio.currentTime : 0
  const duration = active && audio.duration > 0 ? audio.duration : 0
  const error = active ? audio.error : ''

  return h('div', { className: 'nce-audio-bar nce-card' },
    h('button', {
      type: 'button',
      className: cx('nce-audio-play', playing && 'is-playing'),
      title: playing ? '暂停原声' : '播放整课原声录音',
      'aria-label': playing ? '暂停原声' : '播放整课原声录音',
      onClick: () => toggleLessonFullAudio(lessonId),
    }, Icon(playing ? 'pause' : 'play', 14)),
    h('div', { className: 'nce-audio-main' },
      h('div', { className: 'nce-audio-top' },
        h(Badge, { tone: 'brand' }, '原声录音'),
        h('span', { className: 'nce-audio-time nce-mono' },
          loading ? '加载中…' : `${formatAudioTime(current)}${duration > 0 ? ` / ${formatAudioTime(duration)}` : ''}`),
        h('span', { className: 'nce-audio-tip' }, '点下方任意句子即可单句点读')),
      h('input', {
        type: 'range',
        className: 'nce-audio-range',
        min: 0,
        max: duration > 0 ? Math.ceil(duration * 10) / 10 : 100,
        step: 0.1,
        value: duration > 0 ? clamp(current, 0, duration) : 0,
        disabled: duration <= 0,
        'aria-label': '课文原声进度',
        onChange: (event) => seekLessonAudio(lessonId, Number(event.target.value)),
      }),
      error !== '' ? h('div', { className: 'nce-audio-error' }, error) : null),
    h('div', { className: 'nce-audio-actions' },
      h(Btn, {
        kind: 'ghost',
        size: 'sm',
        title: '切换原声倍速',
        onClick: cycleLessonAudioRate,
      }, `${audio.rate}x`),
      h('a', {
        className: 'nce-btn nce-btn-quiet nce-btn-sm is-icon',
        href: track.pageUrl,
        target: '_blank',
        rel: 'noreferrer',
        title: '在 nce.hoothin.com 打开本课音频页',
      }, Icon('external', 13))))
}

addCss(`
  .nce-audio-bar {
    display: flex; align-items: center; gap: 12px; padding: 10px 14px;
  }
  .nce-audio-play {
    flex: none; width: 34px; height: 34px; border-radius: 50%; border: 0; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
    background: var(--dsw-alias-brand-primary, #4c8dff); color: var(--dsw-alias-bg-base, #fff);
    transition: transform .14s ease, filter .14s ease;
  }
  .nce-audio-play:hover { filter: brightness(1.06); transform: scale(1.03); }
  .nce-audio-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
  .nce-audio-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .nce-audio-time { font-size: 11px; color: var(--dsw-alias-label-secondary, #8a8f98); font-variant-numeric: tabular-nums; }
  .nce-audio-tip { font-size: 11px; color: var(--dsw-alias-label-secondary, #8a8f98); opacity: .82; }
  .nce-audio-range {
    width: 100%; height: 4px; margin: 0; cursor: pointer;
    accent-color: var(--dsw-alias-brand-primary, #4c8dff);
  }
  .nce-audio-range:disabled { cursor: default; opacity: .45; }
  .nce-audio-error { font-size: 11px; color: var(--dsw-alias-state-warn-primary, #d9a13b); }
  .nce-audio-actions { flex: none; display: flex; align-items: center; gap: 4px; }
`)
