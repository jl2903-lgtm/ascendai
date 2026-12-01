// Mocked Grok chat completions. No network. Run: npx tsx scripts/test-xai-message.ts
import assert from 'node:assert/strict'
import {
  readActivities,
  readJsonContent,
  readTextContent,
  type CompletionLike,
  type ContentPart,
} from '../src/lib/xai-message'

const lesson = {
  title: 'Travel talk',
  overview: { level: 'B1', timing: '60 minutes', objectives: ['Talk about trips'], materials: ['Board'] },
  exercises: [{ type: 'Gap fill', instructions: 'Fill the gaps.', content: 'I ____ to Rome.', answerKey: 'went' }],
}

const lessonShape = {
  scope: 'generate-lesson',
  label: 'lesson',
  stringKeys: ['title'],
  objectKeys: ['overview'],
  arrayKeys: ['exercises'],
}

function completion(partial: {
  contentValue?: string | ContentPart[] | null
  reasoning?: string
  finishReason?: string | null
  reasoningTokens?: number
  toolArguments?: string | Record<string, unknown>
}): CompletionLike {
  return {
    model: 'grok-4.7',
    choices: [{
      finish_reason: partial.finishReason ?? 'stop',
      message: {
        content: partial.contentValue ?? null,
        reasoning_content: partial.reasoning ?? null,
        refusal: null,
        tool_calls: partial.toolArguments
          ? [{ type: 'function', function: { name: 'generate_lesson_activities', arguments: partial.toolArguments } }]
          : undefined,
      },
    }],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 40,
      total_tokens: 200,
      completion_tokens_details: { reasoning_tokens: partial.reasoningTokens ?? 30 },
    },
  }
}

const logs: unknown[][] = []
const originalLog = console.log
console.log = (...args: unknown[]) => {
  logs.push(args)
}

function lastLog() {
  const entry = logs[logs.length - 1]
  assert.equal(entry[0], '[xai] completion')
  return entry[1] as Record<string, unknown>
}

let failed = 0
function check(name: string, fn: () => void) {
  try {
    fn()
    console.error(`ok ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${name}`)
    console.error(error)
  }
}

check('parses a lesson JSON string', () => {
  const parsed = readJsonContent<typeof lesson>(completion({ contentValue: JSON.stringify(lesson) }), lessonShape)
  assert.equal(parsed.title, 'Travel talk')
  const log = lastLog()
  assert.equal(log.ok, true)
  assert.equal(log.finishReason, 'stop')
  assert.equal((log.usage as { reasoningTokens: number }).reasoningTokens, 30)
  assert.equal(typeof log.contentLength, 'number')
  assert.ok(String(log.contentPreview).includes('Travel talk'))
})

check('rejects an empty object instead of treating it as a lesson', () => {
  assert.throws(
    () => readJsonContent(completion({ contentValue: '{}' }), lessonShape),
    (error: unknown) => {
      assert.equal((error as { problem: string }).problem, 'missing_fields')
      assert.match((error as Error).message, /did not include the lesson/)
      return true
    },
  )
  assert.equal(lastLog().ok, false)
  assert.equal(lastLog().problem, 'missing_fields')
})

check('unwraps a single wrapper object', () => {
  const parsed = readJsonContent<typeof lesson>(
    completion({ contentValue: JSON.stringify({ lesson }) }),
    lessonShape,
  )
  assert.equal(parsed.exercises.length, 1)
})

check('strips markdown fences and a double-encoded JSON string', () => {
  const fenced = '```json\n' + JSON.stringify(lesson) + '\n```'
  assert.equal(readJsonContent<typeof lesson>(completion({ contentValue: fenced }), lessonShape).title, 'Travel talk')
  const doubled = JSON.stringify(JSON.stringify(lesson))
  assert.equal(readJsonContent<typeof lesson>(completion({ contentValue: doubled }), lessonShape).title, 'Travel talk')
})

check('reads text parts when content is an array', () => {
  const parsed = readJsonContent<typeof lesson>(completion({
    contentValue: [{ type: 'text', text: JSON.stringify(lesson) }],
  }), lessonShape)
  assert.equal(parsed.title, 'Travel talk')
  assert.equal(lastLog().contentSource, 'content_parts')
})

check('does not keep a stub object when the lesson is in the reasoning trace', () => {
  const parsed = readJsonContent<typeof lesson>(completion({
    contentValue: '{}',
    reasoning: JSON.stringify(lesson),
  }), lessonShape)
  assert.equal(parsed.title, 'Travel talk')
  assert.equal(lastLog().contentSource, 'reasoning_content')
})

check('recovers JSON that arrived only in reasoning_content', () => {
  const parsed = readJsonContent<typeof lesson>(completion({
    contentValue: null,
    reasoning: JSON.stringify(lesson),
    reasoningTokens: 400,
  }), lessonShape)
  assert.equal(parsed.title, 'Travel talk')
  assert.equal(lastLog().contentSource, 'reasoning_content')
  assert.equal(lastLog().contentLength, 0)
})

check('prefers a real answer over a reasoning trace', () => {
  const parsed = readJsonContent<typeof lesson>(completion({
    contentValue: JSON.stringify(lesson),
    reasoning: JSON.stringify({ title: 'Wrong', overview: { level: 'A1' }, exercises: [{ type: 'x' }] }),
  }), lessonShape)
  assert.equal(parsed.title, 'Travel talk')
})

check('empty content is an error, not a success', () => {
  assert.throws(
    () => readJsonContent(completion({ contentValue: '', reasoning: 'The user wants a lesson.' }), lessonShape),
    (error: unknown) => (error as { problem: string }).problem === 'empty',
  )
  const log = lastLog()
  assert.equal(log.problem, 'empty')
  assert.equal(log.finishReason, 'stop')
  assert.equal((log.usage as { reasoningTokens: number }).reasoningTokens, 30)
})

check('truncated JSON is reported as cut off', () => {
  assert.throws(
    () => readJsonContent(completion({
      contentValue: '{"title": "Travel talk", "overview": {',
      finishReason: 'length',
      reasoningTokens: 12000,
    }), lessonShape),
    (error: unknown) => (error as { problem: string }).problem === 'truncated',
  )
  assert.equal(lastLog().problem, 'truncated')
})

check('text replies ignore an empty content field', () => {
  assert.equal(readTextContent(completion({ contentValue: '  Nice work.  ' }), 'practice/chat'), 'Nice work.')
  assert.throws(
    () => readTextContent(completion({ contentValue: null, reasoning: 'thinking only' }), 'practice/chat'),
    (error: unknown) => (error as { problem: string }).problem === 'empty',
  )
})

check('tool call arguments can be a string or an object', () => {
  const activities = [{ type: 'gap_fill', id: 'a1' }]
  const fromString = readActivities(completion({
    toolArguments: JSON.stringify({ activities }),
  }), 'generate-activities:first')
  assert.equal(fromString.length, 1)
  assert.equal(lastLog().argumentSource, 'tool_call')

  const fromObject = readActivities(completion({
    toolArguments: { activities },
  }), 'generate-activities:second')
  assert.equal((fromObject[0] as { id: string }).id, 'a1')
})

check('falls back to an activities array in message content', () => {
  const activities = readActivities(completion({
    contentValue: JSON.stringify({ activities: [{ type: 'reading_passage', id: 'r1' }] }),
  }), 'generate-activities:first')
  assert.equal((activities[0] as { id: string }).id, 'r1')
  assert.equal(lastLog().argumentSource, 'content')
})

console.log = originalLog

if (failed > 0) {
  console.error(`${failed} test(s) failed`)
  process.exit(1)
}
console.error('all xai message tests passed')
