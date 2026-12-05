import { sendToSheet, toSubmitPayload } from './lib'
import { supabase, supabaseConfigured } from './supabase'
import type { Answers, Call, PreviousCall, Rating } from './types'

/** Turns a Supabase or network error into a short phrase a coordinator can act on. */
export function describeError(e: unknown): string {
  const msg =
    e instanceof Error
      ? e.message
      : typeof e === 'object' && e !== null && 'message' in e
        ? String((e as { message: unknown }).message)
        : ''
  if (/failed to fetch|network|load failed/i.test(msg)) return 'no internet connection'
  if (/jwt|not authenticated|permission denied|row-level security|auth/i.test(msg)) return 'please sign out and sign in again'
  if (/submit_call|schema cache|does not exist/i.test(msg)) return 'the database script has not been run yet'
  if (/session/i.test(msg)) return msg
  return msg || 'unknown error'
}

/** Sends one call to Supabase through the submit_call function (see supabase/schema.sql). */
export async function sendToSupabase(call: Call): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured')
  const { error } = await supabase.rpc('submit_call', { payload: toSubmitPayload(call) })
  // Throw a real Error so the screens can show its message.
  if (error) throw new Error(describeError(error))
}

interface PreviousCallRow {
  id: string
  called_at: string | null
  percent: number
  rating: Rating
  spoke_to: string | null
  designation: string | null
  phone: string | null
  responsible: string | null
  help_needed: boolean | null
  help_for: string | null
  answers: { part_id: string; filling: boolean; reason_code: string | null; remarks: string | null; details: Record<string, string> | null }[]
}

/**
 * Finds the latest submitted survey for a hospital (see last_call_for_hospital in supabase/schema.sql).
 * Returns null when there is none, or when the lookup is not available.
 */
export async function fetchPreviousCall(
  sessionId: string,
  hospital: string,
  state: string,
  district: string,
): Promise<PreviousCall | null> {
  if (!supabase) return null
  const { data, error } = await supabase.rpc('last_call_for_hospital', {
    p_session: sessionId,
    p_hospital: hospital,
    p_state: state,
    p_district: district,
  })
  if (error || !data) return null
  const row = data as PreviousCallRow
  const answers: Answers = {}
  for (const a of row.answers ?? []) {
    answers[a.part_id] = a.filling
      ? { filling: 'yes', remarks: a.remarks ?? '', details: a.details ?? {} }
      : { filling: 'no', reason: a.reason_code ?? undefined, remarks: a.remarks ?? '' }
  }
  return {
    id: row.id,
    hospital,
    calledAt: row.called_at,
    percent: row.percent,
    rating: row.rating,
    details: { spokeTo: row.spoke_to ?? '', designation: row.designation ?? '', phone: row.phone ?? '' },
    answers,
    closing: {
      responsible: row.responsible ?? '',
      helpNeeded: row.help_needed === null ? '' : row.help_needed ? 'yes' : 'no',
      helpFor: row.help_for ?? '',
    },
  }
}

/**
 * Sends a call to the database when Supabase is set up (a failure is reported to the caller),
 * and also to the optional Google Sheet as an extra copy (a failure there is ignored).
 * With no Supabase, it sends to the Google Sheet only.
 */
export async function syncCall(call: Call, sheetUrl: string): Promise<void> {
  if (supabaseConfigured) {
    await sendToSupabase(call)
    if (sheetUrl) sendToSheet(sheetUrl, call).catch(() => undefined)
  } else if (sheetUrl) {
    await sendToSheet(sheetUrl, call)
  }
}
