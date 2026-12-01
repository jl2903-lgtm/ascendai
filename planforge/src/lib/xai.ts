// xAI Grok client. The OpenAI SDK talks to xAI's OpenAI-compatible Chat
// Completions endpoint (https://api.x.ai/v1). Model, key, and reasoning
// effort live here so a future swap is an env change, not a call-site edit.
//
// Docs:
//   https://docs.x.ai/developers/models
//   https://docs.x.ai/developers/grok-4.7
//   https://docs.x.ai/developers/model-capabilities/legacy/chat-completions
//   https://docs.x.ai/developers/rest-api-reference/inference/chat-completions
import OpenAI from 'openai'

/** Current generally available Grok text model. Override with XAI_MODEL. */
export const DEFAULT_XAI_MODEL = 'grok-4.7'

const XAI_BASE_URL = 'https://api.x.ai/v1'

// grok-4.7's own default is "high", which regularly outruns the 60s Vercel
// limit on these routes. "low" is the documented setting for latency-sensitive
// chat and tool calling. Override with XAI_REASONING_EFFORT.
const DEFAULT_REASONING_EFFORT = 'low'
const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh'] as const

type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

let client: OpenAI | null = null

export function getXAIModel(): string {
  const configured = process.env.XAI_MODEL?.trim()
  return configured || DEFAULT_XAI_MODEL
}

function getReasoningEffort(model: string): ReasoningEffort {
  const configured = process.env.XAI_REASONING_EFFORT?.trim().toLowerCase()
  const supported = (REASONING_EFFORTS as readonly string[]).includes(configured ?? '')
  const effort: ReasoningEffort = supported
    ? (configured as ReasoningEffort)
    : DEFAULT_REASONING_EFFORT

  if (configured && !supported) {
    console.error(
      `[xai] XAI_REASONING_EFFORT="${configured}" is not supported (${REASONING_EFFORTS.join(', ')}). Using "${DEFAULT_REASONING_EFFORT}".`,
    )
  }

  // "none" 400s on grok-4.7, grok-4.6, and grok-4.5. Only grok-4.3 accepts it.
  // https://docs.x.ai/developers/model-capabilities/text/reasoning
  if (effort === 'none' && !model.startsWith('grok-4.3')) {
    console.error(
      `[xai] reasoning_effort "none" is only supported on grok-4.3 (current model: ${model}). Using "low".`,
    )
    return 'low'
  }

  return effort
}

export function getXAIClient(): OpenAI {
  if (!client) {
    const apiKey = process.env.XAI_API_KEY?.trim()
    if (!apiKey) {
      const message =
        'XAI_API_KEY environment variable is not set. Add XAI_API_KEY in the Vercel project settings (or .env.local) before calling the xAI API.'
      console.error(`[xai] ${message}`)
      throw new Error(message)
    }
    // 55s default — under Vercel Pro's 60s function limit so the SDK fails
    // the request before the platform kills it. Longer routes (activity
    // generation) pass their own timeout to createChatCompletion.
    client = new OpenAI({
      apiKey,
      baseURL: XAI_BASE_URL,
      timeout: 55_000,
    })
  }
  return client
}

type ChatParams = Omit<
  OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
  'model' | 'max_completion_tokens'
> & {
  model?: string
  /**
   * Visible-output budget. Call sites still pass `max_tokens`; we send
   * `max_completion_tokens`, which is the non-deprecated xAI field and caps
   * visible text only (reasoning and function-call tokens are excluded).
   */
  max_completion_tokens?: number | null
}

/**
 * Non-streaming chat completion against the configured Grok model.
 * Injects the model and reasoning effort so call sites cannot drift.
 */
export async function createChatCompletion(
  params: ChatParams,
  options?: { timeoutMs?: number },
): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  const model = params.model?.trim() || getXAIModel()
  const { max_tokens, max_completion_tokens, ...rest } = params
  const visibleCap = max_completion_tokens ?? max_tokens

  const body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
    ...rest,
    model,
    ...(visibleCap != null ? { max_completion_tokens: visibleCap } : {}),
    reasoning_effort: getReasoningEffort(model),
  }

  return getXAIClient().chat.completions.create(
    body,
    options?.timeoutMs != null ? { timeout: options.timeoutMs } : undefined,
  )
}

/**
 * Log a provider or transport failure with the fields Vercel actually keeps.
 * Error objects often serialize as `{}`; this prints status, code, and the
 * upstream message, including the missing-XAI_API_KEY error.
 */
export function logAIError(scope: string, error: unknown, extra?: Record<string, unknown>): void {
  const model = getXAIModel()
  if (error instanceof OpenAI.APIError) {
    console.error(`[${scope}] xAI request failed`, {
      ...extra,
      model,
      message: error.message,
      status: error.status,
      code: error.code,
      type: error.type,
      param: error.param,
      requestId: error.requestID,
      providerError: error.error,
    })
    return
  }

  const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown AI error')
  console.error(`[${scope}] xAI request failed`, {
    ...extra,
    model,
    name: err.name,
    message: err.message,
    stack: err.stack,
  })
}
