/**
 * The turns of a conversation (LEV-562).
 *
 * One AiRunRecord is one conversation and keeps its `id` for its tab, its
 * terminals and the manager's lookups. Every prompt sent to it is a turn with
 * a run id of its own: the one the AI process, the log note and
 * obsidian://taskchute use. A record without `turns` is a terminal session, or
 * comes from the manager of an earlier release: its one turn is the record.
 */

import type { AiRunRecord, AiRunTurns, AiStreamEvent } from '../types'

/** How many run ids of earlier turns still lead to their conversation. */
export const EARLIER_RUN_ID_LIMIT = 50

export function currentRunId(record: Pick<AiRunRecord, 'id' | 'turns'>): string {
  return record.turns?.runId ?? record.id
}

export function currentTurnStartedAt(record: AiRunRecord): number {
  return record.turns?.startedAt ?? record.startedAt
}

export function hadRunId(record: AiRunRecord, runId: string): boolean {
  return record.turns?.earlierRunIds.includes(runId) === true
}

export function firstTurn(record: AiRunRecord): AiRunTurns {
  return { runId: record.id, startedAt: record.startedAt, earlierRunIds: [] }
}

export function nextTurn(turns: AiRunTurns, runId: string, startedAt: number): AiRunTurns {
  return {
    runId,
    startedAt,
    earlierRunIds: [turns.runId, ...turns.earlierRunIds].slice(0, EARLIER_RUN_ID_LIMIT),
    ...(turns.lastNote ? { lastNote: turns.lastNote } : {}),
  }
}

function reportsCost(event: AiStreamEvent): boolean {
  return event.kind === 'result' && event.totalCostUsd !== undefined
}

function withoutFigures(event: AiStreamEvent): AiStreamEvent {
  return event.kind === 'result'
    ? { ...event, totalCostUsd: undefined, numTurns: undefined }
    : event
}

/**
 * An event of the current turn as the conversation keeps it. A CLI that
 * reports a cost reports the whole conversation's with a follow-up, which
 * under an answer reads as the price of that answer: the turn's own cost is in
 * its log note. A count from a CLI without costs stays.
 */
export function eventOfCurrentTurn(record: AiRunRecord, event: AiStreamEvent): AiStreamEvent {
  return currentRunId(record) !== record.id && reportsCost(event) ? withoutFigures(event) : event
}

/**
 * The same for a conversation saved before LEV-562, whose follow-ups kept
 * their figures. After a gap the result of the first turn cannot be told from
 * one of a follow-up that starts in the gap, so it loses its figures as well,
 * unless the conversation never had a follow-up.
 */
export function eventsOfEarlierRelease(record: AiRunRecord): AiStreamEvent[] {
  let mayBeFollowUp = false
  return record.events.map((event) => {
    mayBeFollowUp ||=
      event.kind === 'user-text' || (event.kind === 'elision' && record.resumedAt !== undefined)
    return mayBeFollowUp && reportsCost(event) ? withoutFigures(event) : event
  })
}

/**
 * What the log note of the current turn is written from. `events` also holds
 * the turns before it that no note has, so a follow-up's results carry no cost
 * or count: they would be taken for this turn's.
 */
export function turnLogRecord(record: AiRunRecord, events: readonly AiStreamEvent[]): AiRunRecord {
  const turn: AiRunRecord = {
    ...record,
    id: currentRunId(record),
    startedAt: currentTurnStartedAt(record),
    events: [...events],
  }
  if (turn.id === record.id) return turn
  return {
    ...turn,
    events: events.map(withoutFigures),
    // What the first prompt carried is said by the note of the first turn.
    promptGoalNotes: undefined,
    promptInstructionsNote: undefined,
    promptContextChars: undefined,
    promptContextTruncated: undefined,
  }
}

/** The events of a chat, a list for each message. What came before the first one is in the first list. */
export function messagesOf(events: readonly AiStreamEvent[]): AiStreamEvent[][] {
  const lists: AiStreamEvent[][] = [[]]
  for (const event of events) {
    if (event.kind === 'user-text') lists.push([])
    lists[lists.length - 1].push(event)
  }
  return lists
}

const answers = (event: AiStreamEvent): boolean =>
  event.kind === 'assistant-text' || event.kind === 'tool-use' || event.kind === 'tool-result' ||
  (event.kind === 'result' && event.subtype !== 'cancelled')

/**
 * What the log of a chat holds: each message the AI answered at least in part,
 * or was done with. A reply that nothing ended is said to be cut off.
 */
export function answeredEvents(events: readonly AiStreamEvent[]): AiStreamEvent[] {
  const lists = messagesOf(events)
  const has = (list: AiStreamEvent[], what: AiStreamEvent['kind']) => list.some(({ kind }) => kind === what)
  // A message put into a running reply is answered without a new start of the AI, along with those before it.
  const goesOn: boolean[] = []
  for (let i = lists.length - 2; i >= 0; i -= 1) {
    const next = lists[i + 1]
    goesOn[i] = !has(lists[i], 'result') && !has(next, 'init') && (next.some(answers) || goesOn[i + 1])
  }
  return lists.flatMap((list, i) => {
    if (list[0]?.kind !== 'user-text' || goesOn[i]) return list
    if (!list.some(answers)) return list.filter(({ kind }) => kind === 'init')
    return has(list, 'result') ? list : [...list, { kind: 'result', subtype: 'cut off', isError: true }]
  })
}

/**
 * How many entries at the end of an event list hold its last `count` events,
 * once one marker stands for the `omitted` events before the last `tail` ones.
 */
export function entriesForLastEvents(count: number, omitted: number, tail: number): number {
  if (omitted <= 0 || count <= tail) return count
  return count <= tail + omitted ? tail + 1 : count - omitted + 1
}

/**
 * The events no log note has, in a conversation saved before they were
 * counted: a note held every finished turn, so only a turn cut off by a
 * reload, or a conversation without a note, is missing.
 */
export function unloggedEventsOfEarlierRelease(record: AiRunRecord): AiStreamEvent[] {
  if (record.logNotePath === undefined) return [...record.events]
  if (record.status !== 'interrupted') return []
  const start = record.events.reduce(
    (last, event, index) =>
      event.kind === 'user-text' || event.kind === 'elision' ? index : last,
    record.events.length,
  )
  return record.events.slice(start)
}
