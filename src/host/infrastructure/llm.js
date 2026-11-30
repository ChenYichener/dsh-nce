/**
 * Bridge to the profile's default model: resolves the current selection,
 * drains model streams into text, and keeps the last failed grading output on
 * disk for diagnosis.
 *
 * @module host/infrastructure/llm
 */

import { promises as fs } from 'node:fs'
import path from 'node:path'

/** Resolve the default model; '' when the host does not expose one. */
export function currentSelection(ctx) {
  let selection
  try {
    selection = ctx.get('agentDefaultModel')?.currentSelection?.()
  } catch {
    selection = undefined
  }
  return {
    provider: typeof selection?.provider === 'string' ? selection.provider : '',
    model: typeof selection?.model === 'string' ? selection.model : '',
  }
}

/** `"provider/model"` → `{ provider, model }`; anything else → null. */
export function parseModelChoice(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  const slash = text.indexOf('/')
  if (slash <= 0 || slash === text.length - 1) return null
  return { provider: text.slice(0, slash), model: text.slice(slash + 1) }
}

/** Every model of every registered provider: `[{ provider, id, name }]` (DeepSeek first). */
export async function listAvailableModels(llm) {
  if (llm === undefined || llm === null || typeof llm.listProviders !== 'function') return []
  let providers
  try {
    providers = llm.listProviders().map((entry) => String(entry?.id ?? '')).filter(Boolean)
  } catch {
    return []
  }
  const ordered = [
    ...providers.filter((id) => id.includes('deepseek')),
    ...providers.filter((id) => !id.includes('deepseek')),
  ]
  const models = []
  for (const provider of ordered) {
    let list = []
    try {
      list = typeof llm.listModels === 'function' ? await llm.listModels(provider) : []
    } catch {
      list = []
    }
    for (const entry of list) {
      const id = String(entry?.id ?? '')
      if (id !== '') models.push({ provider, id, name: String(entry?.name ?? '') || id })
    }
  }
  return models
}

/**
 * Which model the panel calls, in order:
 *   1. the learner's choice in the panel (`"provider/model"`), when it is registered;
 *   2. DeepSeek — fast `flash` first: grading and explaining need no deep reasoning;
 *   3. the profile's Agent default model, when its provider is registered;
 *   4. any registered model.
 * A host without `listProviders` (older DSH) keeps the profile default.
 *
 * @returns {Promise<{ provider: string, model: string, source: 'choice'|'deepseek'|'default'|'any'|'legacy' }>}
 */
export async function resolveSelection(llm, defaultSelection, choice) {
  const fallback = { provider: defaultSelection?.provider ?? '', model: defaultSelection?.model ?? '', source: 'legacy' }
  if (llm === undefined || llm === null || typeof llm.listProviders !== 'function') return fallback
  const models = await listAvailableModels(llm)
  const has = (provider, model) => models.some((entry) => entry.provider === provider && entry.id === model)
  const picked = parseModelChoice(choice)
  if (picked !== null && has(picked.provider, picked.model)) return { ...picked, source: 'choice' }
  const deepseek = models.filter((entry) => entry.provider.includes('deepseek'))
  const fast = deepseek.find((entry) => entry.id.includes('flash')) ?? deepseek[0]
  if (fast !== undefined) return { provider: fast.provider, model: fast.id, source: 'deepseek' }
  const defaultProvider = fallback.provider
  let defaultRegistered = false
  try {
    defaultRegistered = defaultProvider !== '' && llm.listProviders().some((entry) => entry?.id === defaultProvider)
  } catch {
    defaultRegistered = false
  }
  if (defaultRegistered && fallback.model !== '') return { ...fallback, source: 'default' }
  if (models.length > 0) return { provider: models[0].provider, model: models[0].id, source: 'any' }
  return fallback
}

/** First line-length excerpt of model output for error messages. */
export function aiSnippet(text) {
  const compact = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (compact === '') return '空输出'
  return compact.length > 160 ? `${compact.slice(0, 160)}…` : compact
}

/**
 * Drain one LLM stream into plain text (reasoning/tool chunks are ignored) and
 * keep the finish reason: `length` / `error` / `tool-calls` explain most empty
 * or truncated grading replies.
 */
/** Cheapest reasoning levels first: grading and explaining need no deliberation. */
const LIGHT_EFFORTS = ['off', 'none', 'minimal', 'low']

/**
 * Pick the lightest reasoning effort the model actually accepts. Current DSH
 * validates `reasoningEffort` against the model's own list and fails the call
 * outright on an unknown id — a hard-coded `'off'` silently broke every
 * non-DeepSeek default model (e.g. GLM). `undefined` = leave it to the model.
 */
export function pickReasoningEffort(info) {
  const reasoning = info?.reasoning
  if (reasoning === undefined || reasoning === null) return undefined
  const ids = (Array.isArray(reasoning.efforts) ? reasoning.efforts : []).map((effort) => String(effort?.id ?? ''))
  return LIGHT_EFFORTS.find((id) => ids.includes(id))
}

function withoutEffort(options) {
  const { reasoningEffort: _ignored, ...rest } = options
  return rest
}

/**
 * Resolve the request's reasoning effort for this model, then drain the stream.
 * When the model info cannot be read, an `UNSUPPORTED_REASONING_EFFORT` finish
 * is retried once without the field.
 */
export async function collectAdaptive(llm, options) {
  let request = options
  if (options.reasoningEffort !== undefined && typeof llm?.resolveModelInfo === 'function') {
    try {
      const info = await llm.resolveModelInfo(options.provider, options.model, options.signal)
      const effort = pickReasoningEffort(info)
      request = effort === undefined ? withoutEffort(options) : { ...options, reasoningEffort: effort }
    } catch {
      request = options
    }
  }
  const first = await collectLlmText(llm, request)
  if (first.text === '' && first.failureCode === 'UNSUPPORTED_REASONING_EFFORT' && request.reasoningEffort !== undefined) {
    return collectLlmText(llm, withoutEffort(request))
  }
  return first
}

export async function collectLlmText(llm, options) {
  let output = ''
  let finishReason = ''
  let failure = ''
  let failureCode = ''
  const stream = llm.stream(options)
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') output += chunk.text
    else if (chunk.type === 'finish') {
      ({ finishReason, failure, failureCode } = describeFinish(chunk.reason))
      break
    }
  }
  return { text: output, finishReason, failure, failureCode }
}

/**
 * Finish reasons were plain strings in older hosts; current DSH sends
 * `{ kind: 'stop'|'max-tokens'|'error'|'aborted', failure?: { message, code } }`.
 * Return a readable kind plus the provider's own error text, so a failed call
 * says *why* instead of `[object Object]`.
 */
export function describeFinish(reason) {
  if (reason === null || reason === undefined) return { finishReason: '', failure: '', failureCode: '' }
  if (typeof reason !== 'object') return { finishReason: String(reason), failure: '', failureCode: '' }
  const kind = typeof reason.kind === 'string' ? reason.kind : typeof reason.type === 'string' ? reason.type : 'unknown'
  const source = reason.failure ?? reason.error ?? null
  const message = typeof source?.message === 'string' ? source.message.trim() : typeof source === 'string' ? source.trim() : ''
  const code = typeof source?.code === 'string' && source.code !== '' ? source.code : ''
  const failure = [code, message].filter((part) => part !== '').join(': ').slice(0, 300)
  return { finishReason: kind, failure, failureCode: code }
}

/** Learner-facing reason for an empty reply: the provider's error when there is one. */
export function emptyReplyReason(collected) {
  if (collected?.failure) return collected.failure
  if (collected?.finishReason === 'max-tokens') return '输出超过长度上限'
  return `finish: ${collected?.finishReason || 'unknown'}`
}

/** Keep the last failed model output on disk so a broken parse can be inspected. */
export async function saveAiGradeFailure(debugFile, lessonId, items, output, repairOutput, finishReason, repairFinishReason) {
  try {
    await fs.mkdir(path.dirname(debugFile), { recursive: true })
    await fs.writeFile(debugFile, JSON.stringify({
      at: new Date().toISOString(),
      lessonId,
      itemIds: items.map((item) => item.id),
      finishReason,
      repairFinishReason,
      outputLength: String(output ?? '').length,
      output,
      repairOutput,
    }, null, 2))
  } catch {
    // Diagnostics are best effort; never mask the API error.
  }
}

/**
 * @param {{ stateDir: string }} config runtime config from `host/config.js`
 * @returns {import('../ports.js').LlmGateway} model gateway (ctx is the opaque host context)
 */
export function createLlmGateway(config) {
  const debugFile = path.join(config.stateDir, 'ai-grade-last-failure.json')

  function isAvailable(ctx) {
    return ctx.get('llm') !== undefined
  }

  /** The learner's choice, else DeepSeek, else the profile default (see `resolveSelection`). */
  function selectModel(ctx, choice) {
    return resolveSelection(ctx.get('llm'), currentSelection(ctx), choice)
  }

  function listModels(ctx) {
    return listAvailableModels(ctx.get('llm'))
  }

  function stream(ctx, options) {
    return ctx.get('llm').stream(options)
  }

  function collect(ctx, options) {
    return collectAdaptive(ctx.get('llm'), options)
  }

  function saveFailure(lessonId, items, output, repairOutput, finishReason, repairFinishReason) {
    return saveAiGradeFailure(debugFile, lessonId, items, output, repairOutput, finishReason, repairFinishReason)
  }

  return {
    debugFile,
    isAvailable,
    currentSelection,
    selectModel,
    listModels,
    stream,
    collect,
    saveFailure,
    snippet: aiSnippet,
    emptyReason: emptyReplyReason,
  }
}
