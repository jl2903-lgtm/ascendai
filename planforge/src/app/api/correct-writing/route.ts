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
      error_coach_used_this_month: number | null
    }>(supabase, session, 'subscription_status, created_at, error_coach_used_this_month')

    if (profileErr || !profile) {
      return NextResponse.json({ error: profileErr ?? 'Profile not found' }, { status: 500 })
    }

    const legacy = isLegacyUser(profile.created_at)
    if (legacy) {
      const isPaid = profile.subscription_status === 'pro' || profile.subscription_status === 'trialing'
      if (!isPaid && (profile.error_coach_used_this_month ?? 0) >= FREE_LIMITS.errorCoach) {
        return NextResponse.json({ error: 'limit_reached' }, { status: 402 })
      }
    } else {
      const hasAccess = profile.subscription_status === 'trialing' || profile.subscription_status === 'pro'
      if (!hasAccess) {
        return NextResponse.json({ error: 'subscription_required' }, { status: 402 })
      }
    }

    const { text, level, nationality, classContext } = await req.json()
    if (!text || !level || !nationality) return NextResponse.json({ error: 'Missing fields' }, { status: 400 })
    if (text.length > 5000) return NextResponse.json({ error: 'Text too long (max 5000 characters)' }, { status: 400 })

    const classNote = classContext
      ? `\n\nClass profile — "${classContext.className}": ${classContext.courseType}${classContext.weakAreas?.length ? `, known weak areas: ${classContext.weakAreas.join(', ')}` : ''}. Factor these into your focus recommendation.`
      : ''

    const response = await createChatCompletion({
      max_tokens: 8000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'You are an expert EFL writing coach. Analyse student writing, identify errors, and provide clear constructive feedback. Return valid JSON only.' },
        {
          role: 'user',
          content: `Analyse this ${level} student writing from a ${nationality} learner:${classNote}

"""
${text}
"""

Return JSON only:
{
  "correctedText": "fully corrected version of the text",
  "errors": [
    {
      "original": "erroneous phrase or word",
      "corrected": "corrected version",
      "explanation": "clear student-friendly explanation of the error and rule",
      "type": "grammar",
      "position": 0
    }
  ],
  "summary": {
    "total": 0,
    "byType": { "grammar": 0, "vocabulary": 0, "punctuation": 0, "wordOrder": 0, "articleUsage": 0 }
  },
  "focusRecommendation": "2-3 sentence personalised recommendation referencing L1 if relevant"
}
Type must be one of: grammar, vocabulary, punctuation, wordOrder, articleUsage`,
        },
      ],
    })

    const result = readJsonContent(response, {
      scope: 'correct-writing',
      label: 'correction',
      stringKeys: ['correctedText'],
    })


    // Increment monthly counter for legacy free users
    if (legacy) {
      const isPaid = profile.subscription_status === 'pro' || profile.subscription_status === 'trialing'
      if (!isPaid) {
        await supabase
          .from('users')
          .update({ error_coach_used_this_month: (profile.error_coach_used_this_month ?? 0) + 1 })
          .eq('id', userId)
      }
    }

    return NextResponse.json(result)
  } catch (error) {
    logAIError('correct-writing', error)
    const friendly = aiRouteError(error)
    if (friendly) return NextResponse.json(friendly.body, { status: friendly.status })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
