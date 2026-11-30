/**
 * Study-loop model: the per-lesson learning loop (盲听 → 听写 → 精读 → 跟读 →
 * 回译 → 练习), lesson-level spaced review, daily activity and the learner's
 * habit goal.
 *
 * Why a second schedule next to word SRS: word cards train vocabulary, but the
 * research the panel follows (次日回顾 → 周末串讲 → 每月大复习; distributed
 * practice, Cepeda et al. 2006) is about re-retrieving the *whole lesson*. A
 * mastered lesson therefore gets its own expanding review ladder.
 *
 * Pure: no IO. Times are passed in so tests are deterministic.
 *
 * @module host/domain/study
 */

import { DAY_MS, localDayKey } from './srs.js'

/** Every stage a lesson loop can have, in study order. */
export const STUDY_STAGES = ['listen', 'dictation', 'intensive', 'shadow', 'backtrans', 'exercise']

/**
 * NCE1 odd lessons carry the text; even lessons are drill lessons that most
 * learners do not recite, so they skip blind listening, shadowing and
 * back-translation.
 */
export function stagesForLesson(id) {
  return Number(id) % 2 === 1 ? STUDY_STAGES.slice() : ['dictation', 'intensive', 'exercise']
}

/** Expanding review ladder for a mastered lesson, in days. */
export const LESSON_REVIEW_DAYS = [1, 3, 7, 14, 30, 60]
export const LESSON_REVIEW_RATINGS = new Set(['again', 'hard', 'good', 'easy'])

const MAX_GOAL_TEXT = 60

export function emptyStudy() {
  return {
    lessons: {},
    days: {},
    goal: { weeklyDays: 5, cue: '', action: '' },
  }
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_GOAL_TEXT) : ''
}

function normalizeReview(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const due = Number(raw.due)
  if (!Number.isFinite(due) || due <= 0) return null
  return {
    step: clampInt(raw.step, 0, LESSON_REVIEW_DAYS.length, 0),
    due,
    last: Number(raw.last) > 0 ? Number(raw.last) : 0,
    count: clampInt(raw.count, 0, 10_000, 0),
    lapses: clampInt(raw.lapses, 0, 10_000, 0),
  }
}

function normalizeLessonStudy(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const stages = {}
  const source = raw.stages !== null && typeof raw.stages === 'object' ? raw.stages : {}
  for (const name of STUDY_STAGES) {
    const at = Number(source[name])
    if (Number.isFinite(at) && at > 0) stages[name] = at
  }
  const scores = {}
  const rawScores = raw.scores !== null && typeof raw.scores === 'object' ? raw.scores : {}
  for (const name of ['dictation', 'backtrans']) {
    if (Number.isFinite(Number(rawScores[name]))) scores[name] = clampInt(rawScores[name], 0, 100, 0)
  }
  const entry = { stages, scores, masteredAt: Number(raw.masteredAt) > 0 ? Number(raw.masteredAt) : 0, review: normalizeReview(raw.review) }
  if (Object.keys(stages).length === 0 && Object.keys(scores).length === 0 && entry.masteredAt === 0 && entry.review === null) return null
  return entry
}

/** Turn untrusted JSON (SQLite meta row or legacy file) into the study model. */
export function normalizeStudy(raw) {
  const study = emptyStudy()
  if (raw === null || typeof raw !== 'object') return study
  if (raw.lessons !== null && typeof raw.lessons === 'object' && !Array.isArray(raw.lessons)) {
    for (const [id, value] of Object.entries(raw.lessons)) {
      if (!/^\d+$/.test(id) || Number(id) < 1 || Number(id) > 144) continue
      const entry = normalizeLessonStudy(value)
      if (entry !== null) study.lessons[id] = entry
    }
  }
  if (raw.days !== null && typeof raw.days === 'object' && !Array.isArray(raw.days)) {
    for (const [day, count] of Object.entries(raw.days)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number(count) > 0) study.days[day] = clampInt(count, 0, 100_000, 0)
    }
  }
  if (raw.goal !== null && typeof raw.goal === 'object') {
    study.goal = {
      weeklyDays: clampInt(raw.goal.weeklyDays, 1, 7, 5),
      cue: cleanText(raw.goal.cue),
      action: cleanText(raw.goal.action),
    }
  }
  return study
}

export function lessonStudyOr(study, id) {
  return study.lessons[String(id)] ?? { stages: {}, scores: {}, masteredAt: 0, review: null }
}

/** Local midnight `days` after `now`, as epoch ms. */
export function midnightAfter(now, days) {
  const date = new Date(now)
  date.setDate(date.getDate() + days)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** Is every stage of this lesson's loop done? */
export function isLoopComplete(id, entry) {
  return stagesForLesson(id).every((name) => Number(entry?.stages?.[name]) > 0)
}

/**
 * Next lesson-review state after a self-rating.
 *   again → back to the first rung, tomorrow
 *   hard  → same rung, half its interval
 *   good  → next rung
 *   easy  → skip a rung
 */
export function rateLessonReview(review, rating, now) {
  const current = review ?? { step: 0, due: now, last: 0, count: 0, lapses: 0 }
  const top = LESSON_REVIEW_DAYS.length - 1
  let step = current.step
  let days
  if (rating === 'again') {
    step = 0
    days = 1
  } else if (rating === 'hard') {
    days = Math.max(1, Math.round(LESSON_REVIEW_DAYS[Math.min(step, top)] / 2))
  } else {
    step = Math.min(top, step + (rating === 'easy' ? 2 : 1))
    days = LESSON_REVIEW_DAYS[step]
  }
  return {
    step,
    due: midnightAfter(now, days),
    last: now,
    count: current.count + 1,
    lapses: current.lapses + (rating === 'again' ? 1 : 0),
  }
}

/** First review of a freshly mastered lesson: tomorrow (`offsetDays` staggers bulk enrolment). */
export function firstLessonReview(now, offsetDays) {
  return { step: 0, due: midnightAfter(now, Math.max(1, offsetDays ?? 1)), last: 0, count: 0, lapses: 0 }
}

/** Count one study action for today. */
export function markActivity(study, now) {
  const day = localDayKey(new Date(now))
  study.days[day] = (study.days[day] ?? 0) + 1
  return day
}

/**
 * Consecutive-day streak shared by word reviews and the study loop: any study
 * action today keeps it alive.
 */
export function touchStreak(streak, now) {
  const today = localDayKey(new Date(now))
  if (streak.lastDay === today) return streak
  const isConsecutive = localDayKey(new Date(now - DAY_MS)) === streak.lastDay
  streak.days = isConsecutive ? streak.days + 1 : 1
  streak.lastDay = today
  streak.totalDays = Math.max(streak.days, streak.totalDays)
  return streak
}
