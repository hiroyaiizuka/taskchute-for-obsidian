import type { AiRunRecord } from '../types'

/**
 * Whether Obsidian closed on a chat that still owed an answer. Every chat that
 * was open then is `interrupted`, also one whose last reply was over.
 */
export function wasCutOff({ status, events }: Pick<AiRunRecord, 'status' | 'events'>): boolean {
  if (status !== 'interrupted') return false
  // An agent that is started again says so, whether or not anything is asked of it.
  const last = events.filter(({ kind }) => kind !== 'init').pop()
  return last !== undefined && last.kind !== 'result' && last.kind !== 'stderr'
}
