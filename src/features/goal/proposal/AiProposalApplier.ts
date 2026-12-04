import type { App, TFile } from 'obsidian'
import { applyProjectLink } from '@/features/project/projectLink'
import { GoalRepository } from '../GoalRepository'
import { setNoteGoal } from '../GoalLinks'
import type { AiProposal } from './AiProposal'

type ApplierApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

export interface AiProposalApplierDeps {
  app: ApplierApp
  /** Makes a TaskChute task note (TaskCreationService.createTaskFile). */
  createTask: (name: string, date: string) => Promise<TFile>
  /** The goal folder, where child goals go. */
  goalFolder: string
  /** The section headings of a new goal note (goalTemplateHeadings). */
  headings: { purpose: string; successLine: string; notes: string }
  /** Today as YYYY-MM-DD, for a task the AI gave no date. */
  today: () => string
}

export interface AiProposalApplyResult {
  created: TFile[]
  /** What could not be made, by name, with why. The rest is still made. */
  failed: { name: string; reason: string }[]
  /** Log lines written into the target goal's body. */
  logged: number
}

/** Puts `value` under the `## heading` line of a note made from goalNoteTemplate. */
export function fillSection(content: string, heading: string, value: string): string {
  if (!value) return content
  const lines = content.split('\n')
  const at = lines.findIndex((line) => line.trim() === `## ${heading}`)
  if (at < 0) return `${content.replace(/\n*$/, '\n')}\n## ${heading}\n\n${value}\n`
  lines.splice(at + 1, 0, '', value)
  return lines.join('\n')
}

/** The log lines as they go at the end of the goal note: one dated bullet each. */
export function logLines(log: AiProposal['log']): string {
  return log.map((entry) => `- ${entry.date} ${entry.text.replace(/\s*\n\s*/g, ' ')}`).join('\n')
}

/**
 * Makes the notes a checked proposal asks for, linked to `target` (the goal
 * or project note the session was about). The plugin writes every note, so
 * their shape is TaskChute's own, not the AI's copy of it.
 *
 * Pass only what the person kept on the confirm screen. One failed item does
 * not stop the others.
 */
export async function applyAiProposal(
  deps: AiProposalApplierDeps,
  proposal: AiProposal,
  target: TFile,
): Promise<AiProposalApplyResult> {
  const { app } = deps
  const result: AiProposalApplyResult = { created: [], failed: [], logged: 0 }
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

  for (const task of proposal.tasks) {
    try {
      const file = await deps.createTask(task.name, task.date ?? deps.today())
      if (proposal.target.kind === 'project') {
        await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) =>
          applyProjectLink(frontmatter, target.basename),
        )
      } else {
        await setNoteGoal(app, file, target)
      }
      if (task.memo) {
        const memo = task.memo
        await app.vault.process(file, (content) => `${content.replace(/\n*$/, '\n')}\n${memo}\n`)
      }
      result.created.push(file)
    } catch (error) {
      result.failed.push({ name: task.name, reason: reason(error) })
    }
  }

  if (proposal.target.kind !== 'goal') return result

  const repository = new GoalRepository(app, deps.goalFolder)
  for (const goal of proposal.goals) {
    try {
      const file = await repository.create({ name: goal.name, parent: target, due: goal.due, headings: deps.headings })
      await app.vault.process(file, (content) =>
        fillSection(fillSection(content, deps.headings.purpose, goal.purpose), deps.headings.successLine, goal.successLine),
      )
      result.created.push(file)
    } catch (error) {
      result.failed.push({ name: goal.name, reason: reason(error) })
    }
  }

  if (proposal.log.length > 0) {
    try {
      const lines = logLines(proposal.log)
      await app.vault.process(target, (content) => `${content.replace(/\n*$/, '\n')}\n${lines}\n`)
      result.logged = proposal.log.length
    } catch (error) {
      result.failed.push({ name: target.basename, reason: reason(error) })
    }
  }

  return result
}
