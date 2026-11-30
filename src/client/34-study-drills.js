// Layer: 34 study drills — depends on: 00-platform, 04-tts (`playText`/`stopSpeech`/`audioState`), 05-data (`useWordbank`),
// 06-store (`useNce`), 07-ui, 12-study-domain (`compareSentence`/`missedWords`), 13-nce-audio and 16-audio-player.
// The interactive drills the study loop and the lesson review are built from:
// whole-text playback (盲听 / 自动跟读), sentence dictation and back-translation
// with a word-level diff, and shadowing with a local recording to compare against.

// ---------------------------------------------------------------------------
// Sentences + drafts
// ---------------------------------------------------------------------------

/** The lesson's speakable lines: `[{ lineIndex, en, zh, speaker }]` (question excluded). */
function studySentences(lesson) {
  return LessonArray(lesson?.dialogue)
    .map((line, lineIndex) => ({
      lineIndex,
      en: String(line?.en ?? '').trim(),
      zh: String(line?.zh ?? '').trim(),
      speaker: String(line?.speaker ?? '').trim(),
    }))
    .filter((line) => /[A-Za-z]/.test(line.en))
}

const DRILL_KEY_PREFIX = 'dsh-nce/drill/v1/'

/** Drill drafts survive panel unmounts: learners get interrupted mid-lesson. */
function readDrill(name) {
  try {
    if (typeof window === 'undefined') return null
    const raw = window.localStorage.getItem(DRILL_KEY_PREFIX + name)
    const parsed = raw === null ? null : JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writeDrill(name, value) {
  try {
    if (typeof window === 'undefined') return
    if (value === null) window.localStorage.removeItem(DRILL_KEY_PREFIX + name)
    else window.localStorage.setItem(DRILL_KEY_PREFIX + name, JSON.stringify(value))
  } catch {
    // Drafts are best effort.
  }
}

// ---------------------------------------------------------------------------
// Playback: speak a list of sentences one after another
// ---------------------------------------------------------------------------

/** Speak one line (original MP3 clip when available, else TTS) and resolve when idle (or `cancelled()`). */
async function speakLineAndWait(lessonId, item, cancelled) {
  const text = typeof item === 'string' ? item : String(item?.en ?? '')
  const lineIndex = typeof item === 'string' ? -1 : Number(item?.lineIndex)
  if (Number(lessonId) > 0 && Number.isInteger(lineIndex) && lineIndex >= 0 && nceAudioEnabled(lessonId)) {
    const outcome = await playLessonLine(lessonId, lineIndex, text)
    if (outcome === 'ended') return true
    if (outcome === 'stopped') return false
    // Fallback played via TTS — wait until TTS finishes.
  } else {
    await playText(text)
  }
  const started = Date.now()
  while (!cancelled() && audioState.playing && Date.now() - started < 60_000) await sleep(120)
  return !cancelled()
}

/**
 * `{ playing, index, play(items, { lessonId, gap }), stop }`.
 * - When `gap` === 0 and the lesson has an original MP3 recording, plays the
 *   continuous recording from `track.bodyStart` (real dialogue cadence) and
 *   tracks the active sentence dot via `useLessonAudio()`.
 * - When `gap` > 0 (跟读), plays each line (original clip or TTS) with a
 *   proportional pause to repeat aloud.
 */
function useSentencePlayer() {
  const [state, setState] = useState({ playing: false, index: -1, nativeMode: false })
  const runRef = useRef(0)

  const stop = useCallback(() => {
    runRef.current += 1
    stopSpeech()
    setState({ playing: false, index: -1, nativeMode: false })
  }, [])

  const play = useCallback(async (items, options) => {
    runRef.current += 1
    const run = runRef.current
    const cancelled = () => runRef.current !== run
    const gap = Number(options?.gap) || 0
    const lessonId = Number(options?.lessonId) || 0

    // Continuous native MP3 playback for blind listening.
    if (gap === 0 && lessonId > 0 && nceAudioEnabled(lessonId)) {
      const track = nceAudioTrack(lessonId)
      if (track !== null) {
        setState({ playing: true, index: 0, nativeMode: true })
        const outcome = await playLessonClip(lessonId, { mode: 'body', start: track.bodyStart, end: 0 })
        if (cancelled()) return false
        if (outcome === 'ended') {
          setState({ playing: false, index: -1, nativeMode: false })
          return true
        }
        if (outcome === 'stopped') {
          setState({ playing: false, index: -1, nativeMode: false })
          return false
        }
        // outcome === 'fallback' → fall through to sentence-by-sentence TTS below.
      }
    }

    for (let index = 0; index < items.length; index += 1) {
      if (cancelled()) return false
      const entry = items[index]
      const text = typeof entry === 'string' ? entry : String(entry?.en ?? '')
      setState({ playing: true, index, nativeMode: false })
      const ok = await speakLineAndWait(lessonId, entry, cancelled)
      if (!ok || cancelled()) {
        setState({ playing: false, index: -1, nativeMode: false })
        return false
      }
      const words = text.split(/\s+/).length
      await sleep(gap > 0 ? Math.max(1400, words * 450 * gap) : 450)
    }
    if (cancelled()) return false
    setState({ playing: false, index: -1, nativeMode: false })
    return true
  }, [])

  useEffect(() => () => {
    runRef.current += 1
  }, [])

  return { playing: state.playing, index: state.index, nativeMode: state.nativeMode, play, stop }
}

// ---------------------------------------------------------------------------
// Word-level diff
// ---------------------------------------------------------------------------

function DiffLine(props) {
  const result = props.result
  if (result === null || result === undefined) return null
  return h('div', { className: 'nce-diff' },
    h('span', { className: cx('nce-diff-score', result.score >= 90 ? 'is-good' : result.score >= 70 ? 'is-mid' : 'is-low') }, `${result.score}%`),
    h('span', { className: 'nce-diff-words nce-en' }, result.parts.map((part, index) => {
      if (part.kind === 'ok') return h('span', { key: index, className: 'nce-diff-ok' }, part.word)
      if (part.kind === 'wrong') {
        return h('span', { key: index, className: 'nce-diff-wrong', title: `你写的是「${part.typed}」` },
          h('s', null, part.typed), h('b', null, part.word))
      }
      if (part.kind === 'miss') return h('b', { key: index, className: 'nce-diff-miss', title: '漏掉的词' }, part.word)
      return h('s', { key: index, className: 'nce-diff-extra', title: '多写的词' }, part.word)
    })))
}

// ---------------------------------------------------------------------------
// Sentence drill: dictation (listen → type) and back-translation (中文 → type)
// ---------------------------------------------------------------------------

/** First letters only: "W____ s____ i_ t___?" — a hint without the answer. */
function backtransHint(text) {
  return String(text ?? '').replace(/[A-Za-z]+/g, (word) => word[0] + '_'.repeat(Math.max(1, word.length - 1)))
}

/**
 * props: `{ mode: 'dictation' | 'backtrans', items: [{ en, zh }], draftKey, onFinish(score, results) }`.
 * Each line is answered, checked against the original and kept with its diff.
 */
function SentenceDrill(props) {
  const mode = props.mode === 'backtrans' ? 'backtrans' : 'dictation'
  const lessonId = Number(props.lessonId) || 0
  const items = Array.isArray(props.items) ? props.items : []
  const audio = useLessonAudio()
  const { starWord, progress } = useNce()
  const wordbank = useWordbank().data?.wordbank ?? null
  const [draft, setDraft] = useState(() => readDrill(props.draftKey) ?? { answers: [], checked: [] })
  const [hints, setHints] = useState({})
  const [starred, setStarred] = useState({})
  const inputRefs = useRef(null)

  useEffect(() => {
    setDraft(readDrill(props.draftKey) ?? { answers: [], checked: [] })
    setHints({})
  }, [props.draftKey])

  const update = (next) => {
    setDraft(next)
    writeDrill(props.draftKey, next)
  }
  const answers = Array.isArray(draft.answers) ? draft.answers : []
  const checked = Array.isArray(draft.checked) ? draft.checked : []
  const results = items.map((item, index) => (checked[index] === true ? compareSentence(item.en, answers[index] ?? '') : null))
  const doneCount = results.filter((result) => result !== null).length
  const average = doneCount === 0 ? 0 : Math.round(results.reduce((sum, result) => sum + (result?.score ?? 0), 0) / doneCount)
  const finished = items.length > 0 && doneCount === items.length
  const missed = finished ? missedWords(results) : []
  const bankKeys = useMemo(() => new Set((wordbank?.words ?? []).map((word) => word?.key ?? normWord(word?.word))), [wordbank])

  const focusLine = (index) => {
    const node = inputRefs.current?.[index]
    if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
  }

  const checkLine = (index) => {
    const nextChecked = checked.slice()
    nextChecked[index] = true
    update({ answers, checked: nextChecked })
    if (index + 1 < items.length) {
      setTimeout(() => focusLine(index + 1), 0)
      if (mode === 'dictation') playLessonLine(lessonId, items[index + 1].lineIndex, items[index + 1].en)
    }
  }

  const setAnswer = (index, value) => {
    const nextAnswers = answers.slice()
    nextAnswers[index] = value
    const nextChecked = checked.slice()
    nextChecked[index] = false
    update({ answers: nextAnswers, checked: nextChecked })
  }

  if (items.length === 0) {
    return h('div', { className: 'nce-drill-empty' }, mode === 'backtrans'
      ? '这一课没有可回译的中文译文，可以直接进入下一步。'
      : '这一课没有可听写的句子，可以直接进入下一步。')
  }

  const hasOriginal = lessonId > 0 && nceAudioEnabled(lessonId)
  return h('div', { className: 'nce-drill' },
    h('div', { className: 'nce-drill-meter' },
      h('span', null, `${doneCount} / ${items.length} 句已核对`),
      doneCount > 0 ? h('span', { className: 'nce-drill-meter-avg' }, `平均 ${average}%`) : null,
      mode === 'dictation' && hasOriginal ? h(Badge, { tone: 'brand' }, '原声录音') : null,
      h(Bar, { value: doneCount, total: items.length }),
      doneCount > 0 ? h(Btn, {
        kind: 'quiet', size: 'sm', icon: 'refresh',
        onClick: () => update({ answers: [], checked: [] }),
      }, '重做') : null),
    h('ol', { className: 'nce-drill-list' }, items.map((item, index) => {
      const result = results[index]
      return h('li', { key: index, className: cx('nce-drill-item', result !== null && 'is-checked') },
        h('div', { className: 'nce-drill-prompt' },
          h('span', { className: 'nce-drill-no' }, String(index + 1).padStart(2, '0')),
          mode === 'dictation'
            ? h('span', { className: 'nce-drill-audio' },
              h(Btn, { kind: 'soft', size: 'sm', icon: 'play', onClick: () => playLessonLine(lessonId, item.lineIndex, item.en) }, '播放'),
              h(Btn, { kind: 'quiet', size: 'sm', onClick: () => playLessonLine(lessonId, item.lineIndex, item.en, { playbackRate: 0.75, fallbackRate: 105 }), title: '慢速播放' }, '慢速'))
            : h('span', { className: 'nce-drill-zh' }, item.zh),
          mode === 'backtrans' && result === null
            ? h(Btn, {
              kind: 'quiet', size: 'sm', icon: 'eye',
              onClick: () => setHints({ ...hints, [index]: !hints[index] }),
            }, hints[index] ? '收起提示' : '首字母提示')
            : null),
        mode === 'backtrans' && hints[index] && result === null
          ? h('div', { className: 'nce-drill-hint nce-en' }, backtransHint(item.en))
          : null,
        h('div', { className: 'nce-drill-answer' },
          h('input', {
            className: 'nce-drill-input nce-en',
            value: answers[index] ?? '',
            placeholder: mode === 'dictation' ? '听到什么写什么，拼不出来也先写' : '写出英文原句',
            spellCheck: false,
            autoComplete: 'off',
            ref: (node) => {
              if (inputRefs.current === null || inputRefs.current === undefined) inputRefs.current = []
              inputRefs.current[index] = node
            },
            onChange: (event) => setAnswer(index, event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                checkLine(index)
              }
            },
          }),
          h(Btn, { kind: result === null ? 'primary' : 'ghost', size: 'sm', onClick: () => checkLine(index) }, result === null ? '核对' : '再核对')),
        result !== null
          ? h('div', { className: 'nce-drill-result' },
            h(DiffLine, { result }),
            h('div', { className: 'nce-drill-original' },
              h('span', { className: 'nce-en' }, item.en),
              h(Speaker, {
                text: item.en,
                active: lessonId > 0 && audio.lessonId === lessonId && audio.playing && audio.lineIndex === item.lineIndex,
                onPlay: () => playLessonLine(lessonId, item.lineIndex, item.en, { toggle: true }),
              }),
              mode === 'dictation' && item.zh !== '' ? h('span', { className: 'nce-drill-original-zh' }, item.zh) : null))
          : null)
    })),
    finished
      ? h('div', { className: 'nce-drill-summary nce-card' },
        h('div', { className: 'nce-drill-summary-head' },
          h('strong', null, `本轮平均 ${average}%`),
          h('span', null, average >= 80 ? '达到过关线（≥80%），可以进入下一步。' : '建议把标红的句子再听 / 再写一遍，≥80% 再往前走。')),
        missed.length > 0
          ? h('div', { className: 'nce-drill-missed' },
            h('span', { className: 'nce-drill-missed-label' }, '这些词没写对：'),
            missed.map((word) => {
              const inBank = bankKeys.has(word)
              const isStarred = starred[word] === true || progress?.words?.[word]?.starred === true
              return h('span', { key: word, className: 'nce-drill-missed-word' },
                h('span', { className: 'nce-en' }, word),
                h(Speaker, { text: word }),
                inBank ? h(Btn, {
                  kind: 'quiet', size: 'sm', icon: 'star', active: isStarred,
                  title: isStarred ? '已加入记忆卡' : '加入记忆卡',
                  onClick: () => {
                    setStarred({ ...starred, [word]: true })
                    starWord(word, true).catch(() => {})
                  },
                }) : null)
            }))
          : null,
        props.onFinish !== undefined
          ? h('div', { className: 'nce-drill-summary-actions' },
            h(Btn, { kind: 'primary', icon: 'check', onClick: () => props.onFinish(average, results) }, props.finishLabel ?? '记录成绩'))
          : null)
      : null)
}

// ---------------------------------------------------------------------------
// Shadowing: original ▸ record ▸ compare
// ---------------------------------------------------------------------------

function recorderSupported() {
  return typeof navigator !== 'undefined'
    && navigator.mediaDevices !== undefined
    && typeof navigator.mediaDevices.getUserMedia === 'function'
    && typeof MediaRecorder !== 'undefined'
}

/** Per-line microphone takes, kept in memory only (never uploaded or stored). */
function useRecorder() {
  const [recording, setRecording] = useState(-1)
  const [clips, setClips] = useState({})
  const [error, setError] = useState('')
  const recorderRef = useRef(null)
  const clipsRef = useRef(null)

  useEffect(() => () => {
    for (const url of Object.values(clipsRef.current ?? {})) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // Best effort.
      }
    }
  }, [])

  const start = async (index) => {
    setError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream)
      const chunks = []
      recorder.ondataavailable = (event) => {
        if (event.data !== undefined && event.data.size > 0) chunks.push(event.data)
      }
      recorder.onstop = () => {
        for (const track of stream.getTracks()) track.stop()
        const url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
        setClips((previous) => {
          if (previous[index] !== undefined) URL.revokeObjectURL(previous[index])
          const next = { ...previous, [index]: url }
          clipsRef.current = next
          return next
        })
        setRecording(-1)
      }
      recorderRef.current = recorder
      stopSpeech()
      recorder.start()
      setRecording(index)
    } catch (failure) {
      setRecording(-1)
      setError(errorMessage(failure, '无法使用麦克风'))
    }
  }

  const stop = () => {
    try {
      recorderRef.current?.stop()
    } catch {
      setRecording(-1)
    }
  }

  const playClip = (index) => {
    const url = clips[index]
    if (url === undefined) return
    stopSpeech()
    try {
      new Audio(url).play().catch(() => {})
    } catch {
      // Ignore.
    }
  }

  return { supported: recorderSupported(), recording, clips, error, start, stop, playClip }
}

/** props: `{ lessonId?, items: [{ lineIndex, en, zh }], draftKey }` — returns nothing to the flow; the stage button records completion. */
function ShadowDrill(props) {
  const lessonId = Number(props.lessonId) || 0
  const items = Array.isArray(props.items) ? props.items : []
  const player = useSentencePlayer()
  const audio = useLessonAudio()
  const recorder = useRecorder()
  const [smooth, setSmooth] = useState(() => readDrill(props.draftKey)?.smooth ?? {})
  const smoothCount = items.filter((_, index) => smooth[index] === true).length

  const toggleSmooth = (index) => {
    const next = { ...smooth, [index]: !smooth[index] }
    setSmooth(next)
    writeDrill(props.draftKey, { smooth: next })
  }

  const hasOriginal = lessonId > 0 && nceAudioEnabled(lessonId)
  return h('div', { className: 'nce-drill' },
    h('div', { className: 'nce-drill-meter' },
      h('span', null, `${smoothCount} / ${items.length} 句读顺了`),
      hasOriginal ? h(Badge, { tone: 'brand' }, '原声录音') : null,
      h(Bar, { value: smoothCount, total: items.length }),
      player.playing
        ? h(Btn, { kind: 'soft', size: 'sm', icon: 'close', onClick: player.stop }, '停止')
        : h(Btn, {
          kind: 'soft', size: 'sm', icon: 'play',
          title: '每句播完留出跟读的停顿',
          onClick: () => player.play(items, { lessonId, gap: 1.2 }),
        }, '自动跟读（整篇）')),
    recorder.supported ? null : h('p', { className: 'nce-drill-note' }, '当前环境不支持录音：跟读后凭耳朵对比原声，读顺了就勾上。'),
    recorder.error !== '' ? h('p', { className: 'nce-drill-note is-error' }, `录音失败：${recorder.error}`) : null,
    h('ol', { className: 'nce-drill-list' }, items.map((item, index) => {
      const isRecording = recorder.recording === index
      const linePlaying = player.index === index || (lessonId > 0 && audio.lessonId === lessonId && audio.playing && audio.lineIndex === item.lineIndex)
      return h('li', {
        key: index,
        className: cx('nce-drill-item nce-shadow-item', linePlaying && 'is-playing', smooth[index] === true && 'is-checked'),
      },
      h('div', { className: 'nce-shadow-text' },
        h('span', { className: 'nce-drill-no' }, String(index + 1).padStart(2, '0')),
        h('span', { className: 'nce-shadow-en nce-en' }, item.en),
        item.zh !== '' ? h('span', { className: 'nce-shadow-zh' }, item.zh) : null),
      h('div', { className: 'nce-shadow-actions' },
        h(Btn, { kind: 'ghost', size: 'sm', icon: 'sound', onClick: () => playLessonLine(lessonId, item.lineIndex, item.en, { toggle: true }) }, '原声'),
        recorder.supported
          ? h(Btn, {
            kind: isRecording ? 'primary' : 'ghost', size: 'sm', icon: isRecording ? 'close' : 'pen',
            onClick: () => (isRecording ? recorder.stop() : recorder.start(index)),
          }, isRecording ? '停止录音' : '录我的')
          : null,
        recorder.clips[index] !== undefined
          ? h(Btn, { kind: 'ghost', size: 'sm', icon: 'play', onClick: () => recorder.playClip(index) }, '听我的')
          : null,
        h(Btn, {
          kind: smooth[index] === true ? 'soft' : 'quiet', size: 'sm', icon: 'check',
          active: smooth[index] === true,
          onClick: () => toggleSmooth(index),
        }, '读顺了')))
    })))
}

// ---------------------------------------------------------------------------
// Blind listening: the whole text, no words on screen
// ---------------------------------------------------------------------------

/** props: `{ lessonId?, items, draftKey, compact? }` — counts full passes; text stays hidden until asked. */
function ListenDrill(props) {
  const lessonId = Number(props.lessonId) || 0
  const items = Array.isArray(props.items) ? props.items : []
  const player = useSentencePlayer()
  const audio = useLessonAudio()
  const saved = readDrill(props.draftKey) ?? {}
  const [passes, setPasses] = useState(Number(saved.passes) || 0)
  const [gist, setGist] = useState(typeof saved.gist === 'string' ? saved.gist : '')
  const [reveal, setReveal] = useState(false)
  const hasOriginal = lessonId > 0 && nceAudioEnabled(lessonId)

  const persist = (patch) => writeDrill(props.draftKey, { passes, gist, ...patch })

  const playAll = async () => {
    const complete = await player.play(items, { lessonId })
    if (complete) {
      const next = passes + 1
      setPasses(next)
      persist({ passes: next })
    }
  }

  let activeIndex = player.index
  if (player.playing && player.nativeMode && audio.lessonId === lessonId && audio.lineIndex >= 0) {
    const mapped = items.findIndex((item) => item.lineIndex === audio.lineIndex)
    if (mapped >= 0) activeIndex = mapped
  }

  return h('div', { className: 'nce-listen' },
    h('div', { className: 'nce-listen-stage' },
      h('button', {
        type: 'button',
        className: cx('nce-listen-play', player.playing && 'is-playing'),
        onClick: () => (player.playing ? player.stop() : playAll()),
        'aria-label': player.playing ? '停止播放' : '播放全文',
      }, Icon(player.playing ? 'close' : 'play', 26)),
      h('div', { className: 'nce-listen-info' },
        h('div', { className: 'nce-listen-title-row' },
          h('div', { className: 'nce-listen-title' }, player.playing ? `正在播放 第 ${activeIndex + 1} / ${items.length} 句` : passes === 0 ? '播放全文' : `再听一遍（已听 ${passes} 遍）`),
          hasOriginal ? h(Badge, { tone: 'brand' }, '原声录音') : null),
        h('div', { className: 'nce-listen-dots' }, items.map((_, index) => h('i', {
          key: index,
          className: cx('nce-listen-dot', player.playing && index < activeIndex && 'is-past', player.playing && activeIndex === index && 'is-now'),
        }))),
        h('div', { className: 'nce-listen-passes' }, [1, 2, 3].map((pass) => h('span', {
          key: pass,
          className: cx('nce-listen-pass', passes >= pass && 'is-done'),
        }, passes >= pass ? Icon('check', 11) : null, `第 ${pass} 遍`))))),
    props.compact === true ? null : h('label', { className: 'nce-listen-gist' },
      h('span', null, '听完写下你抓到的大意（中文也行）：谁、在哪、发生了什么？'),
      h('textarea', {
        value: gist,
        rows: 2,
        placeholder: '例如：老师在找一件白衬衫的主人……',
        onChange: (event) => {
          setGist(event.target.value)
          persist({ gist: event.target.value })
        },
      })),
    h('div', { className: 'nce-listen-reveal' },
      h(Btn, {
        kind: 'quiet', size: 'sm', icon: 'eye',
        onClick: () => setReveal(!reveal),
      }, reveal ? '隐藏原文' : passes < 3 ? '偷看原文（建议听满 3 遍再看）' : '对照原文'),
      reveal ? h('ol', { className: 'nce-listen-text nce-en' }, items.map((item, index) => h('li', { key: index }, item.en))) : null))
}

addCss(`
  .nce-drill { display: flex; flex-direction: column; gap: 10px; }
  .nce-drill-empty, .nce-drill-note {
    margin: 0; padding: 12px 14px; border-radius: 10px; font-size: 12.5px; line-height: 1.7;
    color: var(--dsw-alias-label-secondary, #8a8f98);
    background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.05));
  }
  .nce-drill-note.is-error { color: var(--dsw-alias-state-danger-primary, #d64545); }
  .nce-drill-meter {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    font-size: 12px; color: var(--dsw-alias-label-secondary, #8a8f98);
  }
  .nce-drill-meter .nce-bar { flex: 1; min-width: 80px; }
  .nce-drill-meter-avg { font-weight: 650; color: var(--dsw-alias-label-primary, #1f2328); font-variant-numeric: tabular-nums; }
  .nce-drill-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .nce-drill-item {
    display: flex; flex-direction: column; gap: 8px; padding: 12px 14px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); border-radius: 12px;
    background: var(--dsw-alias-bg-base, #fff);
    transition: border-color .15s ease, background .15s ease;
  }
  .nce-drill-item.is-checked { background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.035)); }
  .nce-drill-item.is-playing { border-color: var(--dsw-alias-brand-primary, #4c8dff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 14%, transparent); }
  .nce-drill-prompt { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .nce-drill-no { flex: none; width: 22px; font-size: 10.5px; font-weight: 650; color: var(--dsw-alias-label-secondary, #8a8f98); font-variant-numeric: tabular-nums; }
  .nce-drill-audio { display: inline-flex; gap: 4px; }
  .nce-drill-zh { flex: 1; min-width: 0; font-size: 13.5px; line-height: 1.6; }
  .nce-drill-hint { padding-left: 30px; font-size: 14px; letter-spacing: .06em; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-drill-answer { display: flex; gap: 8px; padding-left: 30px; }
  .nce-drill-input {
    flex: 1; min-width: 0; height: 34px; padding: 0 11px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3)); border-radius: 9px;
    background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328);
    font-size: 15px; outline: none;
  }
  .nce-drill-input:focus { border-color: var(--dsw-alias-brand-primary, #4c8dff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 16%, transparent); }
  .nce-drill-result { display: flex; flex-direction: column; gap: 4px; padding-left: 30px; }
  .nce-drill-original { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-drill-original-zh { font-size: 12px; }
  .nce-diff { display: flex; align-items: baseline; gap: 10px; }
  .nce-diff-score { flex: none; font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px; font-variant-numeric: tabular-nums; }
  .nce-diff-score.is-good { color: var(--dsw-alias-state-success-primary, #2e9e5b); background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 12%, transparent); }
  .nce-diff-score.is-mid { color: #b7791f; background: rgba(214, 158, 46, .14); }
  .nce-diff-score.is-low { color: var(--dsw-alias-state-danger-primary, #d64545); background: color-mix(in srgb, var(--dsw-alias-state-danger-primary, #d64545) 12%, transparent); }
  .nce-diff-words { display: flex; flex-wrap: wrap; gap: 3px 6px; font-size: 15px; line-height: 1.6; }
  .nce-diff-wrong s, .nce-diff-extra { color: var(--dsw-alias-state-danger-primary, #d64545); text-decoration-thickness: 1.5px; }
  .nce-diff-wrong b, .nce-diff-miss { color: var(--dsw-alias-state-success-primary, #2e9e5b); font-weight: 650; }
  .nce-diff-wrong { display: inline-flex; gap: 3px; }
  .nce-diff-miss { border-bottom: 1.5px dashed currentColor; }
  .nce-drill-summary { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; }
  .nce-drill-summary-head { display: flex; flex-direction: column; gap: 3px; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-drill-summary-head strong { font-size: 15px; color: var(--dsw-alias-label-primary, #1f2328); }
  .nce-drill-missed { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12.5px; }
  .nce-drill-missed-label { color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-drill-missed-word {
    display: inline-flex; align-items: center; gap: 2px; padding: 1px 2px 1px 9px; border-radius: 999px;
    background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); font-size: 13.5px;
  }
  .nce-drill-summary-actions { display: flex; gap: 8px; }

  .nce-shadow-item { flex-direction: row; align-items: center; flex-wrap: wrap; }
  .nce-shadow-text { flex: 1 1 280px; min-width: 0; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .nce-shadow-en { font-size: 15px; line-height: 1.55; }
  .nce-shadow-zh { flex-basis: 100%; padding-left: 30px; font-size: 12px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-shadow-actions { display: flex; gap: 4px; flex-wrap: wrap; }

  .nce-listen { display: flex; flex-direction: column; gap: 14px; }
  .nce-listen-stage {
    display: flex; align-items: center; gap: 18px; padding: 20px 22px; border-radius: 16px;
    background:
      radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 12%, transparent) 0%, transparent 60%),
      var(--dsw-alias-bg-layer-1, rgba(127,127,127,.05));
  }
  .nce-listen-play {
    flex: none; width: 64px; height: 64px; border-radius: 50%; border: 0; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
    background: var(--dsw-alias-brand-primary, #4c8dff); color: var(--dsw-alias-bg-base, #fff);
    box-shadow: 0 8px 22px color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 32%, transparent);
    transition: transform .15s ease;
  }
  .nce-listen-play:hover { transform: scale(1.04); }
  .nce-listen-play.is-playing { animation: nce-pulse 1.6s ease-in-out infinite; }
  @keyframes nce-pulse { 50% { box-shadow: 0 0 0 10px color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 12%, transparent); } }
  .nce-listen-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 9px; }
  .nce-listen-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .nce-listen-title { font-size: 15px; font-weight: 650; }
  .nce-listen-dots { display: flex; flex-wrap: wrap; gap: 4px; }
  .nce-listen-dot { width: 18px; height: 5px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.2)); transition: background .2s ease; }
  .nce-listen-dot.is-past { background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 45%, transparent); }
  .nce-listen-dot.is-now { background: var(--dsw-alias-brand-primary, #4c8dff); }
  .nce-listen-passes { display: flex; gap: 6px; flex-wrap: wrap; }
  .nce-listen-pass {
    display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px;
    font-size: 11px; color: var(--dsw-alias-label-secondary, #8a8f98);
    border: 1px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.4));
  }
  .nce-listen-pass.is-done {
    border-style: solid; border-color: transparent;
    color: var(--dsw-alias-state-success-primary, #2e9e5b);
    background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 12%, transparent);
  }
  .nce-listen-gist { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-listen-gist textarea {
    resize: vertical; padding: 9px 11px; border-radius: 10px; font: inherit; font-size: 13px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3));
    background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328);
  }
  .nce-listen-reveal { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
  .nce-listen-text { margin: 0; padding-left: 22px; font-size: 14px; line-height: 1.9; }
`)
