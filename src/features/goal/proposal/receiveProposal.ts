import { Notice, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { parseAiProposal, type AiProposal } from './AiProposal'
import { applyAiProposal, type AiProposalApplierDeps, type AiProposalApplyResult } from './AiProposalApplier'
import { ProjectUpdateConfirmModal, type ProjectUpdateApproval, type ProjectUpdateConfirmRequest } from './ProjectUpdateConfirmModal'
import { captureFileSnapshot, extractNoteBody, StaleTargetError, verifyFileSnapshot, type FileSnapshot } from './proposalDiff'

export type { ProjectUpdateApproval, ProjectUpdateConfirmRequest } from './ProjectUpdateConfirmModal'

export interface ReceiveProposalDeps {
  app: App
  createTask: AiProposalApplierDeps['createTask']
  goalFolder: string
  headings: AiProposalApplierDeps['headings']
  saveInstructions?: (project: TFile, text: string, expected: FileSnapshot) => Promise<TFile | null | void>
  readInstructions?: (project: TFile) => Promise<{ path: string | null; raw: string | null }>
  confirmProjectUpdate?: (request: ProjectUpdateConfirmRequest) => Promise<ProjectUpdateApproval>
  /** Only for callers that already confirmed the selected fields in their own preview. */
  skipProjectUpdateConfirm?: boolean
  isActive?: () => boolean
  registerCleanup?: (cleanup: () => void) => () => void
  /** What of the proposal to write (proposalRevisions().keepNew: what an earlier one did not make). */
  keep?: (proposal: AiProposal) => AiProposal
  notify?: (message: string) => void
}

async function confirmChanges(deps: ReceiveProposalDeps, request: ProjectUpdateConfirmRequest): Promise<ProjectUpdateApproval> {
  if (deps.skipProjectUpdateConfirm === true) return { content: !!request.content, instructions: !!request.instructions }
  let modal: ProjectUpdateConfirmModal | undefined
  let unregister: (() => void) | undefined
  try {
    return await new Promise<ProjectUpdateApproval>((resolve, reject) => {
      let closed = false
      unregister = deps.registerCleanup?.(() => {
        closed = true
        resolve({ content: false, instructions: false })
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
      !/(^|\/)AGENTS\.md$/i.test(snapshot.path) || (snapshot.raw !== null && typeof snapshot.raw !== 'string')) {
    throw new StaleTargetError(target.path)
  }
  return { path: snapshot.path, raw: snapshot.raw }
}

/** Check all selected destinations before the first write, then guard each write again. */
async function projectChanges(
  deps: ReceiveProposalDeps, kept: AiProposal, target: TFile, applier: AiProposalApplierDeps,
): Promise<AiProposalApplyResult | null> {
  const { content, instructions } = kept.update ?? {}
  const { vault } = deps.app
  const project = await captureFileSnapshot(vault, target)
  const rules = instructions ? await instructionsSnapshot(deps, target) : null
  const assertCurrent = () => {
    if (deps.isActive?.() === false || target.path !== project.path || vault.getAbstractFileByPath(project.path) !== target) {
      throw new StaleTargetError(project.path)
    }
  }
  assertCurrent()
  const request: ProjectUpdateConfirmRequest = {}
  if (content) request.content = { path: project.path, before: extractNoteBody(project.raw ?? ''), after: content }
  if (instructions && rules) {
    request.instructions = { path: rules.path, before: rules.raw === null ? null : extractNoteBody(rules.raw), after: instructions }
  }
  const approval = await confirmChanges(deps, request)
  const body = approval.content === true ? content : undefined
  const text = approval.instructions === true ? instructions : undefined
  if (!body && !text) return null
  assertCurrent()
  const verifyRules = async () => {
    const current = await instructionsSnapshot(deps, target)
    if (current.path !== rules?.path || current.raw !== rules.raw) throw new StaleTargetError(current.path)
    assertCurrent()
  }
  if (text) await verifyRules()
  await verifyFileSnapshot(vault, project)
  assertCurrent()
  return applyAiProposal({
    ...applier,
    checkProjectContent: raw => {
      assertCurrent()
      if (raw !== project.raw) throw new StaleTargetError(project.path)
    },
    saveInstructions: async (file, value) => {
      if (!rules || !deps.saveInstructions) throw new StaleTargetError(project.path)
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
  const notify = deps.notify ?? ((message: string) => new Notice(message))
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
  const updates = Object.keys(kept.update ?? {}).length
  if (kept.tasks.length + kept.goals.length + kept.log.length + updates === 0) return null

  const applier = {
    app: deps.app, createTask: deps.createTask, goalFolder: deps.goalFolder, headings: deps.headings,
    today: () => formatDate(new Date()),
  }
  const review = kind === 'project' && updates > 0
  const result = await applyAiProposal(applier, review ? { ...kept, update: undefined } : kept, target)
  if (review && deps.isActive?.() !== false) {
    try {
      const changes = await projectChanges(deps, kept, target, applier)
      if (changes) {
        result.updated = changes.updated
        result.written = changes.written
        result.failed.push(...changes.failed)
      }
    } catch {
      if (deps.isActive?.() !== false) notify(t('goals.proposalConfirm.stale',
        'The note changed or could not be read. Review the latest version and try again.'))
    }
  }
  const count = String(result.created.length + result.logged + result.updated)
  if (count === '0' && !result.failed.length) return null
  if (deps.isActive?.() === false) return result
  if (review && result.failed.some(failure => failure.kind === 'target')) {
    notify(t('goals.proposalConfirm.failed', 'Could not save all selected changes. Check the project and its instructions.'))
    return result
  }
  notify(
    result.failed.length === 0
      ? t('goals.proposal.done', 'Created {count}.', { count })
      : t('goals.proposal.partly', 'Created {count}. Could not create: {names}', {
          count,
          names: result.failed.map((item) => item.name).join(', '),
        }),
  )
  return result
}
