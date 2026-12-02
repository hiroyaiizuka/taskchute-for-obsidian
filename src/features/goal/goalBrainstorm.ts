import { FileSystemAdapter, Notice, Platform, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
import { formatDate } from '@/utils/date'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { ProUpgradeModal, proUpgradeTitle } from '@/features/license/ui/ProUpgradeModal'
import { shouldOfferProUpgrade } from '@/features/license/ui/ProUpgradePrompt'
import { showLeaf } from '@/utils/showLeaf'
import { GOAL_DUE_KEY } from './GoalConfig'
import { setNoteGoal, waitForIndexed } from './GoalLinks'

/**
 * "Create goal ▾ → Brainstorm with AI" (LEV-433, the first step): the goal
 * note is made as usual, then an AI task "Refine goal - <name>" talks it
 * through with the person in the terminal under the task list, and writes
 * what they agree on into that one note.
 *
 * The AI may write only the goal note. The prompt names it as the one file
 * to write, and the task runs in manual mode, so every write is shown in the
 * terminal and waits for the person's OK. (A note's own arguments can't
 * pre-approve files: only what the task modal writes reaches the CLI, LEV-386.)
 */

type BrainstormPlugin = Pick<TaskChutePluginLike, 'app' | 'settings' | 'manifest' | 'pathManager'> & {
  licenseManager?: { isActive: () => boolean }
  aiTaskManager?: unknown
}

/** Why "Brainstorm with AI" can't be used here, or null when it can. */
export function brainstormUnavailableReason(plugin: BrainstormPlugin): string | null {
  if (!Platform.isDesktop) {
    return t('goals.brainstorm.desktopOnly', 'AI runs only in the desktop app.')
  }
  if (shouldOfferProUpgrade(plugin)) return null // the Pro dialog explains it
  if (!isAiTaskFeatureAvailable(plugin)) {
    return t('goals.brainstorm.aiOff', 'Turn on AI tasks in the settings first.')
  }
  return null
}

/** Shows the Pro dialog when the person has no license; true when it did. */
export function offerProForBrainstorm(plugin: BrainstormPlugin): boolean {
  if (!shouldOfferProUpgrade(plugin)) return false
  new ProUpgradeModal(plugin.app, {
    pluginId: plugin.manifest.id,
    title: proUpgradeTitle(),
    message: t('goals.brainstorm.proMessage', 'Brainstorming a goal with AI needs TaskChute Plus Pro.'),
  }).open()
  return true
}

/** Manual mode: every write the AI wants to make waits for the person's OK. */
export const BRAINSTORM_ARGS: readonly string[] = ['--permission-mode', 'manual']

export interface BrainstormPromptInput {
  goalName: string
  /** The goal note as the AI should open it (absolute when known). */
  goalNotePath: string
  headings: { purpose: string; successLine: string }
}

/** The first message: what to do, in which order, and the one file it may write. */
export function brainstormPrompt(input: BrainstormPromptInput): string {
  const vars = {
    name: input.goalName,
    path: input.goalNotePath,
    purpose: input.headings.purpose,
    successLine: input.headings.successLine,
    due: GOAL_DUE_KEY,
  }
  return [
    t('goals.brainstorm.prompt.intro', 'Refine the goal "{name}" together with me, by talking it through.', vars),
    t('goals.brainstorm.prompt.note', 'Goal note: {path}', vars),
    '',
    t('goals.brainstorm.prompt.stepsTitle', 'How to proceed:'),
    t('goals.brainstorm.prompt.step1', '1. First ask me about the purpose, the success line and the due date, one question at a time, in plain text rather than a multiple-choice menu (I want to answer freely).', vars),
    t('goals.brainstorm.prompt.step2', '2. From my answers, propose a short "{purpose}" and "{successLine}".', vars),
    t(
      'goals.brainstorm.prompt.step3',
      '3. Once I say OK, write them under the "## {purpose}" and "## {successLine}" headings of the goal note. When a due date is decided, write it to the frontmatter key `{due}` as YYYY-MM-DD.',
      vars,
    ),
    t('goals.brainstorm.prompt.step4', '4. Finally, list what you wrote to the note.', vars),
    '',
    t('goals.brainstorm.prompt.rulesTitle', 'Rules:'),
    t(
      'goals.brainstorm.prompt.rule1',
      '- The only file you may write is the goal note above. Do not create, change or delete any other file (reading is fine).',
      vars,
    ),
    t(
      'goals.brainstorm.prompt.rule2',
      '- In the goal note, change no frontmatter other than `{due}`, and do not delete the text of other sections.',
      vars,
    ),
  ].join('\n')
}

function vaultAbsolutePath(app: App, relative: string): string | null {
  const adapter = app.vault.adapter
  if (!(adapter instanceof FileSystemAdapter)) return null
  const base = adapter.getBasePath().replace(/[\\/]+$/, '')
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return `${base}${separator}${relative.split('/').join(separator)}`
}

interface TaskListView {
  reloadTasksAndRestore(options?: unknown): Promise<void>
  startInstance(inst: unknown): Promise<void>
  taskInstances?: Array<{ task: { path?: string; file?: TFile | null } }>
}

/**
 * Makes the "Refine goal" AI task for `goal` and starts it the way the play
 * button does, so its terminal opens under the task list.
 */
export async function startGoalBrainstorm(
  plugin: BrainstormPlugin,
  goal: TFile,
  headings: { purpose: string; successLine: string },
): Promise<TFile | null> {
  const app = plugin.app
  const absolute = vaultAbsolutePath(app, goal.path)
  const name = t('goals.brainstorm.taskName', 'Refine goal - {name}', { name: goal.basename })
  let task: TFile
  try {
    task = await new TaskCreationService({ app, pathManager: plugin.pathManager }).createTaskFile(
      name,
      formatDate(new Date()),
      undefined,
      {
        aiTask: {
          host: 'claude',
          args: [...BRAINSTORM_ARGS],
          prompt: brainstormPrompt({ goalName: goal.basename, goalNotePath: absolute ?? goal.path, headings }),
        },
      },
    )
    await setNoteGoal(app, task, goal)
    await waitForIndexed(app, task.path)
  } catch (error) {
    console.error('[Goals] Could not make the brainstorm task', error)
    new Notice(t('goals.brainstorm.failed', 'Could not start brainstorming with AI.'))
    return null
  }

  const workspace = app.workspace
  let leaf = workspace.getLeavesOfType(VIEW_TYPE_TASKCHUTE)[0]
  if (!leaf) {
    leaf = workspace.getLeaf('tab')
    await leaf.setViewState({ type: VIEW_TYPE_TASKCHUTE, active: true })
  }
  await showLeaf(workspace, leaf)
  const view = leaf.view as unknown as TaskListView
  try {
    await view.reloadTasksAndRestore()
    const inst = view.taskInstances?.find((candidate) => (candidate.task.file?.path ?? candidate.task.path) === task.path)
    if (!inst) throw new Error(`The task list has no "${task.path}"`)
    await view.startInstance(inst)
  } catch (error) {
    console.error('[Goals] Could not start the brainstorm task', error)
    new Notice(t('goals.brainstorm.startFailed', 'Made the task "{name}". Start it from the task list.', { name }))
  }
  return task
}
