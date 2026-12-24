/**
 * What an AI session hands back instead of writing notes itself: the tasks,
 * child goals and log lines it proposes, in one fixed shape. The plugin checks
 * it here, shows it to the person, and makes the notes (AiProposalApplier).
 *
 * This shape is the contract between TaskChute and whatever AI produces it
 * (one prompt today, separate skills or an orchestrator later), so change it
 * only by raising `version`.
 */

export const AI_PROPOSAL_VERSION = 1

export type AiProposalTargetKind = 'goal' | 'project'

export interface AiProposalTask {
  name: string
  /** The day to do it (YYYY-MM-DD), or null to let the person choose. */
  date: string | null
  memo: string | null
}

export interface AiProposalGoal {
  name: string
  due: string | null
  purpose: string
  successLine: string
}

export interface AiProposalLog {
  date: string
  text: string
}

/**
 * What to write into the target note itself. Optional and additive, so a
 * version 1 proposal without it means what it always did. A project takes
 * `content` (the note body) and `instructions` (its AGENTS.md); a goal takes
 * `purpose` and `successLine`.
 */
export interface AiProposalUpdate {
  content?: string
  instructions?: string
  purpose?: string
  successLine?: string
}

export type AiProposalUpdateKey = keyof AiProposalUpdate

export const AI_PROPOSAL_UPDATE_KEYS: Record<AiProposalTargetKind, readonly AiProposalUpdateKey[]> = {
  project: ['content', 'instructions'],
  goal: ['purpose', 'successLine'],
}

export interface AiProposal {
  version: typeof AI_PROPOSAL_VERSION
  target: { kind: AiProposalTargetKind; name: string }
  tasks: AiProposalTask[]
  /** Child goals of the target; only when the target is a goal. */
  goals: AiProposalGoal[]
  /** Lines for the target goal's body; only when the target is a goal. */
  log: AiProposalLog[]
  update?: AiProposalUpdate
}

export type AiProposalParseResult = { ok: true; proposal: AiProposal } | { ok: false; errors: string[] }

/** Upper bounds, so a runaway answer cannot flood the vault. */
export const AI_PROPOSAL_LIMITS = {
  items: 30,
  name: 120,
  text: 2000,
  /** A whole note body or AGENTS.md. */
  body: 10000,
} as const

const DATE = /^\d{4}-\d{2}-\d{2}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidDate(value: string): boolean {
  if (!DATE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/**
 * Reads an AI's answer (the JSON text, or the value already parsed) and
 * returns the proposal, or every reason it was refused. Unknown keys are
 * ignored; anything that would make a broken note is refused.
 */
export function parseAiProposal(input: unknown): AiProposalParseResult {
  let value = input
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input) as unknown
    } catch {
      return { ok: false, errors: ['not JSON'] }
    }
  }
  if (!isRecord(value)) return { ok: false, errors: ['not an object'] }

  const errors: string[] = []

  if (value.version !== AI_PROPOSAL_VERSION) errors.push(`version must be ${AI_PROPOSAL_VERSION}`)

  const name = (raw: unknown, at: string): string => {
    if (typeof raw !== 'string') {
      errors.push(`${at} must be a string`)
      return ''
    }
    const trimmed = raw.replace(/\s+/g, ' ').trim()
    if (!trimmed) errors.push(`${at} is empty`)
    else if (trimmed.length > AI_PROPOSAL_LIMITS.name) errors.push(`${at} is longer than ${AI_PROPOSAL_LIMITS.name}`)
    // A note name cannot hold these, and a link to it would break.
    else if (/[\\/:*?"<>|#^[\]]/.test(trimmed)) errors.push(`${at} has a character a note name cannot have`)
    return trimmed
  }
  const text = (raw: unknown, at: string, required: boolean): string | null => {
    if (raw === undefined || raw === null) {
      if (required) errors.push(`${at} is missing`)
      return required ? '' : null
    }
    if (typeof raw !== 'string') {
      errors.push(`${at} must be a string`)
      return null
    }
    const trimmed = raw.trim()
    if (trimmed.length > AI_PROPOSAL_LIMITS.text) errors.push(`${at} is longer than ${AI_PROPOSAL_LIMITS.text}`)
    if (required && !trimmed) errors.push(`${at} is empty`)
    return trimmed || (required ? '' : null)
  }
  const date = (raw: unknown, at: string, required: boolean): string | null => {
    if (raw === undefined || raw === null) {
      if (required) errors.push(`${at} is missing`)
      return null
    }
    if (typeof raw !== 'string' || !isValidDate(raw)) {
      errors.push(`${at} must be a date (YYYY-MM-DD)`)
      return null
    }
    return raw
  }
  const list = (raw: unknown, at: string): unknown[] => {
    if (raw === undefined || raw === null) return []
    if (!Array.isArray(raw)) {
      errors.push(`${at} must be a list`)
      return []
    }
    if (raw.length > AI_PROPOSAL_LIMITS.items) errors.push(`${at} has more than ${AI_PROPOSAL_LIMITS.items} items`)
    return raw.slice(0, AI_PROPOSAL_LIMITS.items)
  }
  const entry = (raw: unknown, at: string): Record<string, unknown> => {
    if (isRecord(raw)) return raw
    errors.push(`${at} must be an object`)
    return {}
  }

  let kind: AiProposalTargetKind = 'goal'
  let targetName = ''
  if (!isRecord(value.target)) {
    errors.push('target must be an object')
  } else {
    if (value.target.kind === 'goal' || value.target.kind === 'project') kind = value.target.kind
    else errors.push('target.kind must be "goal" or "project"')
    targetName = name(value.target.name, 'target.name')
  }

  const tasks = list(value.tasks, 'tasks').map((raw, i): AiProposalTask => {
    const item = entry(raw, `tasks[${i}]`)
    return {
      name: name(item.name, `tasks[${i}].name`),
      date: date(item.date, `tasks[${i}].date`, false),
      memo: text(item.memo, `tasks[${i}].memo`, false),
    }
  })
  const goals = list(value.goals, 'goals').map((raw, i): AiProposalGoal => {
    const item = entry(raw, `goals[${i}]`)
    return {
      name: name(item.name, `goals[${i}].name`),
      due: date(item.due, `goals[${i}].due`, false),
      purpose: text(item.purpose, `goals[${i}].purpose`, false) ?? '',
      successLine: text(item.successLine, `goals[${i}].successLine`, true) ?? '',
    }
  })
  const log = list(value.log, 'log').map((raw, i): AiProposalLog => {
    const item = entry(raw, `log[${i}]`)
    return {
      date: date(item.date, `log[${i}].date`, true) ?? '',
      text: text(item.text, `log[${i}].text`, true) ?? '',
    }
  })

  if (kind === 'project' && goals.length > 0) errors.push('goals are only for a goal target')
  if (kind === 'project' && log.length > 0) errors.push('log is only for a goal target')

  const seen = new Set<string>()
  for (const [i, task] of tasks.entries()) {
    const key = task.name.toLowerCase()
    if (key && seen.has(key)) errors.push(`tasks[${i}].name repeats "${task.name}"`)
    seen.add(key)
  }

  let update: AiProposalUpdate | undefined
  if (value.update !== undefined && value.update !== null) {
    if (!isRecord(value.update)) {
      errors.push('update must be an object')
    } else {
      const raw = value.update
      const allowed = AI_PROPOSAL_UPDATE_KEYS[kind]
      const found: AiProposalUpdate = {}
      for (const key of [...AI_PROPOSAL_UPDATE_KEYS.project, ...AI_PROPOSAL_UPDATE_KEYS.goal]) {
        const field = raw[key]
        if (field === undefined || field === null) continue
        const at = `update.${key}`
        if (!allowed.includes(key)) {
          errors.push(`${at} is not for a ${kind} target`)
          continue
        }
        if (typeof field !== 'string') {
          errors.push(`${at} must be a string`)
          continue
        }
        const trimmed = field.trim()
        const limit = key === 'content' || key === 'instructions' ? AI_PROPOSAL_LIMITS.body : AI_PROPOSAL_LIMITS.text
        if (trimmed.length > limit) errors.push(`${at} is longer than ${limit}`)
        // Written at the top of a note, it would be read as frontmatter.
        else if (/^---\s*$/.test(trimmed.split('\n', 1)[0])) errors.push(`${at} cannot start with "---"`)
        else if (trimmed) found[key] = trimmed
      }
      if (Object.keys(found).length > 0) update = found
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    proposal: {
      version: AI_PROPOSAL_VERSION,
      target: { kind, name: targetName },
      tasks,
      goals,
      log,
      ...(update ? { update } : {}),
    },
  }
}

/**
 * The same shape as a JSON Schema, for the AI's instructions and for
 * `claude -p --json-schema`. parseAiProposal stays the check that counts.
 */
export const AI_PROPOSAL_JSON_SCHEMA = {
  type: 'object',
  required: ['version', 'target', 'tasks'],
  properties: {
    version: { const: AI_PROPOSAL_VERSION },
    target: {
      type: 'object',
      required: ['kind', 'name'],
      properties: {
        kind: { enum: ['goal', 'project'] },
        name: { type: 'string' },
      },
    },
    tasks: {
      type: 'array',
      maxItems: AI_PROPOSAL_LIMITS.items,
      items: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.name },
          date: { type: ['string', 'null'], pattern: DATE.source },
          memo: { type: ['string', 'null'], maxLength: AI_PROPOSAL_LIMITS.text },
        },
      },
    },
    goals: {
      type: 'array',
      maxItems: AI_PROPOSAL_LIMITS.items,
      items: {
        type: 'object',
        required: ['name', 'successLine'],
        properties: {
          name: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.name },
          due: { type: ['string', 'null'], pattern: DATE.source },
          purpose: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.text },
          successLine: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.text },
        },
      },
    },
    log: {
      type: 'array',
      maxItems: AI_PROPOSAL_LIMITS.items,
      items: {
        type: 'object',
        required: ['date', 'text'],
        properties: {
          date: { type: 'string', pattern: DATE.source },
          text: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.text },
        },
      },
    },
    update: {
      type: 'object',
      properties: {
        content: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.body },
        instructions: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.body },
        purpose: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.text },
        successLine: { type: 'string', maxLength: AI_PROPOSAL_LIMITS.text },
      },
    },
  },
} as const
