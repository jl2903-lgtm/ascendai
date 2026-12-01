import { NextRequest, NextResponse } from 'next/server'
import { createRouteClient } from '@/lib/supabase/route-handler'

import { createChatCompletion, logAIError } from '@/lib/xai'
import { aiRouteError, readJsonContent } from '@/lib/xai-message'
import { checkRateLimit } from '@/lib/rate-limit'
import { FREE_LIMITS } from '@/lib/utils'
import { isLegacyUser } from '@/lib/constants'
import { ensureProfile } from '@/lib/supabase/ensure-profile'

export const maxDuration = 60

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
      demo_lesson_used_this_month: number | null
    }>(supabase, session, 'subscription_status, created_at, demo_lesson_used_this_month')

    if (profileErr || !profile) {
      return NextResponse.json({ error: profileErr ?? 'Profile not found' }, { status: 500 })
    }

    const legacy = isLegacyUser(profile.created_at)
    if (legacy) {
      const isPaid = profile.subscription_status === 'pro' || profile.subscription_status === 'trialing'
      if (!isPaid && (profile.demo_lesson_used_this_month ?? 0) >= FREE_LIMITS.demoLesson) {
        return NextResponse.json({ error: 'limit_reached' }, { status: 402 })
      }
    } else {
      const hasAccess = profile.subscription_status === 'trialing' || profile.subscription_status === 'pro'
      if (!hasAccess) {
        return NextResponse.json({ error: 'subscription_required' }, { status: 402 })
      }
    }

    const { schoolType, country, topic, level, demoLength, experienceLevel, classContext } = await req.json()
    if (!topic || !country) return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })

    const classNote = classContext
      ? `\n\nClass profile context — "${classContext.className}": ${classContext.courseType}, ${classContext.studentNationality} students${classContext.weakAreas?.length ? `, weak areas: ${classContext.weakAreas.join(', ')}` : ''}. Design the demo lesson with these students in mind.`
      : ''

    const response = await createChatCompletion({
      max_tokens: 8000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'You are an expert TEFL trainer who helps teachers ace job interviews. Create polished, methodologically strong demo lesson plans with clear pedagogical explanations. Return valid JSON only.' },
        {
          role: 'user',
          content: `Create an interview-ready ${demoLength}-minute demo lesson for a ${schoolType} in ${country}:${classNote}
- Topic: ${topic}
- Level: ${level}
- Teacher experience: ${experienceLevel}

Return JSON only:
{
  "title": "lesson title",
  "targetSchool": "${schoolType} in ${country}",
  "overview": {
    "level": "${level}",
    "duration": "${demoLength} minutes",
    "objectives": ["objective 1", "objective 2", "objective 3"],
    "methodology": "brief methodological approach description"
  },
  "stages": [
    {
      "name": "stage name (e.g. Warmer, Presentation, Practice, Production)",
      "duration": "X minutes",
      "activities": "detailed description of teacher and student activities",
      "whyItWorks": "pedagogical rationale — helps the teacher discuss methodology confidently in the interview"
    }
  ],
  "methodologyNotes": "overall notes on methodology for interview discussion",
  "interviewTips": ["interview tip 1", "tip 2", "tip 3"]
}`,
        },
      ],
    })

    const result = readJsonContent(response, {
      scope: 'generate-demo-lesson',
      label: 'demo lesson',
      stringKeys: ['title'],
      arrayKeys: ['stages'],
    })

    // Increment monthly counter for legacy free users
    if (legacy) {
      const isPaid = profile.subscription_status === 'pro' || profile.subscription_status === 'trialing'
      if (!isPaid) {
        await supabase
          .from('users')
          .update({ demo_lesson_used_this_month: (profile.demo_lesson_used_this_month ?? 0) + 1 })
          .eq('id', userId)
      }
    }

    return NextResponse.json(result)
  } catch (error) {
    logAIError('generate-demo-lesson', error)
    const friendly = aiRouteError(error)
    if (friendly) return NextResponse.json(friendly.body, { status: friendly.status })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
