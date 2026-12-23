import { Notice, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { AI_PROPOSAL_UPDATE_KEYS, parseAiProposal, type AiProposal } from './AiProposal'
import { applyAiProposal, type AiProposalApplierDeps, type AiProposalApplyResult } from './AiProposalApplier'
import { ProjectUpdateConfirmModal, type ProjectUpdateApproval, type ProjectUpdateConfirmRequest } from './ProjectUpdateConfirmModal'
import {
  assertInstructionsFile, captureFileSnapshot, extractNoteBody, InstructionsNotReplaceableError, StaleTargetError, verifyFileSnapshot,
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
  /** What was made before the project review opens, which may never return. */
  beforeReview?: (result: AiProposalApplyResult) => Promise<void>
  onProjectCancel?: () => void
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
    const approval = await confirmChanges(deps, request)
    if (!approval) {
      if (deps.isActive?.() !== false) notifierOf(deps)(t('goals.proposalConfirm.undecided',
        'The project changes were not saved. To review them again, ask the AI in the conversation to send the same proposal.'))
      return null
    }
    if (approval.content !== true) body = undefined
    if (approval.instructions !== true) text = undefined
    if (!body && !text) {
      deps.onProjectCancel?.()
      return null
    }
    deps.onProjectSelection?.(approval)
    if (deps.proposalCurrent && !await deps.proposalCurrent()) throw new StaleTargetError(projectPath)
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

/** Goals and tasks apply immediately. Only project replacements wait for a decision. */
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
  const review = kind === 'project' && hasUpdates
  const result = await applyAiProposal(applier, review ? { ...kept, update: undefined } : kept, target)
  if (review && deps.isActive?.() !== false) {
    try {
      await deps.beforeReview?.(result)
      const changes = await projectChanges(deps, kept, target, applier)
      if (changes) {
        result.updatedFields = changes.updatedFields
        result.written = changes.written
        result.failed.push(...changes.failed)
        result.stale = changes.stale
      }
    } catch (error) {
      result.stale = error instanceof StaleTargetError
      if (deps.isActive?.() !== false) notify(error instanceof InstructionsNotReplaceableError
        ? t('goals.proposalConfirm.notReplaceable',
          'The project changes were not saved. This project keeps its AI instructions in {path}, and a proposal can only replace AGENTS.md. Edit that note yourself, or ask the AI for the project note alone.',
          { path: error.path })
        : t('goals.proposalConfirm.changed',
          'The project changes were not saved because a note changed or could not be read. Check the project and its instructions, then ask the AI in the conversation to send a new proposal based on the latest version.'))
    }
  }
  const count = String(result.created.length + result.logged + result.updated)
  if (count === '0' && !result.failed.length) return null
  if (deps.isActive?.() === false) return result
  const names = result.failed.map((item) => item.name).join(', ')
  if (review && result.failed.some(failure => failure.kind === 'target')) {
    notify(t('goals.proposalConfirm.failed',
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
