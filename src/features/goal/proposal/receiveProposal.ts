import { Notice, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS } from '../GoalPath'
import { AI_PROPOSAL_UPDATE_KEYS, parseAiProposal, type AiProposal, type AiProposalUpdate } from './AiProposal'
import { applyAiProposal, replaceSection, GoalBoundaryError, type AiProposalApplierDeps, type AiProposalApplyResult } from './AiProposalApplier'
import { ProjectUpdateConfirmModal, type ProjectUpdateApproval, type ProjectUpdateConfirmRequest } from './ProjectUpdateConfirmModal'
import {
  assertInstructionsFile, captureFileSnapshot, extractGoalSection, extractNoteBody, InstructionsNotReplaceableError, StaleTargetError, verifyFileSnapshot,
  type FileSnapshot,
} from './proposalDiff'

export type { ProjectUpdateApproval, ProjectUpdateConfirmRequest } from './ProjectUpdateConfirmModal'

export interface ReceiveProposalDeps {
  app: App
  createTask: AiProposalApplierDeps['createTask']
  goalFolder: string
  headings: AiProposalApplierDeps['headings']
  saveInstructions?: (project: TFile, text: string, expected: FileSnapshot) => Promise<TFile | null | void>
  readInstructions?: (project: TFile) => Promise<{ path: string | null; raw: string | null }>
  /** What was made before the review opens, which may never return. */
  beforeReview?: (result: AiProposalApplyResult) => Promise<void>
  /** Nothing in the review was selected. */
  onProjectCancel?: () => void
  /** Every decided review, also one with nothing selected. */
  onProjectSelection?: (selection: ProjectUpdateApproval) => void
  proposalCurrent?: () => Promise<boolean>
  confirmProjectUpdate?: (request: ProjectUpdateConfirmRequest) => Promise<ProjectUpdateApproval>
  /** Snapshots from an external preview. Only the fields included here were approved. */
  approvedProjectUpdates?: { content?: FileSnapshot; instructions?: FileSnapshot }
  approvedGoal?: FileSnapshot
  isActive?: () => boolean
  registerCleanup?: (cleanup: () => void) => () => void
  /** What of the proposal to write (proposalRevisions().keepNew: what an earlier one did not make). */
  keep?: (proposal: AiProposal) => AiProposal
  notify?: (message: string) => void
}

function notifierOf(deps: ReceiveProposalDeps): (message: string) => void {
  return deps.notify ?? (message => new Notice(message))
}

async function confirmChanges(deps: ReceiveProposalDeps, request: ProjectUpdateConfirmRequest): Promise<ProjectUpdateApproval | null> {
  let modal: ProjectUpdateConfirmModal | undefined
  let unregister: (() => void) | undefined
  try {
    return await new Promise<ProjectUpdateApproval | null>((resolve, reject) => {
      let closed = false
      unregister = deps.registerCleanup?.(() => {
        closed = true
        resolve(null)
        modal?.close()
      })
      if (closed) return
      if (deps.confirmProjectUpdate) {
        void deps.confirmProjectUpdate(request).then(resolve, reject)
      } else {
        modal = new ProjectUpdateConfirmModal(deps.app, request, resolve)
        modal.open()
      }
    })
  } finally {
    unregister?.()
  }
}

async function instructionsSnapshot(deps: ReceiveProposalDeps, target: TFile): Promise<FileSnapshot> {
  const snapshot = await deps.readInstructions?.(target)
  if (!snapshot?.path || !deps.saveInstructions || snapshot.path === target.path ||
      (snapshot.raw !== null && typeof snapshot.raw !== 'string')) {
    throw new StaleTargetError(target.path)
  }
  assertInstructionsFile(snapshot.path)
  return { path: snapshot.path, raw: snapshot.raw }
}

/** The fields chosen in the review, or null when none is to be saved. */
async function reviewed(
  deps: ReceiveProposalDeps, request: ProjectUpdateConfirmRequest, undecided: () => string, path: string,
): Promise<ProjectUpdateApproval | null> {
  const approval = await confirmChanges(deps, request)
  if (!approval) {
    if (deps.isActive?.() !== false) notifierOf(deps)(undecided())
    return null
  }
  deps.onProjectSelection?.(approval)
  if (!Object.values(approval).includes(true)) {
    deps.onProjectCancel?.()
    return null
  }
  if (deps.proposalCurrent && !await deps.proposalCurrent()) throw new StaleTargetError(path)
  return approval
}

const GOAL_FIELDS = ['purpose', 'successLine'] as const
const GOAL_HEADINGS = { purpose: PURPOSE_HEADINGS, successLine: SUCCESS_LINE_HEADINGS }

/** Whether saving `update` would replace something the person can still read in the goal note. */
function replacesGoalText(raw: string, update: AiProposalUpdate): boolean {
  return GOAL_FIELDS.some(field => {
    const current = extractGoalSection(raw, GOAL_HEADINGS[field])
    const value = update[field]
    return !!value && current !== '' && current !== value.trim()
  })
}

/** Splits a goal's update into what fills a blank section and what replaces text, which needs a review. */
async function splitGoalUpdate(app: App, target: TFile, update: AiProposalUpdate) {
  // An unreadable note counts as written: the review then reports it and nothing is replaced.
  const raw = await app.vault.read(target).catch(() => null)
  const blank: AiProposalUpdate = {}
  const replacing: AiProposalUpdate = {}
  for (const field of GOAL_FIELDS) {
    const value = update[field]
    if (!value) continue
    const part = raw === null || replacesGoalText(raw, { [field]: value }) ? replacing : blank
    part[field] = value
  }
  return { blank, replacing }
}

/** Taken after the tasks and log lines were written, so the snapshot includes them. */
async function goalChanges(
  deps: ReceiveProposalDeps, kept: AiProposal, replacing: AiProposalUpdate, target: TFile, applier: AiProposalApplierDeps,
): Promise<AiProposalApplyResult | null> {
  const { vault } = deps.app
  const goal = await captureFileSnapshot(vault, target)
  const request: ProjectUpdateConfirmRequest = {}
  for (const field of GOAL_FIELDS) {
    const after = replacing[field]
    if (after) request[field] = { path: goal.path, before: extractGoalSection(goal.raw ?? '', GOAL_HEADINGS[field]), after }
  }
  const approval = await reviewed(deps, request, () => t('goals.proposalConfirm.goalUndecided',
    'The goal changes were not saved. To review them again, ask the AI in the conversation to send the same proposal.'), goal.path)
  if (!approval) return null
  if (target.path !== goal.path) throw new StaleTargetError(goal.path)
  await verifyFileSnapshot(vault, goal)
  const update = Object.fromEntries(GOAL_FIELDS.filter(field => approval[field] === true).map(field => [field, replacing[field]]))
  return applyAiProposal({ ...applier, approvedGoal: goal }, { ...kept, tasks: [], goals: [], log: [], update }, target)
}

/** Check all selected destinations before the first write, then guard each write again. */
async function projectChanges(
  deps: ReceiveProposalDeps, kept: AiProposal, target: TFile, applier: AiProposalApplierDeps,
): Promise<AiProposalApplyResult | null> {
  const { content, instructions } = kept.update ?? {}
  const { vault } = deps.app
  const approved = deps.approvedProjectUpdates
  // Never replace a preview snapshot with a newer read after approval, even after creating tasks.
  const project = approved ? approved.content : await captureFileSnapshot(vault, target)
  let rules = approved?.instructions
  if (!approved && instructions) rules = await instructionsSnapshot(deps, target)
  const projectPath = project?.path ?? target.path
  const assertCurrent = () => {
    if (deps.isActive?.() === false || target.path !== projectPath || vault.getAbstractFileByPath(projectPath) !== target) {
      throw new StaleTargetError(projectPath)
    }
  }
  let body = project ? content : undefined
  let text = rules ? instructions : undefined
  if (!body && !text) return null
  if (!approved) {
    assertCurrent()
    const request: ProjectUpdateConfirmRequest = {}
    if (body && project) request.content = { path: project.path, before: extractNoteBody(project.raw ?? ''), after: body }
    if (text && rules) {
      request.instructions = { path: rules.path, before: rules.raw === null ? null : extractNoteBody(rules.raw), after: text }
    }
    const approval = await reviewed(deps, request, () => t('goals.proposalConfirm.undecided',
      'The project changes were not saved. To review them again, ask the AI in the conversation to send the same proposal.'), projectPath)
    if (!approval) return null
    if (approval.content !== true) body = undefined
    if (approval.instructions !== true) text = undefined
  }
  assertCurrent()
  const verifyRules = async () => {
    const current = await instructionsSnapshot(deps, target)
    if (current.path !== rules?.path || current.raw !== rules.raw) throw new StaleTargetError(current.path)
    assertCurrent()
  }
  if (text && rules) {
    await verifyRules()
    // An external caller's link resolver must not substitute a cached file for the current one.
    if (approved) await verifyFileSnapshot(vault, rules)
  }
  if (project) await verifyFileSnapshot(vault, project)
  assertCurrent()
  return applyAiProposal({
    ...applier,
    checkProjectContent: raw => {
      assertCurrent()
      if (!project || raw !== project.raw) throw new StaleTargetError(projectPath)
    },
    saveInstructions: async (file, value) => {
      if (!rules || !deps.saveInstructions) throw new StaleTargetError(projectPath)
      await verifyRules()
      assertCurrent()
      return deps.saveInstructions(file, value, rules)
    },
  }, { ...kept, tasks: [], update: { content: body, instructions: text } }, target)
}

/** New notes, log lines and blank goal sections apply immediately. Project text and written goal sections wait for a decision. */
export async function receiveProposal(
  deps: ReceiveProposalDeps,
  text: string,
  target: TFile,
  kind: AiProposal['target']['kind'],
): Promise<AiProposalApplyResult | null> {
  if (deps.isActive?.() === false) return null
  const notify = notifierOf(deps)
  const parsed = parseAiProposal(text)
  if (!parsed.ok) {
    notify(
      t('goals.proposal.invalid', "The AI's proposal was not in the right shape, so nothing was made: {errors}", {
        errors: parsed.errors.slice(0, 3).join(' / '),
      }),
    )
    return null
  }
  const { proposal } = parsed
  if (proposal.target.kind !== kind || proposal.target.name !== target.basename) {
    notify(
      t('goals.proposal.targetMismatch', "The AI's proposal was for something else ({name}), so nothing was made.", {
        name: proposal.target.name,
      }),
    )
    return null
  }
  const kept = deps.keep ? deps.keep(proposal) : proposal
  const hasUpdates = AI_PROPOSAL_UPDATE_KEYS[kind].some(key => typeof kept.update?.[key] === 'string')
  if (!hasUpdates && kept.tasks.length + kept.goals.length + kept.log.length === 0) return null

  const applier = {
    app: deps.app, createTask: deps.createTask, goalFolder: deps.goalFolder, headings: deps.headings,
    approvedGoal: deps.approvedGoal, isActive: deps.isActive,
    today: () => formatDate(new Date()),
  }
  // The list of leftover proposals has shown the goal's differences already.
  const goal = kind === 'goal' && hasUpdates && !deps.approvedGoal
    ? await splitGoalUpdate(deps.app, target, kept.update ?? {}) : undefined
  const review = goal ? Object.keys(goal.replacing).length > 0 : kind === 'project' && hasUpdates
  let unsafePair = false
  const result = await applyAiProposal({
    ...applier,
    // Text typed since the read above must not be replaced without a review.
    checkGoalContent: goal && (raw => {
      if (replacesGoalText(raw, goal.blank)) throw new StaleTargetError(target.path)
      // Filling a blank can put a new heading inside the section awaiting review.
      if (!review) return
      try {
        let next = raw
        for (const part of [goal.blank, goal.replacing]) {
          for (const field of GOAL_FIELDS) {
            const value = part[field]
            if (value) next = replaceSection(next, GOAL_HEADINGS[field], deps.headings[field], value)
          }
        }
      } catch (error) {
        unsafePair = error instanceof GoalBoundaryError
        throw error
      }
    }),
  }, goal ? { ...kept, update: goal.blank } : review ? { ...kept, update: undefined } : kept, target)
  if (review && !unsafePair && deps.isActive?.() !== false) {
    try {
      await deps.beforeReview?.(result)
      const changes = goal ? await goalChanges(deps, kept, goal.replacing, target, applier)
        : await projectChanges(deps, kept, target, applier)
      if (changes) {
        result.updatedFields.push(...changes.updatedFields)
        result.written = [...new Set([...result.written, ...changes.written])]
        result.failed.push(...changes.failed)
        result.stale ||= changes.stale
      }
    } catch (error) {
      result.stale = error instanceof StaleTargetError
      if (deps.isActive?.() !== false) notify(error instanceof InstructionsNotReplaceableError
        ? t('goals.proposalConfirm.notReplaceable',
          'The project changes were not saved. This project keeps its AI instructions in {path}, and a proposal can only replace AGENTS.md. Edit that note yourself, or ask the AI for the project note alone.',
          { path: error.path })
        : goal ? t('goals.proposalConfirm.goalChanged',
          'The goal changes were not saved because the note changed or could not be read. Check the goal, then ask the AI in the conversation to send a new proposal based on the latest version.')
        : t('goals.proposalConfirm.changed',
          'The project changes were not saved because a note changed or could not be read. Check the project and its instructions, then ask the AI in the conversation to send a new proposal based on the latest version.'))
    }
  }
  const count = String(result.created.length + result.logged + result.updated)
  if (count === '0' && !result.failed.length) return null
  if (deps.isActive?.() === false) return result
  const names = result.failed.map((item) => item.name).join(', ')
  if (review && result.failed.some(failure => failure.kind === 'target')) {
    notify(goal ? t('goals.proposalConfirm.goalFailed',
      'Some changes were not saved: {names}. Check the goal, then ask the AI in the conversation to send the same proposal again.', { names })
      : t('goals.proposalConfirm.failed',
      'Some changes were not saved: {names}. Check the project and its instructions, then ask the AI in the conversation to send the same proposal again.', { names }))
    return result
  }
  notify(
    result.failed.length === 0
      ? t('goals.proposal.done', 'Created {count}.', { count })
      : t('goals.proposal.partly', 'Created {count}. Could not create: {names}', {
          count,
          names,
        }),
  )
  return result
}
