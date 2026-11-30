// Layer: 45 today — depends on: 00–07 foundation, 12-study-domain (plan/chain/forecast), 15-mistakes (`useMistakeCount`),
// 40-home (`ContinueTarget`).
// 今日: the panel's front door. It answers one question — "what do I do now?" —
// as an ordered list (review before new material), then keeps the habit visible:
// a when-then anchor, the week against the goal, the chain, and the book forecast.

const TODAY_WEEKS = 16

/** The research behind the loop, one line each, shown on demand. */
const STUDY_PRINCIPLES = [
  { title: '间隔重复', text: '课文过关后按 1 → 3 → 7 → 14 → 30 天回顾，单词卡同理。分散复习远胜集中突击。', source: 'Ebbinghaus；Cepeda et al. 2006' },
  { title: '提取练习', text: '听写、回译、做题都是「先自己想、再对答案」。主动回忆比反复看书记得牢。', source: 'Roediger & Karpicke 2006；Dunlosky et al. 2013' },
  { title: '先听后说、先读后写', text: '新概念作者亚历山大在前言里定下的顺序：听到的再说，说过的再读，读过的再写。', source: 'L. G. Alexander, NCE 前言' },
  { title: '注意到差距', text: '盲听 + 听写把「没听出 / 拼错」的地方逼出来，这些就是本课真正的重点。', source: 'Schmidt 1990 注意假说' },
  { title: '一课吃透再走', text: '每一步有过关线（听写 / 回译 ≥80%），没过就再练，不追进度。', source: 'Bloom 掌握学习' },
  { title: '执行意图', text: '把「什么时候学」绑在一个固定场景上：「当 ___ 时，我就 ___」，坚持率显著更高。', source: 'Gollwitzer 1999' },
  { title: '最小行动 & 不连断两天', text: '状态差的日子只做 2 分钟也算数；断一天没关系，别断第二天。习惯平均要 ~66 天成形。', source: 'Fogg Tiny Habits；Lally et al. 2010' },
]

function TodayTask(props) {
  const clear = props.count === 0
  return h('li', { className: cx('nce-today-task', clear && 'is-clear', props.primary && 'is-primary') },
    h('span', { className: 'nce-today-task-icon' }, clear ? Icon('check', 16) : Icon(props.icon, 16)),
    h('span', { className: 'nce-today-task-body' },
      h('span', { className: 'nce-today-task-title' }, props.title),
      h('span', { className: 'nce-today-task-hint' }, clear ? props.clearText : props.hint)),
    clear ? null : h('span', { className: 'nce-today-task-min' }, `≈${Math.max(1, Math.round(props.minutes))} 分钟`),
    clear ? null : h(Btn, { kind: props.primary ? 'primary' : 'ghost', size: 'sm', icon: 'arrowRight', onClick: props.onGo }, props.action))
}

function TodayAnchor(props) {
  const { saveGoal } = useNce()
  const goal = props.goal
  const [editing, setEditing] = useState(false)
  const [cue, setCue] = useState(goal.cue)
  const [action, setAction] = useState(goal.action)
  const [weekly, setWeekly] = useState(goal.weeklyDays)
  const empty = goal.cue === '' || goal.action === ''

  if (!editing && !empty) {
    return h('div', { className: 'nce-today-anchor' },
      h('div', { className: 'nce-today-anchor-text' },
        h('span', null, '当'), h('b', null, goal.cue), h('span', null, '，我就'), h('b', null, goal.action), h('span', null, '。')),
      h(Btn, { kind: 'quiet', size: 'sm', icon: 'pen', title: '修改习惯锚点', onClick: () => setEditing(true) }))
  }
  return h('div', { className: 'nce-today-anchor is-editing' },
    h('p', { className: 'nce-today-anchor-lead' }, '给学习找一个固定的「触发场景」，比「有空就学」可靠得多：'),
    h('div', { className: 'nce-today-anchor-form' },
      h('span', null, '当'),
      h('input', { value: cue, placeholder: '坐上下班地铁', maxLength: 60, onChange: (event) => setCue(event.target.value) }),
      h('span', null, '，我就'),
      h('input', { value: action, placeholder: '盲听一课 10 分钟', maxLength: 60, onChange: (event) => setAction(event.target.value) })),
    h('div', { className: 'nce-today-anchor-form' },
      h('span', null, '每周目标'),
      h('select', { value: weekly, onChange: (event) => setWeekly(Number(event.target.value)) },
        [3, 4, 5, 6, 7].map((value) => h('option', { key: value, value }, `${value} 天`))),
      h('span', { className: 'nce-today-anchor-note' }, '在职学习者的经验值：每周 ≥5 次、每次 30–60 分钟')),
    h('div', { className: 'nce-today-anchor-actions' },
      h(Btn, {
        kind: 'primary', size: 'sm', icon: 'check',
        disabled: cue.trim() === '' || action.trim() === '',
        onClick: () => saveGoal({ cue, action, weeklyDays: weekly }).then(() => setEditing(false)).catch(() => {}),
      }, '保存'),
      editing ? h(Btn, { kind: 'quiet', size: 'sm', onClick: () => setEditing(false) }, '取消') : null))
}

function TodayChain(props) {
  const columns = props.columns
  return h('div', { className: 'nce-today-chain', role: 'img', 'aria-label': `最近 ${columns.length} 周的学习日` },
    columns.map((days, index) => h('div', { key: index, className: 'nce-today-chain-col' },
      days.map((day) => h('i', {
        key: day.key,
        title: day.future ? '' : `${day.key}${day.active ? ' · 学了' : ''}`,
        className: cx('nce-today-chain-cell', day.active && 'is-active', day.future && 'is-future', day.today && 'is-today'),
      })))))
}

function TodayPage() {
  const { progress, go, openLesson, enrollLessons } = useNce()
  const indexState = useIndex()
  const wordbankState = useWordbank()
  const mistakeCount = useMistakeCount()
  const [showWhy, setShowWhy] = useState(() => readUiFlag('today-why'))
  const [enrolling, setEnrolling] = useState(false)
  const index = indexState.data?.index ?? null
  const now = Date.now()

  if (progress === null && indexState.loading) return h('div', { className: 'nce-wrap' }, h(Loading, { text: '正在准备今天的计划…' }))
  if (indexState.error !== null && index === null) {
    return h('div', { className: 'nce-wrap' }, h(DatasetErrorBox, { error: indexState.error, onRetry: indexState.reload }))
  }

  const total = Number(index?.book?.lessonCount) || 144
  const reviews = lessonReviewQueue(progress, now)
  const unscheduled = unscheduledDoneLessons(progress)
  const cardsDue = dueWordCount(progress, wordbankState.data?.wordbank ?? null)
  const target = index !== null ? ContinueTarget(progress, index) : null
  const loop = target !== null ? lessonStudyOf(progress, target.id) : null
  const nextStage = loop !== null && loop.next !== '' ? STUDY_STAGE_META[loop.next] : null
  const remainingMinutes = loop === null ? 0 : loop.plan.filter((id) => !loop.stages[id]).reduce((sum, id) => sum + STUDY_STAGE_META[id].minutes, 0)
  const goal = progress?.study?.goal ?? { weeklyDays: 5, cue: '', action: '' }
  const active = activeDaySet(progress)
  const week = weekStrip(active, now)
  const weekDone = week.filter((day) => day.active).length
  const chain = currentChain(active, now)
  const studiedToday = active.has(dayKey(new Date(now)))
  const forecast = bookForecast(progress, total, now)
  const phase = studyPhaseOf(target?.id ?? 1)
  const totalMinutes = reviews.length * 4 + cardsDue * 0.15 + Math.min(mistakeCount, 5) + remainingMinutes
  const hour = new Date(now).getHours()
  const greeting = hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好'
  const minimal = target !== null ? (Number(target.id) % 2 === 1 ? 'listen' : 'dictation') : 'listen'

  return h('div', { className: 'nce-wrap nce-today' },
    h('header', { className: 'nce-today-hero' },
      h('div', { className: 'nce-today-hero-main' },
        h('div', { className: 'nce-today-eyebrow' }, `${dayKey(new Date(now))} · 阶段 ${phase.index}「${phase.label}」`),
        h('h1', { className: 'nce-today-title' }, studiedToday ? `${greeting}，今天已经在路上了` : `${greeting}，今天学一点就好`),
        h('p', { className: 'nce-today-sub' }, totalMinutes > 0
          ? `今天的计划大约 ${Math.round(totalMinutes)} 分钟：先复习，再学新内容。`
          : '今天的任务都清空了，可以提前学下一课，或者去音标页练练耳朵。')),
      h('div', { className: 'nce-today-hero-stats' },
        h(Stat, { value: chain, unit: '天', label: '连续学习', hint: chain === 0 ? '今天开个头' : '别断第二天' }),
        h(Stat, { value: `${weekDone}/${goal.weeklyDays}`, label: '本周目标', hint: weekDone >= goal.weeklyDays ? '已达成' : `还差 ${goal.weeklyDays - weekDone} 天` }),
        h(Stat, { value: forecast.done, unit: `/${total}`, label: '已学完', hint: forecast.finish !== '' ? `按近两周节奏 ${forecast.finish} 学完` : '近两周还没有完成新课' }))),

    missedOnce(active, now)
      ? h('div', { className: 'nce-today-banner' }, Icon('flame', 16),
        h('span', null, '昨天断了一天，没关系——关键是别断第二天。今天哪怕只做下面的「2 分钟版本」也算数。'))
      : null,

    h('div', { className: 'nce-today-grid' },
      h('div', { className: 'nce-today-col' },
        h(Section, { title: '今日任务', hint: '按顺序做：先清到期复习，再学新课' },
          h('ol', { className: 'nce-today-tasks' },
            h(TodayTask, {
              icon: 'refresh', count: reviews.length,
              title: reviews.length > 0 ? `课文回顾 ${reviews.length} 课` : '课文回顾',
              hint: `第 ${reviews.slice(0, 4).map((item) => item.id).join('、')}${reviews.length > 4 ? ' 等' : ''} 课到期：盲听一遍 + 回译 3 句 + 自评`,
              clearText: '没有到期的课文回顾',
              minutes: reviews.length * 4, action: '开始回顾', primary: reviews.length > 0,
              onGo: () => go('recap'),
            }),
            h(TodayTask, {
              icon: 'cards', count: cardsDue,
              title: cardsDue > 0 ? `单词卡 ${cardsDue} 张到期` : '单词卡',
              hint: '空格翻面，1–4 评分；到期卡清完再学新卡',
              clearText: '到期单词卡已清空',
              minutes: cardsDue * 0.15, action: '去复习',
              onGo: () => go('review'),
            }),
            h(TodayTask, {
              icon: 'notebook', count: mistakeCount,
              title: mistakeCount > 0 ? `错题回炉 ${Math.min(mistakeCount, 5)} 道` : '错题回炉',
              hint: `错题本里还有 ${mistakeCount} 道；每天重做几道，弄懂错因再「已掌握」`,
              clearText: '错题本是空的',
              minutes: Math.min(mistakeCount, 5), action: '去重做',
              onGo: () => go('mistakes'),
            }),
            target !== null
              ? h(TodayTask, {
                icon: 'book', count: nextStage === null ? 0 : 1,
                title: `新课：第 ${target.id} 课 ${String(target.titleEn ?? '').trim()}`,
                hint: nextStage !== null
                  ? `闭环 ${loop.doneCount}/${loop.plan.length} · 下一步「${nextStage.label}」：${nextStage.goal}`
                  : '',
                clearText: `第 ${target.id} 课已走完闭环`,
                minutes: remainingMinutes, action: loop.doneCount > 0 ? '继续' : '开始', primary: reviews.length === 0,
                onGo: () => openLesson(target.id, `loop:${loop.next}`),
              })
              : null),
          target !== null
            ? h('div', { className: 'nce-today-minimal' },
              h('span', null, h('b', null, '今天状态不好？'), ` 只做 2 分钟版本：${minimal === 'listen' ? '盲听' : '听写'}第 ${target.id} 课一遍。做了就算今天没断。`),
              h(Btn, { kind: 'ghost', size: 'sm', icon: 'headphones', onClick: () => openLesson(target.id, `loop:${minimal}`) }, '2 分钟版本'))
            : null,
          unscheduled.length > 0
            ? h('div', { className: 'nce-today-enroll' },
              h('span', null, `你之前学完的 ${unscheduled.length} 课还没有进入「课文回顾」。加入后每天最多排 2 课，避免一次堆太多。`),
              h(Btn, {
                kind: 'soft', size: 'sm', icon: 'plus', disabled: enrolling,
                onClick: () => {
                  setEnrolling(true)
                  enrollLessons(unscheduled).catch(() => {}).finally(() => setEnrolling(false))
                },
              }, '加入回顾'))
            : null)),

      h('div', { className: 'nce-today-col' },
        h(Section, { title: '习惯锚点', hint: '执行意图：把学习绑在固定场景上' }, h(TodayAnchor, { goal, key: `${goal.cue}|${goal.action}|${goal.weeklyDays}` })),
        h(Section, { title: '本周', hint: `目标每周 ${goal.weeklyDays} 天` },
          h('div', { className: 'nce-today-week' }, week.map((day) => h('div', {
            key: day.key,
            className: cx('nce-today-day', day.active && 'is-active', day.today && 'is-today', day.future && 'is-future'),
          },
          h('span', { className: 'nce-today-day-mark' }, day.active ? Icon('check', 12) : null),
          h('span', { className: 'nce-today-day-label' }, day.label)))),
          h(TodayChain, { columns: chainCalendar(active, now, TODAY_WEEKS) })),
        h(Section, { title: '全书进度', hint: `阶段 ${phase.index}「${phase.label}」重点：${phase.focus}` },
          h('div', { className: 'nce-today-book' },
            h(Bar, { value: forecast.done, total }),
            h('div', { className: 'nce-today-book-line' },
              h('span', null, `已学完 ${forecast.done} 课，剩 ${forecast.remaining} 课`),
              h('span', null, forecast.perWeek > 0 ? `近两周 ${forecast.perWeek} 课/周` : '新 1 正常节奏：每周 5 次、2–4 个月学完')))))),

    h('section', { className: 'nce-today-why' },
      h('button', {
        type: 'button',
        className: 'nce-today-why-toggle',
        'aria-expanded': showWhy,
        onClick: () => {
          writeUiFlag('today-why', !showWhy)
          setShowWhy(!showWhy)
        },
      }, Icon('info', 14), h('span', null, '为什么这样安排？这套流程背后的学习方法'), Icon('chevronDown', 14)),
      showWhy
        ? h('ul', { className: 'nce-today-why-list' }, STUDY_PRINCIPLES.map((item) => h('li', { key: item.title },
          h('b', null, item.title),
          h('span', null, item.text),
          h('em', null, item.source))))
        : null))
}

addCss(`
  .nce-today { display: flex; flex-direction: column; gap: 16px; }
  .nce-today-hero {
    display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; flex-wrap: wrap;
    padding: 22px 24px; border-radius: 18px;
    background:
      radial-gradient(110% 150% at 100% 0%, color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 12%, transparent) 0%, transparent 58%),
      var(--dsw-alias-bg-layer-1, rgba(127,127,127,.04));
  }
  .nce-today-hero-main { flex: 1 1 320px; min-width: 0; }
  .nce-today-eyebrow { font-size: 10.5px; font-weight: 650; letter-spacing: .12em; color: var(--dsw-alias-brand-primary, #4c8dff); }
  .nce-today-title { margin: 6px 0 0; font-size: 24px; font-weight: 700; letter-spacing: -.01em; }
  .nce-today-sub { margin: 6px 0 0; font-size: 13px; line-height: 1.7; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-today-hero-stats { display: flex; gap: 22px; flex-wrap: wrap; }
  .nce-today-banner {
    display: flex; align-items: center; gap: 10px; padding: 11px 14px; border-radius: 12px;
    font-size: 12.5px; line-height: 1.6; color: #9a5b00; background: rgba(214, 158, 46, .13);
  }
  .nce-today-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); gap: 18px; align-items: start; }
  .nce-today-col { display: flex; flex-direction: column; gap: 4px; min-width: 0; }

  .nce-today-tasks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .nce-today-task {
    display: flex; align-items: center; gap: 12px; padding: 13px 14px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); border-radius: 13px;
    background: var(--dsw-alias-bg-base, #fff);
  }
  .nce-today-task.is-primary {
    border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 40%, transparent);
    box-shadow: 0 6px 18px color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 10%, transparent);
  }
  .nce-today-task.is-clear { background: transparent; border-style: dashed; }
  .nce-today-task-icon {
    flex: none; width: 32px; height: 32px; border-radius: 10px;
    display: inline-flex; align-items: center; justify-content: center;
    color: var(--dsw-alias-brand-primary, #4c8dff);
    background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 10%, transparent);
  }
  .nce-today-task.is-clear .nce-today-task-icon {
    color: var(--dsw-alias-state-success-primary, #2e9e5b);
    background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 10%, transparent);
  }
  .nce-today-task-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .nce-today-task-title { font-size: 13.5px; font-weight: 650; }
  .nce-today-task.is-clear .nce-today-task-title { color: var(--dsw-alias-label-secondary, #8a8f98); font-weight: 550; }
  .nce-today-task-hint { font-size: 11.5px; line-height: 1.55; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-today-task-min { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary, #8a8f98); font-variant-numeric: tabular-nums; }
  .nce-today-minimal, .nce-today-enroll {
    display: flex; align-items: center; gap: 10px; margin-top: 10px; padding: 11px 14px; border-radius: 12px;
    font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary, #8a8f98);
    background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.05));
  }
  .nce-today-minimal > span, .nce-today-enroll > span { flex: 1; min-width: 0; }
  .nce-today-minimal b { color: var(--dsw-alias-label-primary, #1f2328); }

  .nce-today-anchor {
    display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border-radius: 13px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2));
  }
  .nce-today-anchor:not(.is-editing) { flex-direction: row; align-items: center; }
  .nce-today-anchor-text { flex: 1; font-size: 14px; line-height: 1.7; }
  .nce-today-anchor-text b { margin: 0 4px; padding: 1px 7px; border-radius: 6px; background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 10%, transparent); }
  .nce-today-anchor-lead { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-today-anchor-form { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; }
  .nce-today-anchor-form input, .nce-today-anchor-form select {
    flex: 1 1 120px; min-width: 0; height: 30px; padding: 0 9px; border-radius: 8px; font: inherit; font-size: 13px;
    border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3));
    background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328);
  }
  .nce-today-anchor-form select { flex: none; }
  .nce-today-anchor-note { font-size: 11px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-today-anchor-actions { display: flex; gap: 6px; }

  .nce-today-week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; }
  .nce-today-day { display: flex; flex-direction: column; align-items: center; gap: 4px; }
  .nce-today-day-mark {
    width: 28px; height: 28px; border-radius: 50%;
    display: inline-flex; align-items: center; justify-content: center;
    border: 1.5px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.4));
  }
  .nce-today-day.is-active .nce-today-day-mark {
    border: 0; color: var(--dsw-alias-bg-base, #fff); background: var(--dsw-alias-state-success-primary, #2e9e5b);
  }
  .nce-today-day.is-today .nce-today-day-mark { border-color: var(--dsw-alias-brand-primary, #4c8dff); border-style: solid; }
  .nce-today-day.is-future { opacity: .45; }
  .nce-today-day-label { font-size: 11px; color: var(--dsw-alias-label-secondary, #8a8f98); }
  .nce-today-chain { display: flex; gap: 3px; margin-top: 14px; overflow: hidden; }
  .nce-today-chain-col { display: flex; flex-direction: column; gap: 3px; }
  .nce-today-chain-cell { width: 11px; height: 11px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.13)); }
  .nce-today-chain-cell.is-active { background: var(--dsw-alias-state-success-primary, #2e9e5b); }
  .nce-today-chain-cell.is-future { background: transparent; }
  .nce-today-chain-cell.is-today { outline: 1.5px solid var(--dsw-alias-brand-primary, #4c8dff); outline-offset: 1px; }

  .nce-today-book { display: flex; flex-direction: column; gap: 8px; }
  .nce-today-book-line { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--dsw-alias-label-secondary, #8a8f98); }

  .nce-today-why { border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.16)); padding-top: 10px; }
  .nce-today-why-toggle {
    display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 2px;
    border: 0; background: transparent; cursor: pointer; font: inherit; font-size: 12.5px; font-weight: 600;
    color: var(--dsw-alias-label-secondary, #8a8f98); text-align: left;
  }
  .nce-today-why-toggle .nce-icon:last-child { margin-left: auto; transition: transform .15s ease; }
  .nce-today-why-toggle[aria-expanded="true"] .nce-icon:last-child { transform: rotate(180deg); }
  .nce-today-why-list { list-style: none; margin: 6px 0 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
  .nce-today-why-list li {
    display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; border-radius: 12px;
    background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.045)); font-size: 12px; line-height: 1.65;
  }
  .nce-today-why-list b { font-size: 13px; }
  .nce-today-why-list em { font-style: normal; font-size: 10.5px; color: var(--dsw-alias-label-secondary, #8a8f98); }

  @container (max-width: 820px) {
    .nce-today-grid { grid-template-columns: minmax(0, 1fr); }
    .nce-today-task { flex-wrap: wrap; }
    .nce-today-task-min { margin-left: 44px; }
  }
`)
