'use client'

import { useState, useEffect } from 'react'
import { createClient } from '@/lib/supabase/client'
import { WorksheetContent, WorksheetFormData, ClassProfile, ClassContext } from '@/types'
import { STUDENT_LEVELS, EXERCISE_TYPES } from '@/lib/utils'
import { ThinkingLoader } from '@/components/ui/ThinkingLoader'
import { UpgradeModal } from '@/components/ui/UpgradeModal'
import { ClassSelector } from '@/components/dashboard/ClassSelector'
import { generateWorksheetPDF } from '@/lib/pdf'
import { formatDate } from '@/lib/utils'
import { FileText, Zap, Download, Save, Copy, CheckSquare, ChevronDown } from 'lucide-react'
import toast from 'react-hot-toast'

const QUESTION_COUNTS = [5, 10, 15, 20]

export default function WorksheetBuilderPage() {
  const supabase = createClient()
  const [teacherName, setTeacherName] = useState('Teacher')

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) return
      supabase.from('users').select('full_name').eq('id', session.user.id).single()
        .then(({ data }) => { if (data?.full_name) setTeacherName(data.full_name) })
    })
  }, [])

  const [form, setForm] = useState<WorksheetFormData>({
    exerciseTypes: ['Gap fill'],
    topic: '',
    level: 'B1',
    questionCount: 10,
    includeAnswerKey: true,
  })
  const [classContext, setClassContext] = useState<ClassContext | null>(null)
  const [loading, setLoading] = useState(false)
  const [worksheet, setWorksheet] = useState<WorksheetContent | null>(null)
  const [showUpgrade, setShowUpgrade] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const handleClassSelected = (profile: ClassProfile | null) => {
    if (profile) {
      setForm(f => ({ ...f, level: profile.cefr_level }))
      setClassContext({
        className: profile.class_name,
        cefrLevel: profile.cefr_level,
        studentAgeGroup: profile.student_age_group,
        studentNationality: profile.student_nationality,
        courseType: profile.course_type,
        weakAreas: profile.weak_areas,
        focusSkills: profile.focus_skills,
        additionalNotes: profile.additional_notes ?? undefined,
      })
    } else {
      setClassContext(null)
    }
  }

  const toggleExerciseType = (type: string) => {
    setForm(f => ({
      ...f,
      exerciseTypes: f.exerciseTypes.includes(type)
        ? f.exerciseTypes.filter(t => t !== type)
        : [...f.exerciseTypes, type],
    }))
  }

  const prepareWorksheet = (ws: WorksheetContent): WorksheetContent => ({
    ...ws,
    exercises: (Array.isArray(ws.exercises) ? ws.exercises : []).map(ex => {
      if (!ex.matchingPairs || ex.matchingPairs.length === 0) return ex
      const len = ex.matchingPairs.length
      const positions = Array.from({ length: len }, (_, i) => i)
      for (let i = len - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[positions[i], positions[j]] = [positions[j], positions[i]]
      }
      const shuffledRight = positions.map((origIdx, pos) => ({
        letter: String.fromCharCode(65 + pos),
        definition: ex.matchingPairs![origIdx].definition,
        origIdx,
      }))
      const compactAnswerKey = ex.matchingPairs.map((_, i) => {
        const entry = shuffledRight.find(r => r.origIdx === i)!
        return `${i + 1}–${entry.letter}`
      }).join('   ')
      return { ...ex, shuffledRight, compactAnswerKey }
    }),
  })

  const generate = async () => {
    if (!form.topic.trim()) { setErrors({ topic: 'Please enter a topic' }); return }
    if (form.exerciseTypes.length === 0) { setErrors({ exerciseTypes: 'Select at least one exercise type' }); return }
    setErrors({})
    setLoading(true)
    try {
      const res = await fetch('/api/generate-worksheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, classContext }),
      })
      const data = await res.json()
      if (res.status === 402) { setShowUpgrade(true); return }
      if (!res.ok) { toast.error(data.error || 'Generation failed. Please try again.'); return }
      if (!data?.title || !Array.isArray(data.exercises) || data.exercises.length === 0) {
        toast.error('The worksheet came back empty. Please try again.')
        return
      }
      setWorksheet(prepareWorksheet(data))
    } catch {
      toast.error('Something went wrong. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const handleSave = async () => {
    if (!worksheet) return
    setSaving(true)
    try {
      const res = await fetch('/api/save-worksheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: worksheet.title, content: worksheet }),
      })
      if (res.status === 403) { toast.error('Saving requires a Pro subscription.'); return }
      if (!res.ok) { toast.error('Failed to save.'); return }
      toast.success('Worksheet saved!')
    } catch {
      toast.error('Failed to save worksheet.')
    } finally {
      setSaving(false)
    }
  }

  const handleDownload = async () => {
    if (!worksheet) return
    try {
      await generateWorksheetPDF(worksheet, formatDate(new Date().toISOString()), teacherName)
      toast.success('PDF downloaded!')
    } catch {
      toast.error('PDF generation failed.')
    }
  }

  return (
    <div className="relative isolate max-w-5xl mx-auto space-y-6">
      {/* Background decorations */}
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-pattern" style={{ zIndex: -1 }} />
      <div aria-hidden style={{ position:'absolute',width:350,height:350,top:-80,right:-80,borderRadius:'50%',filter:'blur(80px)',background:'radial-gradient(ellipse,#FFE5D9,#FECDA6)',opacity:0.16,pointerEvents:'none',zIndex:-1,animation:'blobFloat 8s ease-in-out 0s infinite alternate' }} />
      <div aria-hidden style={{ position:'absolute',width:280,height:280,bottom:60,left:-60,borderRadius:'50%',filter:'blur(80px)',background:'radial-gradient(ellipse,#D4E8D0,#A7C4A0)',opacity:0.15,pointerEvents:'none',zIndex:-1,animation:'blobFloat 8s ease-in-out 3s infinite alternate' }} />
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-blue-600/15 border border-blue-600/30 rounded-xl flex items-center justify-center">
            <FileText className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[#2D2D2D]">Worksheet Builder</h1>
            <p className="text-sm text-[#6B6860]">Custom exercises with answer keys at any level</p>
          </div>
        </div>
        <ClassSelector onClassSelected={handleClassSelected} />
      </div>

      {classContext && (
        <div className="bg-teal-50 border border-teal-200 rounded-xl px-4 py-3 text-sm text-teal-700 font-medium">
          Using class profile: <strong>{classContext.className}</strong> — {classContext.cefrLevel}, {classContext.courseType}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Form */}
        <div className="lg:col-span-2">
          <div className="glass-card p-6 space-y-5 sticky top-6">
            <h2 className="text-sm font-semibold text-[#6B6860] uppercase tracking-wider">Worksheet Settings</h2>

            {/* Exercise Types */}
            <div>
              <label className="block text-sm font-medium text-[#6B6860] mb-2">Exercise Types</label>
              <div className="grid grid-cols-2 gap-1.5">
                {EXERCISE_TYPES.map(t => (
                  <button
                    key={t.value}
                    onClick={() => toggleExerciseType(t.value)}
                    className={`flex items-center gap-2 text-xs px-3 py-2.5 rounded-xl border transition-all text-left ${form.exerciseTypes.includes(t.value) ? 'border-blue-500 bg-blue-500/10 text-blue-700' : 'border-[#E8E4DE] text-[#6B6860] hover:border-[#D4D0CA]'}`}
                  >
                    <CheckSquare className={`w-3.5 h-3.5 flex-shrink-0 ${form.exerciseTypes.includes(t.value) ? 'text-blue-600' : 'text-[#8C8880]'}`} />
                    {t.label}
                  </button>
                ))}
              </div>
              {errors.exerciseTypes && <p className="text-red-500 text-xs mt-1">{errors.exerciseTypes}</p>}
            </div>

            {/* Topic */}
            <div>
              <label className="block text-sm font-medium text-[#6B6860] mb-2">Topic <span className="text-red-400">*</span></label>
              <input
                type="text"
                value={form.topic}
                onChange={e => { setForm(f => ({ ...f, topic: e.target.value })); setErrors({}) }}
                placeholder="e.g. Past Simple, Adjectives, Shopping"
                className={`w-full bg-[#F7F6F2] border rounded-xl px-4 py-2.5 text-sm text-[#2D2D2D] placeholder-[#8C8880] focus:outline-none focus:ring-1 ${errors.topic ? 'border-red-500 focus:ring-red-500' : 'border-[#E8E4DE] focus:border-teal-500 focus:ring-teal-500'}`}
              />
              {errors.topic && <p className="text-red-500 text-xs mt-1">{errors.topic}</p>}
            </div>

            {/* Level */}
            <div>
              <label className="block text-sm font-medium text-[#6B6860] mb-2">Level</label>
              <div className="relative">
                <select
                  value={form.level}
                  onChange={e => setForm(f => ({ ...f, level: e.target.value }))}
                  className="w-full appearance-none bg-[#F7F6F2] border border-[#E8E4DE] rounded-xl px-4 py-2.5 text-sm text-[#2D2D2D] focus:outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500 pr-9"
                >
                  {STUDENT_LEVELS.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
                </select>
                <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8C8880] pointer-events-none" />
              </div>
            </div>

            {/* Question count */}
            <div>
              <label className="block text-sm font-medium text-[#6B6860] mb-2">Number of Questions</label>
              <div className="grid grid-cols-4 gap-1.5">
                {QUESTION_COUNTS.map(n => (
                  <button
                    key={n}
                    onClick={() => setForm(f => ({ ...f, questionCount: n }))}
                    className={`py-2 rounded-lg text-xs font-semibold transition-all ${form.questionCount === n ? 'bg-teal-600 text-white' : 'bg-[#F7F6F2] border border-[#E8E4DE] text-[#6B6860] hover:border-[#D4D0CA]'}`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            {/* Answer key toggle */}
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-[#6B6860]">Include Answer Key</label>
              <button
                onClick={() => setForm(f => ({ ...f, includeAnswerKey: !f.includeAnswerKey }))}
                className={`relative inline-flex w-10 h-6 rounded-full transition-colors ${form.includeAnswerKey ? 'bg-teal-600' : 'bg-[#E8E4DE]'}`}
              >
                <span className={`inline-block w-4 h-4 bg-white rounded-full shadow transition-transform mt-1 ${form.includeAnswerKey ? 'translate-x-5' : 'translate-x-1'}`} />
              </button>
            </div>

            <button
              onClick={generate}
              disabled={loading}
              className="btn-primary w-full flex items-center justify-center gap-2 py-3.5 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? (
                <><svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>Generating...</>
              ) : <><Zap className="w-4 h-4" />Generate Worksheet</>}
            </button>
          </div>
        </div>

        {/* Output */}
        <div className="lg:col-span-3">
          {loading ? (
            <div className="glass-card min-h-[500px] flex items-center justify-center">
              <ThinkingLoader />
            </div>
          ) : worksheet ? (
            <div className="space-y-4">
              {/* Worksheet preview */}
              <div className="bg-white text-[#2D2D2D] rounded-2xl p-8 shadow-xl">
                <div className="border-b-2 border-[#2D2D2D] pb-4 mb-6">
                  <h2 className="text-2xl font-bold">{worksheet.title}</h2>
                  <div className="flex items-center gap-4 mt-2 text-sm text-[#6B6860]">
                    <span>Level: {worksheet.level}</span>
                    <span>•</span>
                    <span>Topic: {worksheet.topic}</span>
                  </div>
                </div>
                <div className="flex gap-16 mb-6 text-sm">
                  <div>Name: <span className="inline-block w-40 border-b border-[#C4C0BA] ml-2">&nbsp;</span></div>
                  <div>Date: <span className="inline-block w-32 border-b border-[#C4C0BA] ml-2">&nbsp;</span></div>
                </div>
                <div className="space-y-8">
                  {worksheet.exercises.map((ex, i) => (
                    <div key={i}>
                      <div className="bg-[#F0EEE9] rounded-lg px-4 py-2 mb-3">
                        <span className="font-bold">Exercise {i + 1}: {ex.type}</span>
                      </div>
                      <p className="text-sm text-[#4A473E] mb-3 italic">{ex.instructions}</p>
                      {ex.matchingPairs && ex.matchingPairs.length > 0 && ex.shuffledRight ? (
                        <>
                          <div className="grid grid-cols-2 gap-x-6">
                            <div className="space-y-2">
                              {ex.matchingPairs.map((pair, j) => (
                                <div key={j} className="text-sm flex items-start gap-2">
                                  <span className="font-medium w-5 flex-shrink-0 text-right">{j + 1}.</span>
                                  <span>{pair.word}</span>
                                </div>
                              ))}
                            </div>
                            <div className="space-y-2 border-l border-[#E8E4DE] pl-4">
                              {ex.shuffledRight.map((item, j) => (
                                <div key={j} className="text-sm flex items-start gap-2">
                                  <span className="font-medium w-5 flex-shrink-0 text-right">{item.letter}.</span>
                                  <span className="text-[#4A473E]">{item.definition}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                          {form.includeAnswerKey && ex.compactAnswerKey && (
                            <div className="mt-4 pt-3 border-t border-dashed border-[#D4D0CA]">
                              <div className="text-xs font-semibold text-[#6B6860] mb-1">ANSWER KEY</div>
                              <div className="text-xs text-[#4A473E]">{ex.compactAnswerKey}</div>
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          {ex.passage && (
                            <div className="bg-[#F7F6F2] border border-[#E8E4DE] rounded-lg p-4 mb-4 text-sm text-[#4A473E] leading-relaxed">
                              {ex.passage}
                            </div>
                          )}
                          <div className="space-y-3">
                            {(ex.items ?? []).map((item, j) => (
                              <div key={j} className="text-sm">
                                <span className="font-medium">{j + 1}.</span> {item}
                              </div>
                            ))}
                          </div>
                          {ex.answerKey && ex.answerKey.length > 0 && form.includeAnswerKey && (
                            <div className="mt-4 pt-3 border-t border-dashed border-[#D4D0CA]">
                              <div className="text-xs font-semibold text-[#6B6860] mb-1">ANSWER KEY</div>
                              <div className="text-xs text-[#4A473E]">
                                {ex.answerKey.map((a, j) => `${j + 1}. ${a}`).join('  |  ')}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
                <div className="mt-8 pt-4 border-t border-[#E8E4DE] flex justify-between text-xs text-[#8C8880]">
                  <span>Tyoutor Pro Worksheet</span>
                  <span>{worksheet.level} · {worksheet.topic}</span>
                </div>
              </div>

              {/* Actions */}
              <div className="glass-card p-4 flex flex-wrap gap-3">
                <button onClick={handleSave} disabled={saving} className="flex items-center gap-2 text-sm font-semibold px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white transition-all">
                  <Save className="w-4 h-4" />
                  {saving ? 'Saving...' : 'Save'}
                </button>
                <button onClick={handleDownload} className="flex items-center gap-2 text-sm font-medium px-4 py-2.5 rounded-xl border border-[#E8E4DE] hover:border-teal-500 text-[#4A473E] hover:text-teal-600 transition-all">
                  <Download className="w-4 h-4" />
                  Download PDF
                </button>
                <button onClick={() => window.print()} className="flex items-center gap-2 text-sm font-medium px-4 py-2.5 rounded-xl border border-[#E8E4DE] hover:border-teal-500 text-[#4A473E] hover:text-teal-600 transition-all">
                  <Copy className="w-4 h-4" />
                  Print View
                </button>
              </div>
            </div>
          ) : (
            <div className="glass-card min-h-[400px] flex flex-col items-center justify-center text-center p-8">
              <div className="w-16 h-16 bg-blue-600/10 rounded-2xl flex items-center justify-center mb-4">
                <FileText className="w-8 h-8 text-blue-600/50" />
              </div>
              <h3 className="text-lg font-semibold text-[#2D2D2D] mb-2">Your worksheet will appear here</h3>
              <p className="text-sm text-[#6B6860] max-w-xs">Select exercise types, enter a topic, and click Generate Worksheet. Your custom materials will be print-ready in seconds.</p>
            </div>
          )}
        </div>
      </div>

      <UpgradeModal isOpen={showUpgrade} onClose={() => setShowUpgrade(false)} toolName="Worksheet Builder" limit={5} />
    </div>
  )
}
