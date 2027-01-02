/** What the issue screen shows (LEV-757), kept in the settings. */
import { HYPOTHESIS_STATUSES } from './IssueConfig'
import type { IssueTreeFilter } from './IssueTreeFilter'

export interface IssueScreenFilter extends IssueTreeFilter {
  /** Each hypothesis with what it aims for and what came of it. Hides nothing. */
  showValues: boolean
}

export const CLEARED_ISSUE_FILTER: IssueScreenFilter = { statuses: [], link: 'all', hideAnswered: false, showValues: false }

/** A filter read from the settings; anything unknown in it counts as not chosen. */
export function readIssueFilter(value: unknown): IssueScreenFilter {
  const saved = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const statuses = Array.isArray(saved.statuses) ? (saved.statuses as unknown[]) : []
  return {
    statuses: HYPOTHESIS_STATUSES.filter((status) => statuses.includes(status)),
    link: saved.link === 'linked' || saved.link === 'unlinked' ? saved.link : 'all',
    hideAnswered: saved.hideAnswered === true,
    showValues: saved.showValues === true,
  }
}

/** Whether it can hide anything: the icon lights up. */
export function isNarrowing({ statuses, link, hideAnswered }: IssueTreeFilter): boolean {
  return statuses.length > 0 || link !== 'all' || hideAnswered
}
