import { FileSystemAdapter, Notice, Platform, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOAL_TREE, type TaskChutePluginLike } from '@/types'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { ProUpgradeModal, proUpgradeTitle } from '@/features/license/ui/ProUpgradeModal'
import { shouldOfferProUpgrade } from '@/features/license/ui/ProUpgradePrompt'
import { revealView } from '@/utils/showLeaf'
import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'
import { GOAL_DUE_KEY, GOAL_PARENT_KEY, GOAL_STATUS_KEY, getGoalFolderPath } from './GoalConfig'
import { GOAL_LINK_KEY } from './EffectiveGoal'
import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS, collectGoalChain, extractSection } from './GoalPath'
import { GoalRepository } from './GoalRepository'
import { fillPrompt, goalSessionPrompts } from './goalSessionPrompts'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'
import { goalTemplateHeadings } from './registerGoalCommands'
import { AI_PROPOSAL_VERSION } from './proposal/AiProposal'
import { confirmAiProposal } from './proposal/AiProposalModal'
import { ensureProposalInbox, newProposalPath, watchProposal } from './proposal/ProposalInbox'
import { receiveProposal } from './proposal/receiveProposal'

/**
 * Goal sessions: a Claude Code session about one goal,
 * opened in the terminal under the goal tree. It is not an AI task: no task
 * note, no timer, nothing in the task list. Each goal row's "AI ▾" has two:
 * "Advance" (move it forward: split it, put down tasks, write what was found
 * out into the note) and "Brainstorm" (talk it through, propose child goals,
 * then one thing to do first today). Both get the goal path first, like an
 * AI task does.
 *
 * The session runs in manual mode (GOAL_SESSION_ARGS), so every write is shown
 * in the terminal and waits for the person's OK.
 */

type GoalSessionPlugin = Pick<TaskChutePluginLike, 'app' | 'settings' | 'manifest' | 'pathManager'> & {
  licenseManager?: { isActive: () => boolean }
  aiTaskManager?: unknown
}

interface SessionStarter {
  startAgentSession(options: {
    host: 'claude'
    cwd: string
    name: string
    prompt: string
    extraArgs?: readonly string[]
  }): Promise<{ id: string }>
  getRun?(runId: string): { status: string } | undefined
}

function sessionStarter(manager: unknown): SessionStarter | null {
  const candidate = manager as Partial<SessionStarter> | null | undefined
  return typeof candidate?.startAgentSession === 'function' ? (candidate as SessionStarter) : null
}

/** Why a goal session can't be used here, or null when it can (or the Pro dialog explains it). */
export function goalSessionUnavailableReason(plugin: GoalSessionPlugin): string | null {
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
export function offerProForGoalSession(plugin: GoalSessionPlugin): boolean {
  if (!shouldOfferProUpgrade(plugin)) return false
  new ProUpgradeModal(plugin.app, {
    pluginId: plugin.manifest.id,
    title: proUpgradeTitle(),
    message: t('goals.brainstorm.proMessage', 'Advancing or brainstorming a goal with AI needs TaskChute Plus Pro.'),
  }).open()
  return true
}

/**
 * Manual mode: every write the AI wants to make waits for the person's OK.
 * This is what keeps a session from writing or deleting on its own; the
 * prompt's "do not delete" is only a request. Keep it fixed here, apart from
 * the execution mode an AI task is set to.
 */
export const GOAL_SESSION_ARGS: readonly string[] = ['--permission-mode', 'manual']

/**
 * What a goal session is for: "advance" moves the goal one step forward with
 * the person, "brainstorm" talks it through and proposes child goals.
 */
export type GoalSessionMode = 'advance' | 'brainstorm'

export interface GoalPromptInput {
  goalName: string
  /** The goal note as the AI should open it (absolute when known). */
  goalNotePath: string
  /** The goals folder, where child goal notes go (absolute when known). */
  goalsFolderPath: string
  /** The task folder, where new TaskChute tasks go (absolute when known). */
  taskFolderPath: string
  headings: { purpose: string; successLine: string }
  /** The goal path block (top-level goal down to this one), put first when given. */
  goalPath?: string | null
}

function goalVars(input: GoalPromptInput): Record<string, string> {
  return {
    name: input.goalName,
    path: input.goalNotePath,
    folder: input.goalsFolderPath,
    taskFolder: input.taskFolderPath,
    purpose: input.headings.purpose,
    successLine: input.headings.successLine,
    parentKey: GOAL_PARENT_KEY,
    statusKey: GOAL_STATUS_KEY,
    due: GOAL_DUE_KEY,
    linkKey: GOAL_LINK_KEY,
  }
}

/**
 * The goal path first, then the line that marks what was copied from notes
 * as material rather than instructions, then the request itself.
 */
function compose(goalPath: string | null | undefined, lines: string[]): string {
  const body = [goalSessionPrompts().session.quoted, '', ...lines]
  return goalPath ? [goalPath, '', '---', '', ...body].join('\n') : body.join('\n')
}

/** A goal session's first message: the mode's own lines between the ones both share. */
function goalPrompt(input: GoalPromptInput, mode: GoalSessionMode): string {
  const prompts = goalSessionPrompts()
  const { session } = prompts
  const own = prompts[mode]
  const v = goalVars(input)
  const steps =
    mode === 'advance'
      ? [prompts.advance.split, prompts.advance.tasks, prompts.advance.log, prompts.advance.done]
      : [prompts.brainstorm.questions, prompts.brainstorm.children, prompts.brainstorm.write, prompts.brainstorm.today]
  return compose(input.goalPath, [
    fillPrompt(own.intro, v),
    fillPrompt(session.note, v),
    '',
    fillPrompt(session.readGoal, { then: own.readThen }),
    ...steps,
    session.keepGoals,
    session.ask,
    '',
    session.formatTitle,
    fillPrompt(session.formatGoal, v),
    fillPrompt(session.formatTask, v),
  ])
}

/** "Advance": decide the next step, split it, put down tasks, log with the date. */
export function advancePrompt(input: GoalPromptInput): string {
  return goalPrompt(input, 'advance')
}

/** "Brainstorm": talk it through, propose child goals, then one thing to do today. */
export function brainstormPrompt(input: GoalPromptInput): string {
  return goalPrompt(input, 'brainstorm')
}

function vaultBasePath(app: App): string | null {
  const adapter = app.vault.adapter
  if (!(adapter instanceof FileSystemAdapter)) return null
  return adapter.getBasePath().replace(/[\\/]+$/, '')
}

function absolute(base: string | null, relative: string): string {
  if (base === null) return relative
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return `${base}${separator}${relative.split('/').join(separator)}`
}

/** The goal tree's way to show a session in its terminal pane. */
interface GoalSessionHost {
  showAgentRun(runId: string): void
}

/**
 * The goal path of a goal itself — the top-level goal down to `goal` — as
 * the block AI tasks get, with absolute note paths. Null when it can't be read.
 */
export async function goalPathBlockFor(
  app: App,
  goal: TFile,
  goalFolder: string | null,
  base: string | null,
): Promise<string | null> {
  try {
    const repository = new GoalRepository(app, goalFolder ?? goal.parent?.path ?? '')
    const chain = collectGoalChain(goal, (note) => repository.read(note).parent).reverse()
    const entries = []
    for (const note of chain) {
      const content = await app.vault.cachedRead(note)
      entries.push({
        name: note.basename,
        purpose: extractSection(content, PURPOSE_HEADINGS),
        successLine: extractSection(content, SUCCESS_LINE_HEADINGS),
        notePath: absolute(base, note.path),
      })
    }
    return buildGoalPathBlock(entries, { subject: 'goal' })?.text ?? null
  } catch (error) {
    console.warn('[Goals] Could not read the goal path', error)
    return null
  }
}

/**
 * Starts a goal session ("advance" or "brainstorm") for `goal` and shows it
 * in the goal tree's terminal (opening the goal tree when it is not open).
 * Returns the run id, or null when it could not start (the person is told why).
 */
export async function startGoalSession(
  plugin: GoalSessionPlugin,
  goal: TFile,
  headings: { purpose: string; successLine: string },
  mode: GoalSessionMode = 'brainstorm',
): Promise<string | null> {
  const manager = readySessionStarter(plugin)
  if (!manager) return null
  const app = plugin.app
  const base = vaultBasePath(app)
  const folder = getGoalFolderPath(plugin.settings) ?? goal.parent?.path ?? ''
  const name =
    mode === 'advance'
      ? t('goals.advance.sessionName', 'Advance goal - {name}', { name: goal.basename })
      : t('goals.brainstorm.sessionName', 'Brainstorm goal - {name}', { name: goal.basename })
  const promptInput: GoalPromptInput = {
    goalName: goal.basename,
    goalNotePath: absolute(base, goal.path),
    goalsFolderPath: absolute(base, folder),
    taskFolderPath: absolute(base, plugin.pathManager.getTaskFolderPath()),
    headings,
    goalPath: await goalPathBlockFor(app, goal, getGoalFolderPath(plugin.settings), base),
  }
  return runInGoalTree(plugin, manager, name, mode === 'advance' ? advancePrompt(promptInput) : brainstormPrompt(promptInput))
}

/** Checks Pro and AI, then returns the manager that starts sessions (or null, with the person told why). */
function readySessionStarter(plugin: GoalSessionPlugin): SessionStarter | null {
  if (offerProForGoalSession(plugin)) return null
  const reason = goalSessionUnavailableReason(plugin)
  if (reason) {
    new Notice(reason)
    return null
  }
  // A retained manager without startAgentSession is not adopted
  // (AiTaskManagerApi), so this is only a safety net.
  const manager = sessionStarter(plugin.aiTaskManager)
  if (!manager) {
    new Notice(
      t(
        'goals.brainstorm.reloadNeeded',
        'TaskChute was updated while Obsidian was open. Reload Obsidian (or restart it) to work on goals with AI.',
      ),
    )
    return null
  }
  return manager
}

export interface ProjectAdvancePromptInput {
  projectName: string
  /** The project note as the AI should open it (absolute when known). */
  projectNotePath: string
  /** The note with the project's AI instructions, when it has one. */
  instructionsPath?: string | null
  /** The goal the project is linked to, when it is. */
  goalName?: string | null
  /** The project's open tasks as they are now (names), so the AI does not repeat them. */
  existingTasks: readonly string[]
  /** The goal path block (top-level goal down to the project's goal), put first when given. */
  goalPath?: string | null
  /** The file the AI writes its proposal to (absolute when known). */
  proposalPath: string
}

/** An example proposal for the prompt, so the AI sees the exact shape. */
function proposalExample(projectName: string): string {
  return JSON.stringify(
    {
      version: AI_PROPOSAL_VERSION,
      target: { kind: 'project', name: projectName },
      tasks: [{ name: '…', date: 'YYYY-MM-DD', memo: null }],
    },
    null,
    2,
  )
}

/**
 * "Advance" on a project: the AI reads the project, its instructions, the
 * goal path and the tasks it has, and proposes the next tasks. On the
 * person's OK it writes them as a proposal file; the plugin shows it and
 * makes the task notes (receiveProposal), so the AI writes no note itself.
 */
export function projectAdvancePrompt(input: ProjectAdvancePromptInput): string {
  const { session, projectAdvance: p } = goalSessionPrompts()
  const v: Record<string, string> = {
    name: input.projectName,
    path: input.projectNotePath,
    instructions: input.instructionsPath ?? '',
    goal: input.goalName ?? '',
    proposalPath: input.proposalPath,
  }
  // One line each, so a name cannot break the list or start a line of its own.
  const tasks = input.existingTasks.map((name) => `  - ${name.replace(/\s+/g, ' ').trim()}`)
  return compose(input.goalPath, [
    fillPrompt(p.intro, v),
    fillPrompt(p.note, v),
    ...(input.instructionsPath ? [fillPrompt(p.instructions, v)] : []),
    ...(input.goalName ? [fillPrompt(p.goal, v)] : []),
    '',
    p.read,
    p.split,
    p.dates,
    fillPrompt(p.proposal, v),
    p.keep,
    session.ask,
    ...(tasks.length > 0 ? ['', p.existing, ...tasks] : []),
    '',
    p.proposalTitle,
    '```json',
    proposalExample(input.projectName),
    '```',
  ])
}

/**
 * Starts "Advance" for a project and shows it in the goal tree's terminal.
 * Returns the run id, or null when it could not start (the person is told why).
 */
export async function startProjectAdvance(
  plugin: GoalSessionPlugin,
  project: TFile,
  options: {
    goal: TFile | null
    existingTasks: readonly string[]
    /** Makes a task note (TaskCreationService.createTaskFile), for the proposal the AI hands back. */
    createTask: (name: string, date: string) => Promise<TFile>
  },
): Promise<string | null> {
  const manager = readySessionStarter(plugin)
  if (!manager) return null
  const app = plugin.app
  const base = vaultBasePath(app)
  const proposalPath = newProposalPath()
  try {
    await ensureProposalInbox(app.vault.adapter)
  } catch (error) {
    console.error('[Goals] Could not make the proposal inbox', error)
    new Notice(t('goals.brainstorm.failed', 'Could not start working on the goal with AI.'))
    return null
  }
  let instructionsPath: string | null = null
  try {
    const note = new ProjectInstructionsStore(app).findNote(project)
    instructionsPath = note ? absolute(base, note.path) : null
  } catch {
    instructionsPath = null
  }
  const prompt = projectAdvancePrompt({
    projectName: project.basename,
    projectNotePath: absolute(base, project.path),
    instructionsPath,
    goalName: options.goal?.basename ?? null,
    existingTasks: options.existingTasks,
    goalPath: options.goal ? await goalPathBlockFor(app, options.goal, getGoalFolderPath(plugin.settings), base) : null,
    proposalPath: absolute(base, proposalPath),
  })
  const name = t('goals.projectAdvance.sessionName', 'Advance project - {name}', { name: project.basename })
  const runId = await runInGoalTree(plugin, manager, name, prompt)
  if (!runId) return null

  // One proposal at a time: a revised one waits until the screen for the last one closes.
  let queue: Promise<unknown> = Promise.resolve()
  watchProposal({
    adapter: app.vault.adapter,
    path: proposalPath,
    isAlive: () => isRunAlive(manager, runId),
    onProposal: (text) => {
      queue = queue.then(() =>
        receiveProposal(
          {
            app,
            createTask: options.createTask,
            goalFolder: getGoalFolderPath(plugin.settings) ?? '',
            headings: goalTemplateHeadings(),
            confirm: (proposal) => confirmAiProposal(app, proposal),
          },
          text,
          project,
          'project',
        ).catch((error) => console.error('[Goals] Could not make the proposed notes', error)),
      )
    },
  })
  return runId
}

/** Whether the session is still going; true when the manager cannot tell (the watch then ends with the plugin). */
function isRunAlive(manager: SessionStarter, runId: string): boolean {
  if (typeof manager.getRun !== 'function') return true
  const status = manager.getRun(runId)?.status
  return status === 'starting' || status === 'running' || status === 'stopping'
}

/** Opens (or shows) the goal tree, starts the session there and shows it in its terminal. */
async function runInGoalTree(
  plugin: GoalSessionPlugin,
  manager: SessionStarter,
  name: string,
  prompt: string,
): Promise<string | null> {
  const app = plugin.app
  const base = vaultBasePath(app)
  // The goal tree first, so the session opens where the person is looking.
  const leaf = await revealView(app.workspace, VIEW_TYPE_GOAL_TREE)

  try {
    const record = await manager.startAgentSession({
      host: 'claude',
      cwd: base ?? '',
      name,
      prompt,
      extraArgs: GOAL_SESSION_ARGS,
    })
    ;(leaf.view as unknown as Partial<GoalSessionHost>).showAgentRun?.(record.id)
    return record.id
  } catch (error) {
    console.error('[Goals] Could not start the goal session', error)
    new Notice(t('goals.brainstorm.failed', 'Could not start working on the goal with AI.'))
    return null
  }
}
