// Layer: 04 speech — depends on: 00-platform (hooks), 02-persistence (`readPrefs`), 03-api (`API_BASE`).
// Translation-plugin TTS bridge with browser-speech fallback, shared audio state and playText/useSpeaking.

// ---- local TTS playback ---------------------------------------------------

/** The translation plugin hosts the same Edge neural / macOS voices we use. */
const TRANSLATE_API = '/dsh-translate/api'
const DICT_AUDIO_ORIGIN = 'https://dict.youdao.com/dictvoice'
const VOICE_PREVIEW_TEXT = 'This is how your English will sound.'
/** Same labels and order as the translation panel. */
const SPEECH_RATE_OPTIONS = [
  { value: 100, label: '慢' },
  { value: 140, label: '稍慢' },
  { value: 165, label: '正常' },
  { value: 190, label: '快' },
]
/** Used when the translation plugin is disabled, so the picker stays usable. */
const FALLBACK_VOICES = [
  { name: 'Samantha', label: 'Samantha · 本机', value: 'say:Samantha', provider: 'say' },
  { name: 'Daniel', label: 'Daniel · 本机', value: 'say:Daniel', provider: 'say' },
  { name: '浏览器', label: '浏览器内置语音', value: 'browser:', provider: 'browser' },
]

let ttsInfoCache
let ttsInfoPending

/** Voice list + engine status, read from the translation plugin when it is on. */
function fetchTtsInfo() {
  if (ttsInfoCache !== undefined) return Promise.resolve(ttsInfoCache)
  if (ttsInfoPending !== undefined) return ttsInfoPending
  ttsInfoPending = fetch(`${TRANSLATE_API}/info`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      const info = data !== null && typeof data === 'object' ? data.tts : null
      const usable = info !== null && typeof info === 'object' && Array.isArray(info.voices) && info.voices.length > 0
      // Only a real answer is cached; a miss is retried the next time the menu mounts.
      ttsInfoCache = usable ? info : undefined
      ttsInfoPending = undefined
      return usable ? info : null
    })
    .catch(() => {
      ttsInfoPending = undefined
      ttsInfoCache = undefined
      return null
    })
  return ttsInfoPending
}

function useTtsInfo() {
  const [state, setState] = useState(() => ({ info: ttsInfoCache ?? null, loading: ttsInfoCache === undefined }))
  useEffect(() => {
    let alive = true
    fetchTtsInfo().then((info) => {
      if (alive) setState({ info, loading: false })
    })
    return () => {
      alive = false
    }
  }, [])
  return state
}

/**
 * Render one clip to a playable blob URL. The translation plugin serves the
 * shared Edge/本机 voices; the NCE host `say` route is the offline fallback.
 */
async function fetchAudioUrl(text, voice, rate) {
  try {
    const response = await fetch(`${TRANSLATE_API}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, voice, rate }),
    })
    if (response.ok) return URL.createObjectURL(await response.blob())
  } catch {
    // Fall through to the local voice.
  }
  try {
    const response = await fetch(`${API_BASE}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, rate }),
    })
    if (response.ok) return URL.createObjectURL(await response.blob())
  } catch {
    // The browser voice is the last resort.
  }
  return null
}

const audioState = { playing: false, text: '' }
const audioListeners = new Set()
const audioStoppers = new Set()
const audioCache = new Map()
const dictAudioFailed = new Set()
let audioElement = null
let speechSeq = 0

/** Allow higher-layer audio engines (e.g. NCE original MP3) to stop cleanly when TTS starts. */
function registerAudioStopper(stopper) {
  if (typeof stopper === 'function') audioStoppers.add(stopper)
}

/** Single words, short phrases and abbreviations (e.g. "handbag", "air hostess", "the U.S.") fit human dictionary audio. */
function isDictAudioEligible(text) {
  const value = String(text ?? '').trim()
  if (value === '' || value.length > 36) return false
  if (/[?!,:;()[\]"]/.test(value)) return false
  if (!/^[A-Za-z][A-Za-z0-9'.\- ]*$/.test(value)) return false
  const words = value.split(/\s+/).filter(Boolean)
  return words.length >= 1 && words.length <= 3
}

function dictAudioUrl(word, accent) {
  const type = accent === 'uk' ? 1 : 2
  return `${DICT_AUDIO_ORIGIN}?audio=${encodeURIComponent(word)}&type=${type}`
}

function playDictAudioUrl(url, displayText, playbackRate, seq) {
  if (typeof Audio === 'undefined') return Promise.resolve(false)
  const element = audioElementOf()
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      element.removeEventListener('error', onFail)
      resolve(ok)
    }
    const onFail = () => finish(false)
    const timer = setTimeout(() => finish(false), 6000)
    element.addEventListener('error', onFail)
    element.src = url
    try {
      element.playbackRate = playbackRate
    } catch {
      // Best effort.
    }
    setAudioState(true, displayText)
    element.play().then(() => finish(speechSeq === seq)).catch(() => finish(false))
  })
}

function emitAudio() {
  const snapshot = { playing: audioState.playing, text: audioState.text }
  for (const listener of audioListeners) {
    try {
      listener(snapshot)
    } catch {
      // Keep the other listeners alive.
    }
  }
}

function setAudioState(playing, text) {
  audioState.playing = playing
  audioState.text = playing ? String(text ?? '') : ''
  emitAudio()
}

function audioElementOf() {
  if (audioElement !== null) return audioElement
  const element = new Audio()
  element.preload = 'auto'
  element.addEventListener('ended', () => setAudioState(false, ''))
  element.addEventListener('error', () => setAudioState(false, ''))
  audioElement = element
  return element
}

function stopSpeech(options) {
  speechSeq += 1
  if (options?.keepExternal !== true) {
    for (const stopper of audioStoppers) {
      try {
        stopper()
      } catch {
        // Keep the rest of teardown alive.
      }
    }
  }
  if (typeof window !== 'undefined' && window.speechSynthesis !== undefined) {
    try {
      window.speechSynthesis.cancel()
    } catch {
      // Best effort.
    }
  }
  if (audioElement !== null) {
    try {
      audioElement.pause()
      audioElement.currentTime = 0
    } catch {
      // Best effort.
    }
  }
  setAudioState(false, '')
}

function speakWithBrowser(text) {
  if (typeof window === 'undefined' || window.speechSynthesis === undefined) return false
  try {
    const utterance = new window.SpeechSynthesisUtterance(text)
    utterance.lang = 'en-US'
    utterance.rate = 0.95
    utterance.onend = () => setAudioState(false, '')
    utterance.onerror = () => setAudioState(false, '')
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(utterance)
    setAudioState(true, text)
    return true
  } catch {
    setAudioState(false, '')
    return false
  }
}

/**
 * Speak one English word/sentence:
 * - Words / short phrases (1–3 words) use real human dictionary MP3 audio when
 *   `useOriginalAudio` is enabled, falling back automatically if offline;
 * - Sentences and fallbacks run through the shared translation-plugin Edge /
 *   macOS TTS pipeline, with browser Web Speech as the last resort.
 */
async function playText(text, options) {
  const value = String(text ?? '').trim()
  if (value === '') return
  const trimmed = value.length > 280 ? value.slice(0, 280) : value
  const prefs = readPrefs()
  const rate = options?.rate ?? prefs.rate
  const voice = options?.voice ?? prefs.voice
  stopSpeech()
  const seq = speechSeq

  if (prefs.useOriginalAudio !== false && options?.forceTts !== true && isDictAudioEligible(trimmed)) {
    const accent = prefs.dictAccent === 'uk' ? 'uk' : 'us'
    const dictKey = `${accent}\u0000${trimmed.toLowerCase()}`
    if (!dictAudioFailed.has(dictKey)) {
      const ok = await playDictAudioUrl(dictAudioUrl(trimmed, accent), trimmed, rate <= 105 ? 0.85 : 1, seq)
      if (ok || speechSeq !== seq) return
      if (dictAudioFailed.size < 200) dictAudioFailed.add(dictKey)
    }
  }

  const cacheKey = `${voice}\u0000${rate}\u0000${trimmed}`
  try {
    let url = audioCache.get(cacheKey)
    if (url === undefined) {
      url = await fetchAudioUrl(trimmed, voice, rate)
      if (speechSeq !== seq) return
      if (url === null) throw new Error('tts unavailable')
      if (audioCache.size >= 120) {
        const first = audioCache.keys().next().value
        const stale = audioCache.get(first)
        audioCache.delete(first)
        try {
          URL.revokeObjectURL(stale)
        } catch {
          // Best effort.
        }
      }
      audioCache.set(cacheKey, url)
    }
    if (speechSeq !== seq) return
    const element = audioElementOf()
    element.src = url
    try {
      element.playbackRate = 1
    } catch {
      // Best effort.
    }
    setAudioState(true, trimmed)
    await element.play().catch(() => {
      setAudioState(false, '')
      throw new Error('playback blocked')
    })
  } catch (error) {
    if (speechSeq !== seq) return
    if (!speakWithBrowser(trimmed)) setAudioState(false, '')
    else if (isAbortError(error)) setAudioState(false, '')
  }
}

function useSpeaking() {
  const [snapshot, setSnapshot] = useState(() => ({ playing: audioState.playing, text: audioState.text }))
  useEffect(() => {
    audioListeners.add(setSnapshot)
    return () => {
      audioListeners.delete(setSnapshot)
    }
  }, [])
  return snapshot
}
