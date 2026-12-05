import { Notice, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { parseAiProposal, type AiProposal } from './AiProposal'
import { applyAiProposal, type AiProposalApplierDeps, type AiProposalApplyResult } from './AiProposalApplier'

export interface ReceiveProposalDeps {
  app: App
  createTask: AiProposalApplierDeps['createTask']
  goalFolder: string
  headings: AiProposalApplierDeps['headings']
  saveInstructions?: AiProposalApplierDeps['saveInstructions']
  /** What of the proposal to write (proposalRevisions().keepNew: what an earlier one did not make). */
  keep?: (proposal: AiProposal) => AiProposal
  notify?: (message: string) => void
}

/**
 * What happens when a session's proposal file arrives: check it, check that
 * it is for the note the session was about, then make the notes (the person
 * said OK in the terminal before the AI wrote it). Returns what was made, or
 * null when nothing was.
 */
export async function receiveProposal(
  deps: ReceiveProposalDeps,
  text: string,
  target: TFile,
  kind: AiProposal['target']['kind'],
): Promise<AiProposalApplyResult | null> {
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

  const result = await applyAiProposal(
    {
      app: deps.app,
      createTask: deps.createTask,
      goalFolder: deps.goalFolder,
      headings: deps.headings,
      today: () => formatDate(new Date()),
      saveInstructions: deps.saveInstructions,
    },
    kept,
    target,
  )
  const count = String(result.created.length + result.logged + result.updated)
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
