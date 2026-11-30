// Layer: 35 study flow — depends on: 00-platform, 02-persistence (`readUiFlag`/`writeUiFlag`), 06-store (`useNce`), 07-ui,
// 12-study-domain (stages, `lessonStudyOf`), 30/31/32 (paper, homework, lesson sections) and 34 (drills).
// 学习闭环: the guided way through one lesson. A stepper on top, one stage at a
// time below — each stage says what to do *and why* — and a mastery card that
// hands the lesson over to spaced review.

function StudyStepper(props) {
  const info = props.info
  return h('ol', { className: 'nce-flow-steps', 'aria-label': '本课学习闭环' }, info.plan.map((stageId, index) => {
    const meta = STUDY_STAGE_META[stageId]
    const done = info.legacyDone || info.stages[stageId] === true
    const current = props.active === stageId
    const recommended = info.next === stageId
    return h('li', { key: stageId },
      h('button', {
        type: 'button',
        className: cx('nce-flow-step', done && 'is-done', current && 'is-current', recommended && 'is-next'),
        onClick: () => props.onPick(stageId),
        title: `${meta.label}：${meta.goal}`,
      },
      h('span', { className: 'nce-flow-step-mark' }, done ? Icon('check', 12) : String(index + 1)),
      h('span', { className: 'nce-flow-step-text' },
        h('span', { className: 'nce-flow-step-label' }, meta.label),
        h('span', { className: 'nce-flow-step-min' }, `${meta.minutes} 分钟`))))
  }))
}

/** The 精读 self-check: comprehension, words, and explaining the grammar in your own words (Feynman). */
const INTENSIVE_CHECKS = [
  '不看译文，每一句都能说出意思',
  '本课生词会读、会拼、知道怎么用',
  '合上书，能用自己的话把本课语法讲给别人听（费曼）',
]

function IntensiveStage(props) {
  const lesson = props.lesson
  const lessonId = Number(lesson.id)
  const [videoOpen, setVideoOpen] = useState(() => readUiFlag(`video-open:${lessonId}`))
  const [checks, setChecks] = useState(() => INTENSIVE_CHECKS.map((_, index) => readUiFlag(`intensive:${lessonId}:${index}`)))
  return h('div', { className: 'nce-flow-intensive' },
    h('div', { className: 'nce-flow-video' },
      h(Btn, {
        kind: 'ghost', size: 'sm', icon: videoOpen ? 'chevronDown' : 'video',
        onClick: () => {
          writeUiFlag(`video-open:${lessonId}`, !videoOpen)
          setVideoOpen(!videoOpen)
        },
      }, videoOpen ? '收起讲解视频' : '看老师讲解视频（B 站）'),
      videoOpen ? h(LessonVideoSection, { id: lessonId, lesson }) : null),
    h('div', { className: 'nce-lesson-cols' },
      h(Section, { title: '课文', hint: '逐句点读，弄懂每句的意思和结构' }, h(LessonTextSection, { lesson })),
      h(Section, { title: '生词', hint: '★ 加入记忆卡，交给间隔重复' }, h(LessonWordsSection, { lesson }))),
    h(Section, { title: '语法', hint: '课文注释 + 课堂笔记' }, h(LessonGrammarSection, { lesson })),
    h('div', { className: 'nce-flow-checks nce-card' },
      h('div', { className: 'nce-flow-checks-title' }, '过关自检'),
      INTENSIVE_CHECKS.map((text, index) => h('label', { key: index, className: cx('nce-flow-check', checks[index] && 'is-done') },
        h('input', {
          type: 'checkbox',
          checked: checks[index] === true,
          onChange: () => {
            const next = checks.slice()
            next[index] = !next[index]
            writeUiFlag(`intensive:${lessonId}:${index}`, next[index])
            setChecks(next)
          },
        }),
        h('span', null, text)))))
}

function ExerciseStage(props) {
  const lesson = props.lesson
  return h('div', { className: 'nce-lesson-exercise' },
    h(LessonHomeworkChecklist, { id: Number(lesson.id), lesson }),
    h(LessonPracticeBlocks, { lesson }),
    h(LessonExerciseTab, { key: `paper-${lesson.id}`, lesson }))
}

function StudyMastered(props) {
  const { openLesson, go } = useNce()
  const info = props.info
  const lessonId = props.lessonId
  return h('div', { className: 'nce-flow-mastered' },
    h('div', { className: 'nce-flow-mastered-icon' }, Icon('check', 22)),
    h('div', { className: 'nce-flow-mastered-body' },
      h('div', { className: 'nce-flow-mastered-title' }, `第 ${lessonId} 课已过关`),
      h('p', null, info.review !== null
        ? `已进入课文回顾：${nextReviewLabel(info.review, Date.now())}，之后按 1 → 3 → 7 → 14 → 30 天的间隔再回来，每次 3–5 分钟。`
        : '这一课在新版之前就学完了，去「今日」把它加入课文回顾，按间隔复习才不会忘。'),
      h('div', { className: 'nce-flow-mastered-actions' },
        lessonId < 144 ? h(Btn, { kind: 'primary', icon: 'arrowRight', onClick: () => openLesson(lessonId + 1, 'loop') }, `开始第 ${lessonId + 1} 课`) : null,
        h(Btn, { kind: 'ghost', icon: 'home', onClick: () => go('today') }, '回到今日'))))
}

/** props: `{ lesson, startStage? }` */
function StudyFlow(props) {
  const lesson = props.lesson
  const lessonId = Number(lesson.id)
  const { progress, studyStage } = useNce()
  const info = lessonStudyOf(progress, lessonId)
  const items = useMemo(() => studySentences(lesson), [lesson])
  const pick = (stageId) => (info.plan.includes(stageId) ? stageId : '')
  const [active, setActive] = useState(() => pick(props.startStage) || info.next || info.plan[0])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)
  const [justMastered, setJustMastered] = useState(false)
  const topRef = useRef(null)

  useEffect(() => {
    setActive(pick(props.startStage) || lessonStudyOf(progress, lessonId).next || stagesForLesson(lessonId)[0])
    setJustMastered(false)
  }, [lessonId, props.startStage])

  const stage = STUDY_STAGE_META[active] ?? STUDY_STAGE_META[info.plan[0]]
  const done = info.legacyDone || info.stages[stage.id] === true
  const position = info.plan.indexOf(stage.id)
  const nextId = info.plan.slice(position + 1).find((id) => !info.stages[id]) ?? info.plan[position + 1] ?? ''

  const goTo = (stageId) => {
    setActive(stageId)
    const node = topRef.current
    if (node !== null && node !== undefined && typeof node.scrollIntoView === 'function') node.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const complete = (score) => {
    setPending(true)
    setError(null)
    studyStage(lessonId, stage.id, true, score)
      .then((result) => {
        if (result.mastered === true) setJustMastered(true)
        else if (nextId !== '') goTo(nextId)
      })
      .catch(setError)
      .finally(() => setPending(false))
  }

  const undo = () => {
    setPending(true)
    studyStage(lessonId, stage.id, false).catch(setError).finally(() => setPending(false))
  }

  let body = null
  if (stage.id === 'listen') body = h(ListenDrill, { lessonId, items, draftKey: `listen:${lessonId}` })
  else if (stage.id === 'dictation') {
    body = h(SentenceDrill, {
      lessonId, mode: 'dictation', items, draftKey: `dictation:${lessonId}`,
      finishLabel: done ? '更新成绩' : '记录成绩并进入下一步',
      onFinish: (score) => complete(score),
    })
  } else if (stage.id === 'intensive') body = h(IntensiveStage, { lesson })
  else if (stage.id === 'shadow') body = h(ShadowDrill, { lessonId, items, draftKey: `shadow:${lessonId}` })
  else if (stage.id === 'backtrans') {
    body = h(SentenceDrill, {
      lessonId, mode: 'backtrans', items: items.filter((item) => item.zh !== ''), draftKey: `backtrans:${lessonId}`,
      finishLabel: done ? '更新成绩' : '记录成绩并进入下一步',
      onFinish: (score) => complete(score),
    })
  } else if (stage.id === 'exercise') body = h(ExerciseStage, { lesson })

  const score = info.scores?.[stage.id]
  const nextLabel = nextId !== '' ? STUDY_STAGE_META[nextId].label : ''
  const scored = stage.id === 'dictation' || (stage.id === 'backtrans' && items.some((item) => item.zh !== ''))

  return h('div', { className: 'nce-flow', ref: topRef },
    h('div', { className: 'nce-flow-head' },
      h(StudyStepper, { info, active: stage.id, onPick: goTo }),
      h('div', { className: 'nce-flow-progress' }, `${info.doneCount} / ${info.plan.length}`)),
    (justMastered || (info.mastered && info.doneCount === info.plan.length && position === info.plan.length - 1))
      ? h(StudyMastered, { info, lessonId })
      : null,
    h('section', { className: 'nce-flow-stage' },
      h('header', { className: 'nce-flow-stage-head' },
        h('div', { className: 'nce-flow-stage-icon' }, Icon(stage.icon, 18)),
        h('div', { className: 'nce-flow-stage-titles' },
          h('div', { className: 'nce-flow-stage-eyebrow' }, `第 ${position + 1} 步 · 约 ${stage.minutes} 分钟${Number.isFinite(score) ? ` · 上次 ${score}%` : ''}`),
          h('h2', { className: 'nce-flow-stage-title' }, `${stage.label}：${stage.goal}`),
          h('p', { className: 'nce-flow-stage-why' }, Icon('info', 12), h('span', null, stage.why))),
        done ? h(Badge, { tone: 'success' }, '已完成') : null),
      error !== null ? h(ErrorBox, { error, title: '没有保存成功' }) : null,
      h('div', { className: 'nce-flow-stage-body' }, body),
      h('footer', { className: 'nce-flow-stage-foot' },
        done
          ? h(Fragment, null,
            h('span', { className: 'nce-flow-stage-done' }, Icon('check', 13), `「${stage.label}」已完成`),
            h(Btn, { kind: 'quiet', size: 'sm', disabled: pending, onClick: undo }, '撤销'),
            nextId !== '' ? h(Btn, { kind: 'primary', icon: 'arrowRight', onClick: () => goTo(nextId) }, `下一步：${nextLabel}`) : null)
          : h(Fragment, null,
            scored ? h('span', { className: 'nce-flow-stage-tip' }, '全部核对完后，在上方「记录成绩」；也可以先跳过。') : null,
            h(Btn, {
              kind: scored ? 'ghost' : 'primary', icon: 'check', disabled: pending,
              onClick: () => complete(),
            }, nextId !== '' ? `完成「${stage.label}」→ ${nextLabel}` : `完成「${stage.label}」，本课过关`)))))
}

addCss(`
  .nce-flow { display: flex; flex-direction: column; gap: 14px; margin-top: 14px; scroll-margin-top: 12px; }
  .nce-flow-head {
    position: sticky; top: 0; z-index: 7;
    display: flex; align-items: center; gap: 10px; padding: 6px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); border-radius: 14px;
    background: color-mix(in srgb, var(--dsw-alias-bg-base, #fff) 94%, transparent);
    backdrop-filter: blur(8px);
  }
  .nce-flow-steps { list-style: none; margin: 0; padding: 0; flex: 1; min-width: 0; display: flex; gap: 4px; overflow-x: auto; }
  .nce-flow-steps > li { flex: 1 1 0; min-width: 92px; }
  .nce-flow-step {
    width: 100%; display: flex; align-items: center; gap: 8px; padding: 7px 10px;
    border: 1px solid transparent; border-radius: 10px; background: transparent;
    color: var(--dsw-alias-label-secondary, #8a8f98); font: inherit; text-align: left; cursor: pointer;
    transition: background .14s ease, color .14s ease, border-color .14s ease;
  }
  .nce-flow-step:hover { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08)); }
  .nce-flow-step.is-current {
    color: var(--dsw-alias-label-primary, #1f2328);
    background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 10%, transparent);
    border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 35%, transparent);
  }
  .nce-flow-step-mark {
    flex: none; width: 22px; height: 22px; border-radius: 50%;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums;
    border: 1.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.4));
  }
  .nce-flow-step.is-next .nce-flow-step-mark { border-color: var(--dsw-alias-brand-primary, #4c8dff); color: var(--dsw-alias-brand-primary, #4c8dff); }
  .nce-flow-step.is-done .nce-flow-step-mark {
    border-color: transparent; color: var(--dsw-alias-bg-base, #fff);
    background: var(--dsw-alias-state-success-primary, #2e9e5b);
  }
  .nce-flow-step-text { min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
  .nce-flow-step-label { font-size: 12.5px; font-weight: 650; white-space: nowrap; }
  .nce-flow-step-min { font-size: 10px; opacity: .8; white-space: nowrap; }
  .nce-flow-progress { flex: none; padding: 0 8px; font-size: 11.5px; font-weight: 650; color: var(--dsw-alias-label-secondary, #8a8f98); font-variant-numeric: tabular-nums; }

  .nce-flow-stage {
    display: flex; flex-direction: column; gap: 14px; padding: 18px 20px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.18)); border-radius: 16px;
    background: var(--dsw-alias-bg-base, #fff);
  }
  .nce-flow-stage-head { display: flex; align-items: flex-start; gap: 12px; }
  .nce-flow-stage-icon {
    flex: none; width: 38px; height: 38px; border-radius: 11px;
    display: inline-flex; align-items: center; justify-content: center;
    color: var(--dsw-alias-brand-primary, #4c8dff);
    background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 11%, transparent);
  }
  .nce-flow-stage-titles { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .nce-flow-stage-eyebrow { font-size: 10.5px; font-weight: 650; letter-spacing: .06em; color: var(--dsw-alias-brand-primary, #4c8dff); }
  .nce-flow-stage-title { margin: 0; font-size: 17px; font-weight: 680; line-height: 1.35; }
  .nce-flow-stage-why {
    margin: 0; display: flex; align-items: flex-start; gap: 6px;
    font-size: 12px; line-height: 1.65; color: var(--dsw-alias-label-secondary, #8a8f98);
  }
  .nce-flow-stage-why .nce-icon { flex: none; margin-top: 3px; }
  .nce-flow-stage-foot {
    display: flex; align-items: center; justify-content: flex-end; gap: 10px; flex-wrap: wrap;
    padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.14));
  }
  .nce-flow-stage-tip { margin-right: auto; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-flow-stage-done {
    margin-right: auto; display: inline-flex; align-items: center; gap: 5px;
    font-size: 12px; font-weight: 600; color: var(--dsw-alias-state-success-primary, #2e9e5b);
  }

  .nce-flow-intensive { display: flex; flex-direction: column; gap: 6px; }
  .nce-flow-video { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; }
  .nce-flow-video > :not(button) { align-self: stretch; }
  .nce-flow-checks { display: flex; flex-direction: column; gap: 8px; padding: 14px 16px; margin-top: 8px; }
  .nce-flow-checks-title { font-size: 12.5px; font-weight: 680; }
  .nce-flow-check { display: flex; align-items: flex-start; gap: 9px; font-size: 12.5px; line-height: 1.6; cursor: pointer; }
  .nce-flow-check input { margin-top: 3px; accent-color: var(--dsw-alias-state-success-primary, #2e9e5b); }
  .nce-flow-check.is-done span { color: var(--dsw-alias-label-secondary, #8a8f98); }

  .nce-flow-mastered {
    display: flex; align-items: flex-start; gap: 14px; padding: 16px 18px; border-radius: 16px;
    background:
      radial-gradient(120% 160% at 0% 0%, color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 14%, transparent) 0%, transparent 62%),
      var(--dsw-alias-bg-layer-1, rgba(127,127,127,.04));
    border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 30%, transparent);
  }
  .nce-flow-mastered-icon {
    flex: none; width: 40px; height: 40px; border-radius: 50%;
    display: inline-flex; align-items: center; justify-content: center;
    color: var(--dsw-alias-bg-base, #fff); background: var(--dsw-alias-state-success-primary, #2e9e5b);
  }
  .nce-flow-mastered-body { flex: 1; min-width: 0; }
  .nce-flow-mastered-title { font-size: 16px; font-weight: 700; }
  .nce-flow-mastered-body p { margin: 4px 0 0; font-size: 12.5px; line-height: 1.7; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-flow-mastered-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }

  @container (max-width: 640px) {
    .nce-flow-step-min { display: none; }
    .nce-flow-steps > li { min-width: 70px; }
    .nce-flow-stage { padding: 14px; }
  }
`)
