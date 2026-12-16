/**
 * The cost of one turn of a conversation (LEV-562).
 *
 * Claude Code 2.1.277 changed what `total_cost_usd` says on a resumed
 * conversation: the turn's own cost before it, the conversation's running
 * total since (changelog: "Fixed a headless resume ... starting the session's
 * cost and usage totals at zero").
 */

import type { AiResultEvent, AiTurnCliReport } from '../types'

const RUNNING_TOTAL_SINCE = [2, 1, 277]

/** Null when the version is missing or not a plain x.y.z. */
function reportsRunningTotal(version: string | undefined): boolean | null {
  const match = version?.match(/^(\d+)\.(\d+)\.(\d+)$/)
  if (!match) return null
  for (const [index, since] of RUNNING_TOTAL_SINCE.entries()) {
    const part = Number(match[index + 1])
    if (part !== since) return part > since
  }
  return true
}

/**
 * What the next turn needs to know of this one. The total counts only when the
 * turn ended as usual: a crash or a failed start can report zero, and the CLI
 * saves the conversation's total as it exits.
 */
export function reportOfEndedTurn(
  version: string | undefined,
  result: AiResultEvent | undefined,
  exitCode: number | null | undefined,
  stopped = false,
): AiTurnCliReport {
  // A stopped turn can still exit 0 with a success result.
  const endedAsUsual = !stopped && exitCode === 0 && result?.subtype === 'success' && !result.isError
  return {
    ...(version !== undefined ? { version } : {}),
    ...(endedAsUsual && result.totalCostUsd !== undefined
      ? { totalCostUsd: result.totalCostUsd }
      : {}),
  }
}

/** The cost of a follow-up, or undefined whenever it cannot be told for sure. */
export function followUpCost(
  previous: AiTurnCliReport | undefined,
  version: string | undefined,
  result: AiResultEvent | undefined,
): number | undefined {
  const reported = result?.totalCostUsd
  const runningTotal = reportsRunningTotal(version)
  if (
    reported === undefined ||
    runningTotal === null ||
    runningTotal !== reportsRunningTotal(previous?.version)
  ) {
    return undefined
  }
  if (!runningTotal) return reported
  if (previous?.totalCostUsd === undefined) return undefined
  const cost = reported - previous.totalCostUsd
  // Rounded so that 0.3 - 0.1 is not written as 0.19999999999999998.
  return cost < 0 ? undefined : Number(cost.toFixed(10))
}
