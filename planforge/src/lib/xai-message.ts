// Turn a Grok chat completion into text or JSON the routes can trust.
//
// grok-4.7 is a reasoning model. On Chat Completions the answer is
// `message.content` and a short trace is `message.reasoning_content`
// (https://docs.x.ai/developers/advanced-api-usage/deferred-chat-completions).
// `max_completion_tokens` caps visible text only; hitting it sets
// finish_reason to "length"
// (https://docs.x.ai/developers/rest-api-reference/inference/chat-completions).
// `response_format: json_object` only guarantees some JSON object, not our
// schema. Callers used to JSON.parse that object and return 200, and the
// UI rendered blank sections when the expected keys were missing.

export class ModelOutputError extends Error {
  readonly clientMessage: string
  readonly problem: 'empty' | 'truncated' | 'unparseable' | 'missing_fields' | 'refused'

  constructor(problem: ModelOutputError['problem'], clientMessage: string) {
    super(clientMessage)
    this.name = 'ModelOutputError'
    this.problem = problem
    this.clientMessage = clientMessage
  }
}

export type ContentPart = { type?: string; text?: string }

export type CompletionLike = {
  model?: string
  choices?: Array<{
    finish_reason?: string | null
    message?: {
      content?: string | null | ContentPart[]
      reasoning_content?: string | null
      refusal?: string | null
      tool_calls?: Array<{
        type?: string
        function?: { name?: string; arguments?: string | Record<string, unknown> }
      }>
    } | null
  }> | null
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    completion_tokens_details?: { reasoning_tokens?: number }
  } | null
}

export type JsonShape = {
  scope: string
  /** Noun in the client error, e.g. "lesson". */
  label: string
  requiredKeys?: string[]
  stringKeys?: string[]
  arrayKeys?: string[]
  objectKeys?: string[]
}

export type CompletionReport = {
  model?: string
  finishReason: string | null
  contentSource: 'content' | 'content_parts' | 'reasoning_content' | 'empty'
  contentLength: number
  contentPreview: string
  reasoningChars: number
  reasoningPreview: string
  refusal: boolean
  usage: {
    promptTokens: number | null
    completionTokens: number | null
    totalTokens: number | null
    reasoningTokens: number | null
  }
}

const PREVIEW_CHARS = 180

function preview(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_CHARS)
}

export function textFromContent(content: unknown): { text: string; source: 'content' | 'content_parts' | 'empty' } {
  if (typeof content === 'string') {
    return { text: content, source: content.trim() ? 'content' : 'empty' }
  }
  if (Array.isArray(content)) {
    const text = content.map(part => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && 'text' in part && typeof (part as ContentPart).text === 'string') {
        return (part as ContentPart).text as string
      }
      return ''
    }).join('')
    return { text, source: text.trim() ? 'content_parts' : 'empty' }
  }
  return { text: '', source: 'empty' }
}

export function summarizeCompletion(completion: CompletionLike): CompletionReport & { text: string } {
  const choice = completion.choices?.[0]
  const message = choice?.message
  const fromContent = textFromContent(message?.content)
  const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content : ''
  // Visible answer wins. Fall back to the reasoning trace only when it
  // looks like the JSON object the answer should have been.
  let text = fromContent.text
  let contentSource: CompletionReport['contentSource'] = fromContent.source
  if (!text.trim() && reasoning.includes('{')) {
    text = reasoning
    contentSource = 'reasoning_content'
  }
  const usage = completion.usage
  return {
    model: completion.model,
    finishReason: choice?.finish_reason ?? null,
    contentSource,
    contentLength: fromContent.text.trim().length,
    contentPreview: preview(fromContent.text),
    reasoningChars: reasoning.length,
    reasoningPreview: preview(reasoning),
    refusal: Boolean(message?.refusal),
    text,
    usage: {
      promptTokens: usage?.prompt_tokens ?? null,
      completionTokens: usage?.completion_tokens ?? null,
      totalTokens: usage?.total_tokens ?? null,
      reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens ?? null,
    },
  }
}

function logCompletion(scope: string, report: CompletionReport, extra: Record<string, unknown>) {
  console.log('[xai] completion', {
    scope,
    model: report.model ?? null,
    finishReason: report.finishReason,
    contentSource: report.contentSource,
    contentLength: report.contentLength,
    contentPreview: report.contentPreview,
    reasoningChars: report.reasoningChars,
    reasoningPreview: report.reasoningPreview,
    refusal: report.refusal,
    usage: report.usage,
    ...extra,
  })
}

function stripFences(text: string): string {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  return fenced ? fenced[1].trim() : trimmed
}

function parseJsonValue(text: string): unknown {
  const stripped = stripFences(text)
  try {
    return decodeJson(JSON.parse(stripped))
  } catch {
    const match = stripped.match(/\{[\s\S]*\}/)
    if (!match) throw new ModelOutputError('unparseable', 'The model response could not be read. Please try again.')
    try {
      return decodeJson(JSON.parse(match[0]))
    } catch {
      throw new ModelOutputError('unparseable', 'The model response could not be read. Please try again.')
    }
  }
}

function decodeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const inner = value.trim()
  if (!inner.startsWith('{') && !inner.startsWith('[')) return value
  try {
    return JSON.parse(inner)
  } catch {
    return value
  }
}

function activitiesFrom(value: unknown): unknown[] | null {
  if (Array.isArray(value) && value.length > 0) return value
  if (!isRecord(value)) return null
  if (Array.isArray(value.activities) && value.activities.length > 0) return value.activities
  for (const nested of Object.values(value)) {
    if (isRecord(nested) && Array.isArray(nested.activities) && nested.activities.length > 0) {
      return nested.activities
    }
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function matchesShape(value: Record<string, unknown>, shape: JsonShape): boolean {
  for (const key of shape.requiredKeys ?? []) {
    const field = value[key]
    if (field == null || field === '') return false
  }
  for (const key of shape.stringKeys ?? []) {
    if (typeof value[key] !== 'string' || !value[key].trim()) return false
  }
  for (const key of shape.arrayKeys ?? []) {
    if (!Array.isArray(value[key]) || value[key].length === 0) return false
  }
  for (const key of shape.objectKeys ?? []) {
    if (!isRecord(value[key])) return false
  }
  return true
}

export function unwrapJsonObject(value: unknown, shape: JsonShape): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new ModelOutputError('missing_fields', `The model response did not include the ${shape.label}. Please try again.`)
  }
  if (matchesShape(value, shape)) return value
  for (const nested of Object.values(value)) {
    if (isRecord(nested) && matchesShape(nested, shape)) return nested
  }
  throw new ModelOutputError('missing_fields', `The model response did not include the ${shape.label}. Please try again.`)
}

function jsonCandidates(completion: CompletionLike): Array<{ text: string; source: CompletionReport['contentSource'] }> {
  const message = completion.choices?.[0]?.message
  const visible = textFromContent(message?.content)
  const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content : ''
  const candidates: Array<{ text: string; source: CompletionReport['contentSource'] }> = []
  if (visible.text.trim()) candidates.push({ text: visible.text, source: visible.source })
  if (reasoning.includes('{') && reasoning.trim() !== visible.text.trim()) {
    candidates.push({ text: reasoning, source: 'reasoning_content' })
  }
  return candidates
}

export function readJsonContent<T = Record<string, unknown>>(completion: CompletionLike, shape: JsonShape): T {
  const report = summarizeCompletion(completion)
  const fail = (problem: ModelOutputError['problem'], clientMessage: string, topLevelKeys: string[] = []): never => {
    logCompletion(shape.scope, report, { ok: false, problem, topLevelKeys })
    throw new ModelOutputError(problem, clientMessage)
  }

  if (report.refusal && report.contentLength === 0) {
    return fail('refused', 'The model declined this request. Please try again.')
  }

  const candidates = jsonCandidates(completion)
  if (candidates.length === 0) {
    if (report.finishReason === 'length') {
      return fail('truncated', 'The model response was cut off before it finished. Please try again.')
    }
    return fail('empty', 'The model returned an empty response. Please try again.')
  }

  let lastProblem: ModelOutputError['problem'] = 'unparseable'
  let lastKeys: string[] = []
  for (const candidate of candidates) {
    let parsed: unknown
    try {
      parsed = parseJsonValue(candidate.text)
    } catch {
      lastProblem = report.finishReason === 'length' ? 'truncated' : 'unparseable'
      continue
    }
    lastKeys = isRecord(parsed) ? Object.keys(parsed) : []
    try {
      const object = unwrapJsonObject(parsed, shape)
      logCompletion(shape.scope, report, {
        ok: true,
        problem: null,
        contentSource: candidate.source,
        topLevelKeys: Object.keys(object),
        ...(report.finishReason === 'length' ? { warning: 'finish_reason_length' } : {}),
      })
      return object as T
    } catch (error) {
      if (error instanceof ModelOutputError) {
        lastProblem = report.finishReason === 'length' ? 'truncated' : error.problem
      }
    }
  }

  const clientMessage = lastProblem === 'truncated'
    ? 'The model response was cut off before it finished. Please try again.'
    : lastProblem === 'missing_fields'
      ? `The model response did not include the ${shape.label}. Please try again.`
      : 'The model response could not be read. Please try again.'
  return fail(lastProblem, clientMessage, lastKeys)
}

export function readTextContent(completion: CompletionLike, scope: string): string {
  const report = summarizeCompletion(completion)
  if (report.refusal && !report.text.trim()) {
    logCompletion(scope, report, { ok: false, problem: 'refused' })
    throw new ModelOutputError('refused', 'The model declined this request. Please try again.')
  }
  if (!report.text.trim()) {
    logCompletion(scope, report, { ok: false, problem: 'empty' })
    throw new ModelOutputError('empty', 'The model returned an empty response. Please try again.')
  }
  if (report.finishReason === 'length') {
    logCompletion(scope, report, { ok: false, problem: 'truncated' })
    throw new ModelOutputError('truncated', 'The model response was cut off before it finished. Please try again.')
  }
  // A reasoning trace is not the answer. Visible text routes should not
  // substitute it when content itself was empty.
  if (report.contentSource === 'reasoning_content') {
    logCompletion(scope, report, { ok: false, problem: 'empty' })
    throw new ModelOutputError('empty', 'The model returned an empty response. Please try again.')
  }
  logCompletion(scope, report, { ok: true, problem: null })
  return report.text.trim()
}

export function readActivities(completion: CompletionLike, scope: string): unknown[] {
  const report = summarizeCompletion(completion)
  const message = completion.choices?.[0]?.message
  const call = message?.tool_calls?.find(tool => tool.type === 'function' || tool.function)
  let activities: unknown[] | null = null
  let argumentSource: 'tool_call' | 'content' | 'none' = 'none'

  if (call?.function) {
    try {
      const raw = call.function.arguments
      const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw
      if (parsed && Array.isArray((parsed as { activities?: unknown }).activities)) {
        activities = (parsed as { activities: unknown[] }).activities
        argumentSource = 'tool_call'
      }
    } catch {
      activities = null
    }
  }

  if (!activities && report.contentSource !== 'reasoning_content' && report.text.trim()) {
    try {
      activities = activitiesFrom(parseJsonValue(report.text))
      if (activities) argumentSource = 'content'
    } catch {
      activities = null
    }
  }

  if (!activities || activities.length === 0) {
    const problem = report.finishReason === 'length' ? 'truncated' : report.text.trim() ? 'missing_fields' : 'empty'
    const clientMessage = problem === 'truncated'
      ? 'The model response was cut off before it finished. Please try again.'
      : 'The model response did not include the activities. Please try again.'
    logCompletion(scope, report, { ok: false, problem, argumentSource })
    throw new ModelOutputError(problem === 'truncated' ? 'truncated' : problem === 'empty' ? 'empty' : 'missing_fields', clientMessage)
  }

  if (report.finishReason === 'length') {
    logCompletion(scope, report, { ok: false, problem: 'truncated', argumentSource })
    throw new ModelOutputError('truncated', 'The model response was cut off before it finished. Please try again.')
  }

  logCompletion(scope, report, { ok: true, problem: null, argumentSource, activityCount: activities.length })
  return activities
}

export function aiRouteError(error: unknown): { body: { error: string }; status: number } | null {
  if (error instanceof ModelOutputError) {
    return { body: { error: error.clientMessage }, status: 502 }
  }
  return null
}
