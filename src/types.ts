import type { Part } from './data'

export type Filling = 'yes' | 'no'

export interface Answer {
  filling: Filling
  /** Reason code (R1 to R8). Only set when filling is "no". */
  reason?: string
  remarks?: string
  /** Answers to the part's sub-questions, keyed by FollowUp id. Only set when filling is "yes". */
  details?: Record<string, string>
}

export type Answers = Record<string, Answer>

export type CallerRole = 'FSM' | 'Hub Engg' | 'Other'

export interface Details {
  hospital: string
  state: string
  district: string
  taluk: string
  spokeTo: string
  designation: string
  phone: string
  caller: string
  callerRole: CallerRole
  /** datetime-local value, e.g. 2026-11-08T09:30 */
  callAt: string
}

export interface Closing {
  responsible: string
  helpNeeded: '' | 'yes' | 'no'
  helpFor: string
  followUp: string
  remarks: string
}

export interface Call {
  id: string
  createdAt: string
  details: Details
  answers: Answers
  closing: Closing
  sentAt?: string
  /** Database id of the earlier call this follow-up updates. The earlier call is left unchanged. */
  followUpOf?: string
  /** The survey session this call was made in. Missing on calls saved before sessions existed. */
  session?: SessionRef
  /** The questions asked in this call. Missing on older calls, which used the original fixed parts. */
  parts?: Part[]
}

export interface SessionRef {
  id: string
  name: string
}

/** A running session the signed-in user can submit surveys in, with its visible questions. */
export interface ActiveSession extends SessionRef {
  parts: Part[]
  /** The one state this session is for, or null for an All-India session. */
  state: string | null
}

/** The earlier survey a follow-up starts from. */
export interface FollowUpSource {
  id: string
  hospital: string
  calledAt: string | null
  percent: number
}

/** The latest submitted survey for a hospital, used to start a follow-up. */
export interface PreviousCall extends FollowUpSource {
  rating: Rating
  details: Pick<Details, 'spokeTo' | 'designation' | 'phone'>
  answers: Answers
  closing: Pick<Closing, 'responsible' | 'helpNeeded' | 'helpFor'>
}

export interface Draft {
  step: number
  details: Details
  answers: Answers
  closing: Closing
  followUpOf?: FollowUpSource | null
  session?: SessionRef | null
  parts?: Part[]
}

export interface UserPermissions {
  can_submit_surveys: boolean
  can_view_reports: boolean
  can_export: boolean
  can_manage_users: boolean
  /** States this user works in. Empty means all states (a super admin when they can manage users). */
  states: string[]
}

export interface UserPermissionRow extends UserPermissions {
  user_id: string
  email: string
  updated_at: string
}

/** Where a saved call is sent: the Supabase database, or the optional Google Sheet. */
export type SyncTarget = 'database' | 'sheet'

export type Rating = 'Compliant' | 'Needs follow-up' | 'Escalate'
export type Result = 'Started' | 'Partly' | 'Not started'

export interface Score {
  yes: number
  no: number
  /** Parts marked No with reason R6 (not applicable). Not counted against the hospital. */
  exempt: number
  applicable: number
  percent: number
  rating: Rating
  result: Result
}
