import type { AiRunRecord } from '../types'

/**
 * Whether Obsidian closed on a chat that still owed an answer. Every chat that
 * was open then is `interrupted`, also one whose last reply was over.
 */
export function wasCutOff({ status, events }: Pick<AiRunRecord, 'status' | 'events'>): boolean {
  if (status !== 'interrupted') return false
  // Starting the agent again, or an error beside the turn, neither asks nor answers anything.
  const last = events.filter(({ kind }) => kind !== 'init' && kind !== 'stderr').pop()
  return last !== undefined && last.kind !== 'result'
}
