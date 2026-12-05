import type { FollowUp, Part } from './data'
import { supabase } from './supabase'
import type { ActiveSession } from './types'

export type SessionStatus = 'draft' | 'running' | 'ended'

/** A row of public.survey_sessions (see supabase/schema.sql). */
export interface SessionRow {
  id: string
  name: string
  description: string | null
  status: SessionStatus
  /** null = All-India session */
  state: string | null
  questions_locked: boolean
  started_at: string | null
  ended_at: string | null
  created_at: string
}

/** A row of public.session_questions. */
export interface QuestionRow {
  id: string
  session_id: string
  key: string
  position: number
  grp: string
  title: string
  covers: string[]
  conditional: boolean
  follow_ups: FollowUp[]
  hidden: boolean
}

export const QUESTION_COLUMNS = 'id, session_id, key, position, grp, title, covers, conditional, follow_ups, hidden'

/** Turns a session's questions into the form parts the survey shows, numbered in order. Hidden ones are left out. */
export function toParts(questions: QuestionRow[]): Part[] {
  return [...questions]
    .filter((q) => !q.hidden)
    .sort((a, b) => a.position - b.position)
    .map((q, index) => ({
      id: q.key,
      num: String(index + 1),
      group: q.grp,
      title: q.title,
      covers: q.covers ?? [],
      conditional: q.conditional || undefined,
      followUps: q.follow_ups?.length ? q.follow_ups : undefined,
    }))
}

/**
 * Running sessions the signed-in user may submit surveys in: the ones they are assigned to,
 * or every running session for an admin.
 */
export async function fetchActiveSessions(userId: string, isAdmin: boolean): Promise<ActiveSession[]> {
  if (!supabase) return []
  const { data, error } = await supabase
    .from('survey_sessions')
    .select(`id, name, state, created_at, session_questions(${QUESTION_COLUMNS})`)
    .eq('status', 'running')
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message)

  let allowed: Set<string> | null = null
  if (!isAdmin) {
    const { data: members, error: memberError } = await supabase
      .from('session_members')
      .select('session_id')
      .eq('user_id', userId)
    if (memberError) throw new Error(memberError.message)
    allowed = new Set((members ?? []).map((row) => row.session_id as string))
  }

  return ((data ?? []) as unknown as (SessionRow & { session_questions: QuestionRow[] })[])
    .filter((row) => !allowed || allowed.has(row.id))
    .map((row) => ({ id: row.id, name: row.name, state: row.state, parts: toParts(row.session_questions ?? []) }))
    .filter((session) => session.parts.length > 0)
}

/** A short random id for new questions and sub-questions. */
export function newKey(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}
