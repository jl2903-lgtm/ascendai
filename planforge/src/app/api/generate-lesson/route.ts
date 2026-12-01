import { NextRequest, NextResponse } from 'next/server'
import { createRouteClient } from '@/lib/supabase/route-handler'

import { createChatCompletion, logAIError } from '@/lib/xai'
import { aiRouteError, readJsonContent } from '@/lib/xai-message'
import { checkRateLimit } from '@/lib/rate-limit'
import { FREE_LIMITS } from '@/lib/utils'
import { isLegacyUser } from '@/lib/constants'
import { ensureProfile } from '@/lib/supabase/ensure-profile'
import { boundedString, boundedInt, boundedStringArray } from '@/lib/input-caps'
import type { LessonFormData, LessonContent, ClassContext } from '@/types'

// Lesson generation typically runs well into the tens of seconds. Vercel Pro's
// default 60s timeout is tight; raise it so slow days don't 504.
export const maxDuration = 60

const SYSTEM_PROMPT = `You are an expert TEFL/EFL curriculum designer with 15 years of experience teaching English as a Foreign Language across Asia, Europe, and Latin America. You create highly practical, communicative, student-centred lesson plans that follow best practices in ELT methodology. You understand the specific linguistic challenges that learners from different L1 backgrounds face when learning English. Always return your response as a valid JSON object only, with no additional text.`

function buildClassContextNote(ctx: ClassContext): string {
  const lines: string[] = [`\n\nCLASS PROFILE — "${ctx.className}":`]
  lines.push(`- Course type: ${ctx.courseType}`)
  if (ctx.weakAreas.length > 0) lines.push(`- Known weak areas: ${ctx.weakAreas.join(', ')}`)
  if (ctx.focusSkills.length > 0) lines.push(`- Priority skills: ${ctx.focusSkills.join(', ')}`)
  if (ctx.additionalNotes) lines.push(`- Additional context: ${ctx.additionalNotes}`)
  lines.push('Please tailor activities, examples, and teacher notes to address these specifics.')
  return lines.join('\n')
}

function buildPrompt(data: LessonFormData, classContext?: ClassContext | null): string {
  return `Create a complete EFL lesson plan with these parameters:
- CEFR Level: ${data.level}
- Topic: ${data.topic}
- Lesson Length: ${data.length} minutes
- Age Group: ${data.ageGroup}
- Student Nationality / L1: ${data.nationality}
- Class Size: ${data.classSize}
- Special Focus: ${data.specialFocus.length > 0 ? data.specialFocus.join(', ') : 'None'}

CRITICAL REQUIREMENTS FOR THE "exercises" SECTION — these are real worksheet sections a teacher will print and use in class, not placeholders:
- Gap fill: generate 8–10 complete sentences, each with one blank marked as _____ . Number them 1–10. The answer key must list every answer.
- Multiple choice: generate 5–6 questions, each with exactly three options labelled a), b), c). Number them 1–6. The answer key must list the correct letter for every question.
- Matching: generate 8–10 pairs — Column A numbered 1–10, Column B labelled a–j, mixed order so the answers are not sequential. The answer key must list every pair.
- Every sentence, question, and pair must be fully written out — no "etc.", no "example 1", no placeholders. Content must reinforce the target language from languageFocus and be appropriate for ${data.level} level.

Return a JSON object with this exact structure:
{
  "title": "engaging lesson title",
  "overview": {
    "level": "${data.level}",
    "timing": "${data.length} minutes",
    "objectives": ["objective 1", "objective 2", "objective 3"],
    "materials": ["material 1", "material 2"]
  },
  "warmer": {
    "duration": "5 minutes",
    "instructions": "detailed teacher instructions",
    "teacherNotes": "tips and anticipated issues"
  },
  "leadIn": {
    "duration": "5 minutes",
    "instructions": "how to introduce the topic",
    "context": "background or rationale"
  },
  "mainActivity": {
    "duration": "20 minutes",
    "instructions": "step-by-step instructions",
    "variations": "adaptations for different scenarios",
    "teacherNotes": "management tips"
  },
  "languageFocus": {
    "grammar_or_vocab": "target language item",
    "explanation": "clear teacher-facing explanation",
    "examples": ["example 1", "example 2", "example 3"],
    "commonErrors": ["common mistake 1", "common mistake 2"]
  },
  "l1Notes": {
    "nationality": "${data.nationality}",
    "specificChallenges": ["L1-specific challenge 1", "challenge 2", "challenge 3"],
    "tips": ["teaching tip 1", "tip 2", "tip 3"]
  },
  "culturalNote": {
    "hasCulturalConsideration": true,
    "note": "cultural sensitivity or context note"
  },
  "exercises": [
    {
      "type": "Gap fill",
      "instructions": "student-facing instructions",
      "content": "1. Sentence with _____ blank.\n2. Another sentence with _____.\n3. Third sentence _____ here.\n4. Fourth _____ sentence.\n5. Fifth sentence with _____.\n6. Sixth _____ sentence.\n7. Seventh sentence _____ here.\n8. Eighth sentence with _____.",
      "answerKey": "1. word, 2. word, 3. word, 4. word, 5. word, 6. word, 7. word, 8. word"
    },
    {
      "type": "Multiple choice",
      "instructions": "student-facing instructions",
      "content": "1. Question text here?\n   a) option one\n   b) option two\n   c) option three\n\n2. Second question?\n   a) option one\n   b) option two\n   c) option three\n\n3. Third question?\n   a) option one\n   b) option two\n   c) option three\n\n4. Fourth question?\n   a) option one\n   b) option two\n   c) option three\n\n5. Fifth question?\n   a) option one\n   b) option two\n   c) option three",
      "answerKey": "1. b, 2. a, 3. c, 4. a, 5. b"
    },
    {
      "type": "Matching",
      "instructions": "student-facing instructions",
      "content": "Column A: 1. word/phrase, 2. word/phrase, 3. word/phrase, 4. word/phrase, 5. word/phrase, 6. word/phrase, 7. word/phrase, 8. word/phrase\nColumn B: a. definition/match, b. definition/match, c. definition/match, d. definition/match, e. definition/match, f. definition/match, g. definition/match, h. definition/match",
      "answerKey": "1-c, 2-a, 3-f, 4-b, 5-h, 6-d, 7-g, 8-e"
    }
  ],
  "speakingTask": {
    "duration": "10 minutes",
    "instructions": "student-facing instructions",
    "prompts": ["discussion prompt 1", "prompt 2", "prompt 3"]
  },
  "exitTicket": {
    "instructions": "how to administer",
    "questions": ["quick check question 1", "question 2"]
  },
  "homework": {
    "optional": true,
    "instructions": "clear homework task"
  }
}${classContext ? buildClassContextNote(classContext) : ''}`
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createRouteClient()
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const userId = session.user.id
    if (!checkRateLimit(userId, 10, 60000)) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
    }

    const { profile, error: profileErr } = await ensureProfile<{
      subscription_status: string
      created_at: string | null
      lessons_used_this_month: number | null
    }>(supabase, session, 'subscription_status, created_at, lessons_used_this_month')

    if (profileErr || !profile) {
      return NextResponse.json({ error: profileErr ?? 'Profile not found' }, { status: 500 })
    }

    const legacy = isLegacyUser(profile.created_at)
    if (legacy) {
      const isPaid = profile.subscription_status === 'pro' || profile.subscription_status === 'trialing'
      if (!isPaid && (profile.lessons_used_this_month ?? 0) >= FREE_LIMITS.lessons) {
        return NextResponse.json({ error: 'limit_reached' }, { status: 402 })
      }
    } else {
      const hasAccess = profile.subscription_status === 'trialing' || profile.subscription_status === 'pro'
      if (!hasAccess) {
        return NextResponse.json({ error: 'subscription_required' }, { status: 402 })
      }
    }

    // Query user_stats for post-generation upsert
    const { data: existingStats } = await supabase
      .from('user_stats')
      .select('total_lessons_created, lessons_this_week, last_weekly_reset')
      .eq('user_id', userId)
      .single()

    const rawBody = await req.json()
    if (!rawBody?.level || !rawBody?.topic || !rawBody?.length || !rawBody?.ageGroup || !rawBody?.nationality) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Cap every free-form field before it flows into the model prompt.
    // Prevents (a) prompt-injection payloads inflating the token budget,
    // (b) a client sending `length: "999999999"` and having it stored,
    // (c) arbitrary types crashing string ops downstream.
    const body: LessonFormData & { classContext?: ClassContext } = {
      level: boundedString(rawBody.level, 20),
      topic: boundedString(rawBody.topic, 200),
      length: boundedInt(rawBody.length, 15, 180, 60),
      ageGroup: boundedString(rawBody.ageGroup, 40),
      nationality: boundedString(rawBody.nationality, 60),
      classSize: String(boundedInt(rawBody.classSize, 1, 200, 15)),
      specialFocus: boundedStringArray(rawBody.specialFocus, 10, 60),
      classContext: rawBody.classContext && typeof rawBody.classContext === 'object' ? {
        className: boundedString(rawBody.classContext.className, 80),
        cefrLevel: boundedString(rawBody.classContext.cefrLevel, 20),
        studentAgeGroup: boundedString(rawBody.classContext.studentAgeGroup, 40),
        studentNationality: boundedString(rawBody.classContext.studentNationality, 60),
        courseType: boundedString(rawBody.classContext.courseType, 60),
        weakAreas: boundedStringArray(rawBody.classContext.weakAreas, 10, 60),
        focusSkills: boundedStringArray(rawBody.classContext.focusSkills, 10, 60),
        additionalNotes: boundedString(rawBody.classContext.additionalNotes, 500),
      } as ClassContext : undefined,
    }

    // Stage 1 (v3): plan-only generation. We deliberately do NOT call the
    // activity generator here — that's deferred until the teacher actually
    // clicks "Teach this lesson" so the initial generate stays fast (~20–30s)
    // and free-tier doesn't pay for activities they may never use.
    const planRes = await createChatCompletion({
      // Visible-output cap. Reasoning tokens are not counted against it.
      // https://docs.x.ai/developers/rest-api-reference/inference/chat-completions
      max_tokens: 12000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildPrompt(body, body.classContext) },
      ],
    })

    const lessonContent = readJsonContent<LessonContent>(planRes, {
      scope: 'generate-lesson',
      label: 'lesson',
      stringKeys: ['title'],
      objectKeys: ['overview'],
      arrayKeys: ['exercises'],
    })

    // Auto-save the lesson with activities=null and activities_status=
    // 'not_started'. Stage 2 fills these in on demand.
    const { data: saved, error: insertError } = await supabase
      .from('lessons')
      .insert({
        user_id: userId,
        title: lessonContent.title || `${body.level} · ${body.topic}`,
        student_level: body.level,
        topic: body.topic,
        lesson_length: body.length,
        student_age_group: body.ageGroup,
        student_nationality: body.nationality,
        lesson_content: lessonContent,
        activities: null,
        activities_status: 'not_started',
      })
      .select('id')
      .single()

    if (insertError || !saved) {
      // Log full Supabase error shape so the cause is visible in Vercel logs.
      // Supabase errors carry .message / .code / .details / .hint — useful
      // for spotting "column ... does not exist" (= unrun migration).
      console.error('[generate-lesson] insert failed', {
        message: insertError?.message,
        code: insertError?.code,
        details: insertError?.details,
        hint: insertError?.hint,
      })
      const debug = process.env.NODE_ENV === 'development' && insertError
        ? { debug: { code: insertError.code, message: insertError.message, hint: insertError.hint } }
        : {}
      return NextResponse.json({ error: 'Failed to save lesson', ...debug }, { status: 500 })
    }

    // Track stats for all users (upsert into user_stats)
    const now = new Date()
    const lastReset = existingStats?.last_weekly_reset ? new Date(existingStats.last_weekly_reset) : null
    const weekExpired = !lastReset || (now.getTime() - lastReset.getTime()) > 7 * 24 * 60 * 60 * 1000
    await supabase.from('user_stats').upsert({
      user_id: userId,
      total_lessons_created: (existingStats?.total_lessons_created ?? 0) + 1,
      lessons_this_week: weekExpired ? 1 : (existingStats?.lessons_this_week ?? 0) + 1,
      ...(weekExpired ? { last_weekly_reset: now.toISOString(), worksheets_this_week: 0 } : {}),
    }, { onConflict: 'user_id' })

    // Increment monthly counter for legacy free users so the limit tracks correctly
    if (legacy) {
      const isPaid = profile.subscription_status === 'pro' || profile.subscription_status === 'trialing'
      if (!isPaid) {
        await supabase
          .from('users')
          .update({ lessons_used_this_month: (profile.lessons_used_this_month ?? 0) + 1 })
          .eq('id', userId)
      }
    }

    // Backwards compat: keep `lesson` in the response for older clients that
    // might still be deployed. New clients should use `id` to redirect.
    return NextResponse.json({ id: saved.id, lesson: lessonContent })
  } catch (error) {
    // Full provider status, code, and message — including a missing XAI_API_KEY.
    logAIError('generate-lesson', error)
    const friendly = aiRouteError(error)
    if (friendly) return NextResponse.json(friendly.body, { status: friendly.status })
    const debug = process.env.NODE_ENV === 'development' && error instanceof Error
      ? { debug: { name: error.name, message: error.message } }
      : {}
    return NextResponse.json({ error: 'Internal server error', ...debug }, { status: 500 })
  }
}
