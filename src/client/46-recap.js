// Layer: 46 recap — depends on: 00–07 foundation, 12-study-domain (review queue/ladder), 34 (drills).
// 课文回顾: spaced review of whole lessons. Each due lesson is a 3–5 minute
// retrieval round — blind-listen once, rebuild three lines from memory, then
// rate how it went; the rating moves the lesson along its 1/3/7/14/30/60-day ladder.

const RECAP_LINES = 3

/** Three lines that stay the same for a lesson on a given day (stable across remounts). */
function recapPick(items, lessonId, day) {
  const seed = `${day}:${lessonId}`
  const scored = items.map((item, index) => {
    let hash = 0
    for (const char of `${seed}:${index}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
    return { item, hash }
  })
  return scored.sort((left, right) => left.hash - right.hash).slice(0, RECAP_LINES).map((entry) => entry.item)
}

function RecapSession(props) {
  const lessonId = props.lessonId
  const { rateLessonReview, progress, openLesson } = useNce()
  const lessonState = useLesson(lessonId)
  const lesson = lessonState.data !== null && Number(lessonState.data?.id) === lessonId ? lessonState.data : null
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)
  const [drillScore, setDrillScore] = useState(null)
  const today = dayKey(new Date())
  const review = lessonStudyOf(progress, lessonId).review

  useEffect(() => {
    setDrillScore(null)
    setError(null)
  }, [lessonId])

  if (lesson === null) {
    return lessonState.error !== null
      ? h(DatasetErrorBox, { error: lessonState.error, title: '课程加载失败', onRetry: lessonState.reload })
      : h(Loading, { text: `正在打开第 ${lessonId} 课…` })
  }

  const items = studySentences(lesson)
  const withZh = items.filter((item) => item.zh !== '')
  const mode = lessonId % 2 === 1 && withZh.length > 0 ? 'backtrans' : 'dictation'
  const picked = recapPick(mode === 'backtrans' ? withZh : items, lessonId, today)
  const rung = Math.min(Number(review?.step) || 0, LESSON_REVIEW_LADDER.length - 1)

  const rate = (rating) => {
    setPending(true)
    setError(null)
    rateLessonReview(lessonId, rating)
      .then(() => {
        writeDrill(`recap-${mode}:${lessonId}:${today}`, null)
        props.onRated()
      })
      .catch(setError)
      .finally(() => setPending(false))
  }

  const suggested = drillScore === null ? '' : drillScore >= 95 ? 'easy' : drillScore >= 80 ? 'good' : drillScore >= 55 ? 'hard' : 'again'

  return h('div', { className: 'nce-recap-session' },
    h('header', { className: 'nce-recap-head' },
      h('div', null,
        h('div', { className: 'nce-recap-eyebrow' }, `第 ${rung + 1} 次回顾 · 间隔阶梯 ${LESSON_REVIEW_LADDER.join(' → ')} 天`),
        h('h2', { className: 'nce-recap-title' }, `第 ${lessonId} 课 `, h('span', { className: 'nce-en' }, String(lesson.titleEn ?? '').trim())),
        String(lesson.titleZh ?? '').trim() !== '' ? h('div', { className: 'nce-recap-zh' }, lesson.titleZh) : null),
      h(Btn, { kind: 'quiet', size: 'sm', icon: 'book', onClick: () => openLesson(lessonId) }, '打开整课')),
    h('div', { className: 'nce-recap-step' },
      h('div', { className: 'nce-recap-step-title' }, h('span', null, '1'), '盲听一遍，不看原文'),
      h(ListenDrill, { lessonId, items, draftKey: `recap-listen:${lessonId}:${today}`, compact: true })),
    h('div', { className: 'nce-recap-step' },
      h('div', { className: 'nce-recap-step-title' }, h('span', null, '2'),
        mode === 'backtrans' ? `从记忆里回译 ${picked.length} 句` : `听写 ${picked.length} 句`),
      h(SentenceDrill, {
        lessonId, mode, items: picked, draftKey: `recap-${mode}:${lessonId}:${today}`,
        finishLabel: '看看给自己打几分',
        onFinish: (score) => setDrillScore(score),
      })),
    h('div', { className: 'nce-recap-step' },
      h('div', { className: 'nce-recap-step-title' }, h('span', null, '3'), '这一课还记得多少？'),
      drillScore !== null ? h('p', { className: 'nce-recap-suggest' }, `本轮 ${drillScore}%，建议选「${LESSON_REVIEW_RATINGS.find((item) => item.id === suggested)?.label ?? ''}」。`) : null,
      error !== null ? h(ErrorBox, { error, title: '评分没有保存' }) : null,
      h('div', { className: 'nce-recap-rates' }, LESSON_REVIEW_RATINGS.map((item) => h('button', {
        key: item.id,
        type: 'button',
        disabled: pending,
        className: cx('nce-recap-rate', `is-${item.id}`, suggested === item.id && 'is-suggested'),
        onClick: () => rate(item.id),
      }, h('b', null, item.label), h('span', null, item.hint))))))
}

function RecapPage() {
  const { progress, go } = useNce()
  const [doneCount, setDoneCount] = useState(0)
  const queue = lessonReviewQueue(progress, Date.now())

  if (progress === null) return h('div', { className: 'nce-wrap' }, h(Loading, { text: '正在读取回顾队列…' }))

  return h('div', { className: 'nce-wrap nce-recap' },
    h('div', { className: 'nce-recap-top' },
      h(Btn, { kind: 'quiet', size: 'sm', icon: 'arrowLeft', onClick: () => go('today') }, '今日'),
      h('span', { className: 'nce-recap-count' }, queue.length > 0 ? `还剩 ${queue.length} 课 · 已回顾 ${doneCount} 课` : `今天回顾了 ${doneCount} 课`)),
    queue.length === 0
      ? h(Empty, {
        icon: 'check',
        title: doneCount > 0 ? '今天的课文回顾完成了' : '现在没有到期的课文回顾',
        text: '过关的课会在 1、3、7、14、30、60 天后回来找你。每次只要 3–5 分钟，比一次性重学一遍省力得多。',
        action: h(Btn, { kind: 'primary', icon: 'home', onClick: () => go('today') }, '回到今日'),
      })
      : h(RecapSession, { key: queue[0].id, lessonId: queue[0].id, onRated: () => setDoneCount(doneCount + 1) }))
}

addCss(`
  .nce-recap { display: flex; flex-direction: column; gap: 14px; max-width: 860px; }
  .nce-recap-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .nce-recap-count { font-size: 12px; color: var(--dsw-alias-label-secondary, #8a8f98); font-variant-numeric: tabular-nums; }
  .nce-recap-session { display: flex; flex-direction: column; gap: 14px; }
  .nce-recap-head {
    display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
    padding: 18px 20px; border-radius: 16px; background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.045));
  }
  .nce-recap-eyebrow { font-size: 10.5px; font-weight: 650; letter-spacing: .06em; color: var(--dsw-alias-brand-primary, #4c8dff); }
  .nce-recap-title { margin: 6px 0 0; font-size: 20px; font-weight: 700; }
  .nce-recap-zh { margin-top: 3px; font-size: 13px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-recap-step { display: flex; flex-direction: column; gap: 10px; }
  .nce-recap-step-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 680; }
  .nce-recap-step-title > span {
    width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
    font-size: 11px; color: var(--dsw-alias-bg-base, #fff); background: var(--dsw-alias-brand-primary, #4c8dff);
  }
  .nce-recap-suggest { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-recap-rates { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
  .nce-recap-rate {
    display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 12px 8px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24)); border-radius: 12px;
    background: var(--dsw-alias-bg-base, #fff); color: inherit; font: inherit; cursor: pointer;
    transition: border-color .14s ease, transform .14s ease;
  }
  .nce-recap-rate:hover { transform: translateY(-1px); border-color: var(--dsw-alias-border-l2, rgba(127,127,127,.5)); }
  .nce-recap-rate b { font-size: 14px; }
  .nce-recap-rate span { font-size: 11px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-recap-rate.is-again b { color: var(--dsw-alias-state-danger-primary, #d64545); }
  .nce-recap-rate.is-hard b { color: #b7791f; }
  .nce-recap-rate.is-good b { color: var(--dsw-alias-state-success-primary, #2e9e5b); }
  .nce-recap-rate.is-easy b { color: var(--dsw-alias-brand-primary, #4c8dff); }
  .nce-recap-rate.is-suggested { border-color: var(--dsw-alias-brand-primary, #4c8dff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 14%, transparent); }
  @container (max-width: 560px) {
    .nce-recap-rates { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
`)
