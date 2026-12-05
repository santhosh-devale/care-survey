import { useCallback, useEffect, useMemo, useState } from 'react'
import { GROUP_STYLE, PARTS, type FollowUp } from './data'
import { INDIAN_STATES_AND_UTS } from './locations'
import { newKey, QUESTION_COLUMNS, type QuestionRow, type SessionRow, type SessionStatus } from './sessionData'
import { supabase } from './supabase'
import { describeError } from './sync'
import { btnGhost, btnPrimary, Card, inputCls } from './ui'

const SESSION_COLUMNS = 'id, name, description, status, state, questions_locked, started_at, ended_at, created_at'

const STATUS_STYLE: Record<SessionStatus, { label: string; chip: string }> = {
  draft: { label: 'Not started', chip: 'bg-slate-100 text-slate-700' },
  running: { label: 'Running', chip: 'bg-emerald-100 text-emerald-800' },
  ended: { label: 'Ended', chip: 'bg-rose-100 text-rose-800' },
}

const smallBtn =
  'rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40'

interface UserRow {
  user_id: string
  email: string
  can_submit_surveys: boolean
  states: string[] | null
}

const StateChip = ({ state }: { state: string | null }) => (
  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${state ? 'bg-sky-100 text-sky-800' : 'bg-violet-100 text-violet-800'}`}>
    {state ?? 'All India'}
  </span>
)

interface MemberRow {
  session_id: string
  user_id: string
}

/** The question being edited. Sub-question options are kept as typed text until saved. */
interface QuestionDraft {
  id: string | null
  grp: string
  title: string
  covers: string
  conditional: boolean
  followUps: { id: string; question: string; label: string; options: string }[]
}

const blankDraft = (): QuestionDraft => ({ id: null, grp: '', title: '', covers: '', conditional: false, followUps: [] })

function toDraft(q: QuestionRow): QuestionDraft {
  return {
    id: q.id,
    grp: q.grp,
    title: q.title,
    covers: (q.covers ?? []).join('\n'),
    conditional: q.conditional,
    followUps: (q.follow_ups ?? []).map((f) => ({ id: f.id, question: f.question, label: f.label, options: f.options.join(', ') })),
  }
}

/** The original ten CARE form parts, as rows for a new session. */
function defaultQuestions(sessionId: string) {
  return PARTS.map((p, index) => ({
    session_id: sessionId,
    key: p.id,
    position: index + 1,
    grp: p.group,
    title: p.title,
    covers: p.covers,
    conditional: !!p.conditional,
    follow_ups: p.followUps ?? [],
  }))
}

export default function SessionAdmin({
  onBack,
  myStates,
}: {
  onBack: () => void
  /** The signed-in admin's states; empty for a super admin. */
  myStates: string[]
}) {
  const isSuper = myStates.length === 0
  /** Super admins manage every session; a state admin manages only their own state's sessions. */
  const canManage = (session: SessionRow) => isSuper || (!!session.state && myStates.includes(session.state))
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [members, setMembers] = useState<MemberRow[]>([])
  const [users, setUsers] = useState<UserRow[]>([])
  const [callCounts, setCallCounts] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [questions, setQuestions] = useState<QuestionRow[]>([])
  const [answerCounts, setAnswerCounts] = useState<Record<string, number>>({})
  const [editing, setEditing] = useState<QuestionDraft | null>(null)
  const [memberDraft, setMemberDraft] = useState<Set<string>>(new Set())
  const [info, setInfo] = useState({ name: '', description: '' })

  const [newName, setNewName] = useState('')
  const [newDescription, setNewDescription] = useState('')
  const [copyFrom, setCopyFrom] = useState('default')
  const [newState, setNewState] = useState(isSuper ? '' : myStates[0] ?? '')

  const selected = sessions.find((s) => s.id === selectedId) ?? null
  const manageable = !!selected && canManage(selected)
  const locked = !!selected?.questions_locked || !manageable

  const report = (e: unknown) => setError(describeError(e))

  const loadAll = useCallback(async () => {
    if (!supabase) return
    const [sessionRes, memberRes, userRes, countRes] = await Promise.all([
      supabase.from('survey_sessions').select(SESSION_COLUMNS).order('created_at', { ascending: false }),
      supabase.from('session_members').select('session_id, user_id'),
      supabase.from('user_permissions').select('user_id, email, can_submit_surveys, states').order('email'),
      supabase.rpc('session_counts'),
    ])
    const failed = sessionRes.error ?? memberRes.error ?? userRes.error ?? countRes.error
    if (failed) {
      setError(describeError(failed))
    } else {
      setError('')
      setSessions((sessionRes.data ?? []) as SessionRow[])
      setMembers((memberRes.data ?? []) as MemberRow[])
      setUsers((userRes.data ?? []) as UserRow[])
      setCallCounts(Object.fromEntries(((countRes.data ?? []) as { session_id: string; calls: number }[]).map((r) => [r.session_id, r.calls])))
    }
    setLoading(false)
  }, [])

  const loadQuestions = useCallback(async (sessionId: string) => {
    if (!supabase) return
    const [questionRes, countRes] = await Promise.all([
      supabase.from('session_questions').select(QUESTION_COLUMNS).eq('session_id', sessionId).order('position'),
      supabase.rpc('session_question_counts', { p_session: sessionId }),
    ])
    const failed = questionRes.error ?? countRes.error
    if (failed) {
      setError(describeError(failed))
      return
    }
    setQuestions((questionRes.data ?? []) as unknown as QuestionRow[])
    setAnswerCounts(Object.fromEntries(((countRes.data ?? []) as { key: string; answers: number }[]).map((r) => [r.key, r.answers])))
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (selectedId) void loadQuestions(selectedId)
  }, [selectedId, loadQuestions])

  const openSession = (session: SessionRow) => {
    setSelectedId(session.id)
    setQuestions([])
    setAnswerCounts({})
    setEditing(null)
    setInfo({ name: session.name, description: session.description ?? '' })
    setMemberDraft(new Set(members.filter((m) => m.session_id === session.id).map((m) => m.user_id)))
    setMessage('')
    setError('')
  }

  /** Runs one admin action with a busy flag, an error message on failure, and a reload afterwards. */
  const run = async (action: () => Promise<string | void>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const done = await action()
      if (done) setMessage(done)
      await loadAll()
      if (selectedId) await loadQuestions(selectedId)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }

  const must = <T,>(res: { data: T; error: unknown }): T => {
    if (res.error) throw res.error
    return res.data
  }

  /* ---------- sessions ---------- */

  const createSession = () =>
    run(async () => {
      if (!supabase) return
      const created = must(
        await supabase
          .from('survey_sessions')
          .insert({ name: newName.trim(), description: newDescription.trim() || null, state: newState || null })
          .select(SESSION_COLUMNS)
          .single(),
      ) as SessionRow
      let rows: Record<string, unknown>[] = []
      if (copyFrom === 'default') {
        rows = defaultQuestions(created.id)
      } else if (copyFrom !== 'blank') {
        const source = must(
          await supabase.from('session_questions').select(QUESTION_COLUMNS).eq('session_id', copyFrom).eq('hidden', false).order('position'),
        ) as unknown as QuestionRow[]
        rows = source.map((q, index) => ({
          session_id: created.id,
          key: q.key,
          position: index + 1,
          grp: q.grp,
          title: q.title,
          covers: q.covers,
          conditional: q.conditional,
          follow_ups: q.follow_ups,
        }))
      }
      if (rows.length) must(await supabase.from('session_questions').insert(rows))
      setNewName('')
      setNewDescription('')
      setCopyFrom('default')
      openSession(created)
      return `Session "${created.name}" created with ${rows.length} question(s). Assign users, then start it.`
    })

  const saveInfo = () =>
    run(async () => {
      if (!supabase || !selected) return
      must(
        await supabase
          .from('survey_sessions')
          .update({ name: info.name.trim(), description: info.description.trim() || null })
          .eq('id', selected.id),
      )
      return 'Session details saved.'
    })

  const setStatus = (status: SessionStatus) =>
    run(async () => {
      if (!supabase || !selected) return
      if (status === 'running') {
        if (!questions.some((q) => !q.hidden)) throw new Error('Add at least one question before starting the session')
        if (memberDraft.size === 0 && !window.confirm('No users are assigned yet, so only admins can submit. Start anyway?')) return
      }
      if (status === 'ended' && !window.confirm(`End "${selected.name}"? Users will no longer be able to submit surveys in it. You can reopen it later.`)) return
      const now = new Date().toISOString()
      must(
        await supabase
          .from('survey_sessions')
          .update({
            status,
            ...(status === 'running' ? { started_at: selected.started_at ?? now, ended_at: null } : {}),
            ...(status === 'ended' ? { ended_at: now } : {}),
          })
          .eq('id', selected.id),
      )
      return status === 'running' ? 'Session is running. Assigned users can now submit surveys.' : 'Session ended.'
    })

  const toggleLock = () =>
    run(async () => {
      if (!supabase || !selected) return
      must(await supabase.from('survey_sessions').update({ questions_locked: !selected.questions_locked }).eq('id', selected.id))
      setEditing(null)
      return selected.questions_locked ? 'Questions unlocked. You can edit them again.' : 'Questions locked. Nobody can change them until you unlock.'
    })

  const deleteSession = () => {
    if (!selected) return
    const calls = callCounts[selected.id] ?? 0
    const typed = window.prompt(
      `This permanently deletes "${selected.name}", its questions${calls ? ` and all ${calls} submitted survey(s)` : ''}. This cannot be undone.\n\nType the session name to confirm:`,
    )
    if (typed === null) return
    if (typed.trim() !== selected.name.trim()) {
      setError('The name did not match, so nothing was deleted.')
      return
    }
    void run(async () => {
      if (!supabase) return
      must(await supabase.from('survey_sessions').delete().eq('id', selected.id))
      setSelectedId(null)
      return `Session "${selected.name}" deleted.`
    })
  }

  /* ---------- members ---------- */

  const submitters = users.filter(
    (u) => u.can_submit_surveys && (!selected?.state || !u.states?.length || u.states.includes(selected.state)),
  )
  const savedMembers = useMemo(
    () => new Set(members.filter((m) => m.session_id === selectedId).map((m) => m.user_id)),
    [members, selectedId],
  )
  const membersChanged = savedMembers.size !== memberDraft.size || [...memberDraft].some((id) => !savedMembers.has(id))

  const saveMembers = () =>
    run(async () => {
      if (!supabase || !selected) return
      const add = [...memberDraft].filter((id) => !savedMembers.has(id))
      const remove = [...savedMembers].filter((id) => !memberDraft.has(id))
      if (add.length) must(await supabase.from('session_members').insert(add.map((user_id) => ({ session_id: selected.id, user_id }))))
      if (remove.length) must(await supabase.from('session_members').delete().eq('session_id', selected.id).in('user_id', remove))
      return `Assigned users saved (${memberDraft.size} assigned).`
    })

  /* ---------- questions ---------- */

  const groups = useMemo(() => Array.from(new Set([...questions.map((q) => q.grp), ...Object.keys(GROUP_STYLE)].filter(Boolean))).sort(), [questions])

  const saveQuestion = () =>
    run(async () => {
      if (!supabase || !selected || !editing) return
      const title = editing.title.trim()
      if (!title) throw new Error('Enter the question title')
      const followUps: FollowUp[] = editing.followUps.map((f) => ({
        id: f.id,
        question: f.question.trim(),
        label: f.label.trim() || f.question.trim(),
        options: f.options.split(',').map((o) => o.trim()).filter(Boolean),
      }))
      const bad = followUps.find((f) => !f.question || f.options.length < 2)
      if (bad) throw new Error('Each sub-question needs the question text and at least two options, separated by commas')
      const fields = {
        grp: editing.grp.trim(),
        title,
        covers: editing.covers.split('\n').map((c) => c.trim()).filter(Boolean),
        conditional: editing.conditional,
        follow_ups: followUps,
        updated_at: new Date().toISOString(),
      }
      if (editing.id) {
        must(await supabase.from('session_questions').update(fields).eq('id', editing.id))
      } else {
        const position = Math.max(0, ...questions.map((q) => q.position)) + 1
        must(await supabase.from('session_questions').insert({ ...fields, session_id: selected.id, key: newKey('q'), position }))
      }
      setEditing(null)
      return editing.id ? 'Question saved.' : 'Question added.'
    })

  const move = (index: number, by: -1 | 1) =>
    run(async () => {
      if (!supabase) return
      const order = [...questions]
      const [item] = order.splice(index, 1)
      order.splice(index + by, 0, item)
      const changes = order.map((q, i) => ({ q, position: i + 1 })).filter(({ q, position }) => q.position !== position)
      for (const { q, position } of changes) {
        must(await supabase.from('session_questions').update({ position }).eq('id', q.id))
      }
    })

  const setHidden = (q: QuestionRow, hidden: boolean) =>
    run(async () => {
      if (!supabase) return
      must(await supabase.from('session_questions').update({ hidden }).eq('id', q.id))
      return hidden
        ? `"${q.title}" hidden. It is no longer asked or counted; its old answers are kept.`
        : `"${q.title}" is shown again.`
    })

  const deleteQuestion = (q: QuestionRow) => {
    const n = answerCounts[q.key] ?? 0
    const text = n
      ? `Permanently delete "${q.title}" and the ${n} answer(s) already given to it? Survey scores in this session will be recalculated. This cannot be undone.\n\nTo remove it but keep the answers, choose Cancel and use Hide instead.`
      : `Delete "${q.title}"?`
    if (!window.confirm(text)) return
    void run(async () => {
      if (!supabase) return
      must(await supabase.rpc('delete_session_question', { p_question: q.id }))
      if (editing?.id === q.id) setEditing(null)
      return `"${q.title}" deleted${n ? ` with ${n} answer(s)` : ''}.`
    })
  }

  /* ---------- render ---------- */

  const header = (
    <header className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white/95 px-4 py-3.5 backdrop-blur sm:px-6 lg:px-10">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => (selected ? setSelectedId(null) : onBack())}
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 text-slate-600 transition hover:bg-slate-50"
          aria-label={selected ? 'Back to all sessions' : 'Back to home'}
        >
          ←
        </button>
        <div>
          <p className="text-sm font-bold text-slate-900">CARE Forms</p>
          <p className="text-xs text-slate-500">Survey sessions</p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => void run(async () => undefined)}
        disabled={busy || loading}
        className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-emerald-200 hover:text-emerald-800 disabled:opacity-50"
      >
        {busy ? 'Working…' : 'Refresh'}
      </button>
    </header>
  )

  const notices = (
    <>
      {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
    </>
  )

  if (!selected) {
    return (
      <>
        {header}
        <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:gap-8 lg:px-10 lg:py-9">
          <div>
            <p className="text-sm font-semibold text-emerald-800">Administration</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Survey sessions</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
              Create a session, write its questions, assign users, then start it. Only assigned users can submit surveys, and only while the session is running.
            </p>
          </div>
          {notices}

          <Card className="p-5! sm:p-6!">
            <h2 className="text-base font-semibold text-slate-900">Create a session</h2>
            <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_1fr_1fr_1fr_auto] lg:items-end">
              <label className="block text-sm font-medium text-slate-700">
                Session name
                <input className={`${inputCls} mt-1.5`} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. December 2026 follow-up" />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Description (optional)
                <input className={`${inputCls} mt-1.5`} value={newDescription} onChange={(e) => setNewDescription(e.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Session for
                <select className={`${inputCls} mt-1.5`} value={newState} onChange={(e) => setNewState(e.target.value)}>
                  {isSuper && <option value="">All India (every state)</option>}
                  {(isSuper ? INDIAN_STATES_AND_UTS : myStates).map((state) => <option key={state} value={state}>{state} only</option>)}
                </select>
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Start with questions from
                <select className={`${inputCls} mt-1.5`} value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                  <option value="default">The original 10 CARE form parts</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>Copy of “{s.name}”</option>
                  ))}
                  <option value="blank">No questions (blank)</option>
                </select>
              </label>
              <button type="button" className={btnPrimary} disabled={!newName.trim() || busy || (!isSuper && !newState)} onClick={() => void createSession()}>
                Create session
              </button>
            </div>
          </Card>

          <section>
            <h2 className="mb-3 text-base font-bold text-slate-900">All sessions</h2>
            {loading ? (
              <p className="py-8 text-center text-sm text-slate-500">Loading sessions…</p>
            ) : sessions.length === 0 ? (
              <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
                No sessions yet. If you expected your existing surveys here, run the updated supabase/schema.sql in Supabase first.
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {sessions.map((s) => {
                  const memberCount = members.filter((m) => m.session_id === s.id).length
                  return (
                    <Card key={s.id} className="flex flex-col gap-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">{s.name}</p>
                          {s.description && <p className="mt-0.5 truncate text-xs text-slate-500">{s.description}</p>}
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          <StateChip state={s.state} />
                          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLE[s.status].chip}`}>{STATUS_STYLE[s.status].label}</span>
                        </div>
                      </div>
                      <p className="text-xs text-slate-600">
                        {callCounts[s.id] ?? 0} survey(s) · {memberCount} assigned user(s)
                        {s.questions_locked ? ' · questions locked' : ''}
                        {s.started_at ? ` · started ${new Date(s.started_at).toLocaleDateString('en-IN')}` : ''}
                        {s.status === 'ended' && s.ended_at ? ` · ended ${new Date(s.ended_at).toLocaleDateString('en-IN')}` : ''}
                      </p>
                      <button type="button" className={btnGhost + ' py-2.5! text-sm!'} onClick={() => openSession(s)}>
                        Manage session →
                      </button>
                    </Card>
                  )
                })}
              </div>
            )}
          </section>
        </main>
      </>
    )
  }

  const visibleCount = questions.filter((q) => !q.hidden).length
  let number = 0

  return (
    <>
      {header}
      <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:px-10 lg:py-9">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <button type="button" className="text-sm font-semibold text-emerald-800 hover:text-emerald-950" onClick={() => setSelectedId(null)}>
              ← All sessions
            </button>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">{selected.name}</h1>
              <StateChip state={selected.state} />
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLE[selected.status].chip}`}>{STATUS_STYLE[selected.status].label}</span>
            </div>
            <p className="mt-1 text-sm text-slate-600">
              {callCounts[selected.id] ?? 0} survey(s) submitted · {visibleCount} question(s) asked
            </p>
          </div>
          {manageable && <div className="flex flex-wrap gap-2">
            {selected.status === 'draft' && (
              <button type="button" className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50" disabled={busy} onClick={() => void setStatus('running')}>
                ▶ Start session
              </button>
            )}
            {selected.status === 'running' && (
              <button type="button" className="rounded-xl bg-rose-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-50" disabled={busy} onClick={() => void setStatus('ended')}>
                ■ End session
              </button>
            )}
            {selected.status === 'ended' && (
              <button type="button" className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50" disabled={busy} onClick={() => void setStatus('running')}>
                ↻ Reopen session
              </button>
            )}
            <button type="button" className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50" disabled={busy} onClick={() => void toggleLock()}>
              {locked ? '🔓 Unlock questions' : '🔒 Lock questions'}
            </button>
            <button type="button" className="rounded-xl border border-rose-200 bg-white px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50" disabled={busy} onClick={deleteSession}>
              Delete session
            </button>
          </div>}
        </div>
        {notices}
        {!manageable && (
          <p className="rounded-xl bg-violet-50 p-3 text-sm text-violet-900">
            This is an All-India session managed by the super admin. You can assign users of your state(s) to it; questions, status and details are read-only.
          </p>
        )}

        <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
          {/* ---------- questions ---------- */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">Questions</h2>
                <p className="text-xs text-slate-500">Each question is answered Yes or No. No asks for a reason (R1–R8); Yes can ask sub-questions.</p>
              </div>
              <button type="button" className={smallBtn + ' px-3! py-2! text-sm!'} disabled={busy || locked || !!editing} onClick={() => setEditing(blankDraft())}>
                + Add question
              </button>
            </div>
            {locked && manageable && (
              <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Questions are locked. Unlock them to add, edit, reorder, hide or delete.</p>
            )}

            {editing && !editing.id && <QuestionEditor draft={editing} groups={groups} busy={busy} onChange={setEditing} onSave={() => void saveQuestion()} onCancel={() => setEditing(null)} />}

            {questions.length === 0 && !editing && <p className="rounded-xl bg-slate-100 p-4 text-sm text-slate-600">No questions yet. Add the first one.</p>}

            {questions.map((q, index) => {
              if (!q.hidden) number++
              const answers = answerCounts[q.key] ?? 0
              if (editing?.id === q.id) {
                return <QuestionEditor key={q.id} draft={editing} groups={groups} busy={busy} onChange={setEditing} onSave={() => void saveQuestion()} onCancel={() => setEditing(null)} />
              }
              return (
                <Card key={q.id} className={`p-4! ${q.hidden ? 'bg-slate-50 opacity-70' : ''}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {q.grp && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${GROUP_STYLE[q.grp] ?? 'bg-slate-100 text-slate-700'}`}>{q.grp}</span>}
                        {q.hidden && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">Hidden</span>}
                        {q.conditional && <span className="text-[11px] text-slate-500">Only some patients</span>}
                      </div>
                      <p className="mt-1.5 font-semibold text-slate-900">
                        {!q.hidden && <span className="text-slate-400">{number}</span>} {q.title}
                      </p>
                      {q.covers?.length > 0 && <p className="mt-0.5 text-xs text-slate-500">{q.covers.join(' · ')}</p>}
                      {q.follow_ups?.length > 0 && (
                        <p className="mt-1 text-xs text-slate-600">If Yes: {q.follow_ups.map((f) => f.label).join(', ')}</p>
                      )}
                      <p className="mt-1 text-[11px] text-slate-400">{answers} answer(s) recorded</p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" className={smallBtn} disabled={busy || locked || index === 0} onClick={() => void move(index, -1)} aria-label="Move up">↑</button>
                      <button type="button" className={smallBtn} disabled={busy || locked || index === questions.length - 1} onClick={() => void move(index, 1)} aria-label="Move down">↓</button>
                      <button type="button" className={smallBtn} disabled={busy || locked || !!editing} onClick={() => setEditing(toDraft(q))}>Edit</button>
                      <button type="button" className={smallBtn} disabled={busy || locked} onClick={() => void setHidden(q, !q.hidden)}>{q.hidden ? 'Show' : 'Hide'}</button>
                      <button type="button" className={smallBtn + ' text-rose-700!'} disabled={busy || locked} onClick={() => deleteQuestion(q)}>Delete</button>
                    </div>
                  </div>
                </Card>
              )
            })}
          </section>

          {/* ---------- details and users ---------- */}
          <div className="space-y-6">
            <Card className="space-y-3">
              <h2 className="text-base font-bold text-slate-900">Session details</h2>
              <label className="block text-sm font-medium text-slate-700">
                Name
                <input className={`${inputCls} mt-1.5`} value={info.name} onChange={(e) => setInfo({ ...info, name: e.target.value })} />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Description
                <textarea className={`${inputCls} mt-1.5`} rows={2} value={info.description} onChange={(e) => setInfo({ ...info, description: e.target.value })} />
              </label>
              <button
                type="button"
                className={btnGhost + ' py-2.5! text-sm!'}
                disabled={busy || !manageable || !info.name.trim() || (info.name === selected.name && info.description === (selected.description ?? ''))}
                onClick={() => void saveInfo()}
              >
                Save details
              </button>
            </Card>

            <Card className="space-y-3">
              <div className="flex items-end justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Assigned users</h2>
                  <p className="text-xs text-slate-500">{memberDraft.size} of {submitters.length} survey user(s)</p>
                </div>
                <div className="flex gap-2 text-xs font-semibold text-emerald-800">
                  <button type="button" onClick={() => setMemberDraft(new Set(submitters.map((u) => u.user_id)))}>All</button>
                  <button type="button" onClick={() => setMemberDraft(new Set())}>None</button>
                </div>
              </div>
              {submitters.length === 0 ? (
                <p className="text-sm text-slate-600">No users have the Submit surveys permission. Give it in Team access first.</p>
              ) : (
                <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {submitters.map((u) => (
                    <label key={u.user_id} className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-slate-300 accent-emerald-600"
                        checked={memberDraft.has(u.user_id)}
                        onChange={(e) => {
                          const next = new Set(memberDraft)
                          if (e.target.checked) next.add(u.user_id)
                          else next.delete(u.user_id)
                          setMemberDraft(next)
                        }}
                      />
                      <span className="truncate">{u.email}</span>
                    </label>
                  ))}
                </div>
              )}
              <button type="button" className={btnPrimary + ' py-2.5! text-sm!'} disabled={busy || !membersChanged} onClick={() => void saveMembers()}>
                Save assigned users
              </button>
              <p className="text-xs text-slate-500">
                {selected.state ? `Only users who work in ${selected.state} (or all states) are listed. ` : ''}
                Admins can submit in sessions they can see without being assigned.
              </p>
            </Card>
          </div>
        </div>
      </main>
    </>
  )
}

function QuestionEditor({
  draft,
  groups,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  draft: QuestionDraft
  groups: string[]
  busy: boolean
  onChange: (next: QuestionDraft) => void
  onSave: () => void
  onCancel: () => void
}) {
  const setFollowUp = (index: number, patch: Partial<QuestionDraft['followUps'][number]>) =>
    onChange({ ...draft, followUps: draft.followUps.map((f, i) => (i === index ? { ...f, ...patch } : f)) })

  return (
    <Card className="space-y-4 border-emerald-300 ring-2 ring-emerald-100">
      <h3 className="text-sm font-bold text-slate-900">{draft.id ? 'Edit question' : 'New question'}</h3>
      <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
        <label className="block text-sm font-medium text-slate-700">
          Group
          <input className={`${inputCls} mt-1.5`} list="session-question-groups" value={draft.grp} onChange={(e) => onChange({ ...draft, grp: e.target.value })} placeholder="e.g. Admission" />
          <datalist id="session-question-groups">
            {groups.map((g) => <option key={g} value={g} />)}
          </datalist>
        </label>
        <label className="block text-sm font-medium text-slate-700">
          Question title <span className="text-rose-500">*</span>
          <input className={`${inputCls} mt-1.5`} value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} placeholder="e.g. Bed Allocation" />
        </label>
      </div>
      <label className="block text-sm font-medium text-slate-700">
        What the caller checks (one per line)
        <textarea className={`${inputCls} mt-1.5`} rows={3} value={draft.covers} onChange={(e) => onChange({ ...draft, covers: e.target.value })} placeholder="Is a bed allocated to the patient in CARE?" />
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" className="h-4 w-4 rounded border-slate-300 accent-emerald-600" checked={draft.conditional} onChange={(e) => onChange({ ...draft, conditional: e.target.checked })} />
        Only some patients need this (callers are reminded they can answer No → R6 Not applicable)
      </label>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium text-slate-700">Sub-questions asked when the answer is Yes</p>
          <button
            type="button"
            className={smallBtn}
            onClick={() => onChange({ ...draft, followUps: [...draft.followUps, { id: newKey('f'), question: '', label: '', options: 'Yes, No' }] })}
          >
            + Add sub-question
          </button>
        </div>
        {draft.followUps.length === 0 && <p className="text-xs text-slate-500">None. Yes needs no further detail.</p>}
        {draft.followUps.map((f, index) => (
          <div key={f.id} className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-[2fr_1fr_1.5fr_auto] sm:items-end">
            <label className="block text-xs font-medium text-slate-600">
              Sub-question
              <input className={`${inputCls} mt-1 py-2! text-sm!`} value={f.question} onChange={(e) => setFollowUp(index, { question: e.target.value })} placeholder="How are patients registered?" />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Short label (reports)
              <input className={`${inputCls} mt-1 py-2! text-sm!`} value={f.label} onChange={(e) => setFollowUp(index, { label: e.target.value })} placeholder="Registration method" />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Options (comma separated)
              <input className={`${inputCls} mt-1 py-2! text-sm!`} value={f.options} onChange={(e) => setFollowUp(index, { options: e.target.value })} placeholder="ABHA, Manual, Both" />
            </label>
            <button type="button" className={smallBtn + ' text-rose-700!'} onClick={() => onChange({ ...draft, followUps: draft.followUps.filter((_, i) => i !== index) })}>
              Remove
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={smallBtn + ' px-4! py-2! text-sm!'} onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50" onClick={onSave} disabled={busy || !draft.title.trim()}>
          {busy ? 'Saving…' : 'Save question'}
        </button>
      </div>
    </Card>
  )
}
