/**
 * Study-loop use cases: finishing a loop stage, rating a lesson review, bulk
 * enrolling already-finished lessons into the review ladder, and the learner's
 * habit goal.
 *
 * Stages are bridged onto the older 3-step lesson model so the course list,
 * word unlocking and every existing view keep working:
 *   - any stage            → the lesson counts as started (unlocks its words)
 *   - 精读 done            → steps.words + steps.grammar
 *   - 练习 done            → steps.exercise
 *   - the whole loop done  → status `done`, mastered, first review tomorrow
 *
 * @module host/application/study
 */

import { LESSON_STEPS } from '../domain/constants.js'
import {
  LESSON_REVIEW_RATINGS,
  STUDY_STAGES,
  firstLessonReview,
  isLoopComplete,
  markActivity,
  rateLessonReview,
  stagesForLesson,
  touchStreak,
} from '../domain/study.js'
import { lessonProgressOr } from '../domain/views.js'
import { readString } from './payload.js'

/**
 * @param {{
 *   progressService: ReturnType<typeof import('./progress.js').createProgressService>,
 *   RouteError: new (status: number, message: string) => Error,
 *   now?: () => number,
 * }} deps
 */
export function createStudyOperations({ progressService, RouteError, now }) {
  const clock = typeof now === 'function' ? now : () => Date.now()

  function lessonIdOf(payload) {
    const id = Number(payload.id)
    if (!Number.isInteger(id) || id < 1 || id > 144) throw new RouteError(400, '课程 id 不合法')
    return id
  }

  function studyEntry(progress, id) {
    const key = String(id)
    const entry = progress.study.lessons[key] ?? { stages: {}, scores: {}, masteredAt: 0, review: null }
    progress.study.lessons[key] = entry
    return entry
  }

  function recordActivity(progress, at) {
    markActivity(progress.study, at)
    touchStreak(progress.streak, at)
  }

  return {
    async 'study/stage'(payload) {
      const id = lessonIdOf(payload)
      const stage = readString(payload, 'stage')
      if (!STUDY_STAGES.includes(stage) || !stagesForLesson(id).includes(stage)) throw new RouteError(400, '学习阶段不合法')
      const done = payload.done !== false
      const scoreRaw = Number(payload.score)
      const result = await progressService.withProgress((progress) => {
        const at = clock()
        const entry = studyEntry(progress, id)
        if (done) entry.stages[stage] = at
        else delete entry.stages[stage]
        if ((stage === 'dictation' || stage === 'backtrans') && Number.isFinite(scoreRaw)) {
          entry.scores[stage] = Math.min(100, Math.max(0, Math.round(scoreRaw)))
        }

        const lesson = progress.lessons[id] ?? lessonProgressOr(progress, id)
        if (stage === 'intensive') {
          lesson.steps.words = done
          lesson.steps.grammar = done
        }
        if (stage === 'exercise') lesson.steps.exercise = done
        let mastered = false
        if (done && isLoopComplete(id, entry)) {
          for (const name of LESSON_STEPS) lesson.steps[name] = true
          lesson.status = 'done'
          if (entry.masteredAt === 0) {
            entry.masteredAt = at
            entry.review = firstLessonReview(at)
            mastered = true
          }
        }
        lesson.updatedAt = at
        lesson.lastVisit = at
        progress.lessons[id] = lesson
        if (done) recordActivity(progress, at)
        return { study: entry, lesson, mastered }
      })
      return { ok: true, ...result, progress: progressService.state }
    },

    async 'study/review'(payload) {
      const id = lessonIdOf(payload)
      const rating = readString(payload, 'rating')
      if (!LESSON_REVIEW_RATINGS.has(rating)) throw new RouteError(400, '复习评分不合法')
      const result = await progressService.withProgress((progress) => {
        const at = clock()
        const entry = studyEntry(progress, id)
        entry.review = rateLessonReview(entry.review, rating, at)
        if (entry.masteredAt === 0) entry.masteredAt = at
        recordActivity(progress, at)
        return entry
      })
      return { ok: true, study: result, progress: progressService.state }
    },

    /**
     * Put lessons that were finished before the loop existed onto the review
     * ladder. Due dates are staggered (`perDay` lessons a day) so a backlog never
     * lands as one avalanche.
     */
    async 'study/enroll'(payload) {
      const ids = Array.isArray(payload.ids) ? payload.ids.map(Number).filter((id) => Number.isInteger(id) && id >= 1 && id <= 144) : []
      if (ids.length === 0) throw new RouteError(400, '没有要加入复习的课程')
      const perDay = Math.min(10, Math.max(1, Math.round(Number(payload.perDay) || 2)))
      const enrolled = await progressService.withProgress((progress) => {
        const at = clock()
        const added = []
        for (const id of [...new Set(ids)].sort((left, right) => left - right)) {
          const entry = studyEntry(progress, id)
          if (entry.review !== null) continue
          entry.review = firstLessonReview(at, 1 + Math.floor(added.length / perDay))
          if (entry.masteredAt === 0) entry.masteredAt = Number(progress.lessons[id]?.updatedAt) || at
          added.push(id)
        }
        return added
      })
      return { ok: true, enrolled, progress: progressService.state }
    },

    async 'study/goal'(payload) {
      const goal = await progressService.withProgress((progress) => {
        const next = { ...progress.study.goal }
        if (payload.weeklyDays !== undefined) next.weeklyDays = Math.min(7, Math.max(1, Math.round(Number(payload.weeklyDays) || 5)))
        if (typeof payload.cue === 'string') next.cue = payload.cue.trim().slice(0, 60)
        if (typeof payload.action === 'string') next.action = payload.action.trim().slice(0, 60)
        progress.study.goal = next
        return next
      })
      return { ok: true, goal, progress: progressService.state }
    },
  }
}
