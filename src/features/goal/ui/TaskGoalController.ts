import { notifyNoteChanged, requireTaskNote } from '@/services/taskNoteIdentity'
import { Notice, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChuteSettings, TaskInstance } from '@/types'
import { goalName } from '../GoalConfig'
import { GoalRepository } from '../GoalRepository'
import { readLinkedGoal, resolveTaskGoal } from '../EffectiveGoal'
import { goalFolderForUi, setNoteGoal, waitForIndexed } from '../GoalLinks'
import { GoalPickerModal } from './GoalPickerModal'
import { goalTemplateHeadings } from '../registerGoalCommands'

export interface TaskGoalSummary {
  goalName: string
  /** Set when the goal comes from the task's project. */
  inheritedFromProject: string | null
}

/** The task side of goals (LEV-421): the ⚙ menu picker and the row mark. */
export class TaskGoalController {
  constructor(
    private readonly app: App,
    private readonly getSettings: () => TaskChuteSettings,
    private readonly onChanged: () => void,
  ) {}

  isAvailable(): boolean {
    return goalFolderForUi(this.getSettings()) !== null
  }

  describe(inst: TaskInstance): TaskGoalSummary | null {
    const folder = goalFolderForUi(this.getSettings())
    if (!folder || !inst.task.path) return null
    try {
      const resolved = resolveTaskGoal(this.app, inst.task.path, this.frontmatterOf(inst), folder)
      if (!resolved) return null
      return {
        goalName: goalName(resolved.goal.basename),
        inheritedFromProject: resolved.source === 'project' ? resolved.project?.basename ?? null : null,
      }
    } catch (error) {
      console.warn('[Goals] Could not resolve the task goal', error)
      return null
    }
  }

  showPicker(inst: TaskInstance): void {
    const folder = goalFolderForUi(this.getSettings())
    const file = inst.task.file ?? this.app.vault.getAbstractFileByPath(inst.task.path)
    if (!folder || !(file instanceof TFile)) return
    const frontmatter = this.frontmatterOf(inst)
    const own = readLinkedGoal(this.app, file.path, frontmatter, folder)
    const resolved = resolveTaskGoal(this.app, file.path, frontmatter, folder)
    new GoalPickerModal(this.app, {
      displayTitle: inst.task.displayTitle ?? inst.task.name,
      goals: new GoalRepository(this.app, folder).list(),
      currentGoalPath: own?.path ?? null,
      inheritedFrom:
        resolved?.source === 'project'
          ? { projectName: resolved.project?.basename ?? '', goalName: goalName(resolved.goal.basename) }
          : null,
      onSubmit: async (goalPath) => {
        const goal = goalPath ? this.app.vault.getAbstractFileByPath(goalPath) : null
        await this.link(inst, file, goal instanceof TFile ? goal : null)
      },
      onCreate: async (name) => {
        let goal: TFile
        try {
          goal = await new GoalRepository(this.app, folder).create({
            name,
            parent: null,
            due: null,
            headings: goalTemplateHeadings(),
          })
        } catch (error) {
          console.error('[Goals] Failed to create a goal from the picker', error)
          new Notice(t('goals.picker.createFailed', 'Could not create the goal.'))
          return
        }
        new Notice(t('goals.notices.created', 'Created the goal "{name}".', { name: goalName(goal.basename) }), 2000)
        await this.link(inst, file, goal)
      },
    }).open()
  }

  private async link(inst: TaskInstance, file: TFile, goal: TFile | null): Promise<void> {
    try {
      const indexed = waitForIndexed(this.app, file.path)
      await setNoteGoal(this.app, file, goal, fields => requireTaskNote(this.app, inst.task, fields, inst, file))
      await indexed
    } catch (error) {
      if (notifyNoteChanged(error)) return
      console.error('[Goals] Failed to set the task goal', error)
      new Notice(t('goals.notices.linkFailed', 'Could not change the goal.'))
      return
    }
    this.onChanged()
  }

  private frontmatterOf(inst: TaskInstance): Record<string, unknown> | undefined {
    const file = inst.task.file
    return (file instanceof TFile ? this.app.metadataCache.getFileCache(file)?.frontmatter : undefined) ??
      inst.task.frontmatter
  }
}
