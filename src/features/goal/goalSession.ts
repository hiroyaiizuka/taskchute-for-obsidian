import { FileSystemAdapter, Notice, Platform, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOAL_TREE, type TaskChutePluginLike } from '@/types'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import type { AiTaskHost } from '@/features/ai-task/types'
import { ProUpgradeModal, proUpgradeTitle } from '@/features/license/ui/ProUpgradeModal'
import { shouldOfferProUpgrade } from '@/features/license/ui/ProUpgradePrompt'
import { revealView } from '@/utils/showLeaf'
import { joinVaultPath } from '@/utils/vaultPath'
import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'
import { getGoalFolderPath, goalName } from './GoalConfig'
import { getEnabledAiHosts } from '@/features/ai-task/config/enabledAgents'
import { pickedLaunch, type AiLaunchChoice, type PickedReferencesCheck } from '@/features/ai-task/config/aiLaunchChoice'
import { canUsePickedLaunch, checkPickedEffort, notifyPickChanged, notifyPickUnavailable } from './pickedLaunchSupport'
import { noteRevision, type NoteRevision } from './pickedReferences'
import { defaultAiLaunch } from './defaultAiLaunch'
import { projectName } from '@/features/project/projectName'
import { readGoalPathEntries } from './GoalPath'
import { fillPrompt, goalSessionPrompts } from './goalSessionPrompts'
import { stripFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf, type PickedProject } from '@/features/project/instructions/ProjectInstructionsStore'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { goalTemplateHeadings } from './registerGoalCommands'
import { AI_PROPOSAL_VERSION, type AiProposal, type AiProposalTargetKind, type AiProposalUpdate } from './proposal/AiProposal'
import type { AiProposalApplyResult } from './proposal/AiProposalApplier'
import { openWrittenNotes } from './proposal/openWrittenNotes'
import { proposalStateFor } from './proposal/proposalState'
import { claimSession, ensureProposalInbox, newProposalPath, readWrittenRecord, saveWrittenRecord, watchProposal } from './proposal/ProposalInbox'
import { receiveProposal, type ProjectUpdateApproval } from './proposal/receiveProposal'
import { proposalRetry } from './proposal/proposalRetry'
import { sessionTaskStarter, startSessionTask, type SessionTaskPlugin, type SessionTaskStart } from './sessionTask'
import { generateTaskId } from '@/services/TaskIdManager'

/**
 * Goal sessions: an AI session about one goal or project ("Advance" or
 * "Brainstorm"), in the terminal under the goal tree. It runs as an AI task
 * of the day where the runtime can (LEV-607, see sessionTask). The AI writes
 * no note itself; it hands back a proposal file, and the plugin writes it.
 */

export type GoalSessionPlugin = Pick<TaskChutePluginLike, 'app' | 'settings' | 'manifest' | 'pathManager'> & SessionTaskPlugin & {
  licenseManager?: { isActive: () => boolean }
  aiTaskManager?: unknown
  /** Plugin.register: runs the callback when the plugin unloads. */
  register?: (callback: () => void) => void
}

interface SessionStarter {
  startAgentSession(options: {
    host: AiTaskHost
    cwd: string
    name: string
    prompt: string
    extraArgs?: readonly string[]
  }): Promise<{ id: string }>
  getRun?(runId: string): { status: string; cliEndedAt?: number } | undefined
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
 * What a goal session is for: "advance" moves the goal one step forward with
 * the person, "brainstorm" talks it through and proposes child goals.
 */
export type GoalSessionMode = 'advance' | 'brainstorm'

export interface GoalPromptInput {
  goalName: string
  /** The goal note as the AI should open it (absolute when known). */
  goalNotePath: string
  /** The goal path block (top-level goal down to this one), put first when given. */
  goalPath?: string | null
  /** The file the AI writes its proposal to (absolute when known). */
  proposalPath: string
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
  const v = { name: input.goalName, path: input.goalNotePath, proposalPath: input.proposalPath }
  const steps =
    mode === 'advance'
      ? [prompts.advance.split, prompts.advance.tasks, prompts.advance.done]
      : [prompts.brainstorm.questions, prompts.brainstorm.children, prompts.brainstorm.write, prompts.brainstorm.today]
  return compose(input.goalPath, [
    fillPrompt(own.intro, v),
    fillPrompt(session.note, v),
    '',
    fillPrompt(session.readGoal, { then: own.readThen }),
    ...steps,
    session.confirmNotes,
    session.approvedNotes,
    session.goalUpdate,
    session.goalLimits,
    fillPrompt(session.proposal, v),
    session.keepFiles,
    session.ask,
    '',
    ...proposalForm(proposalExample('goal', input.goalName, { purpose: '…', successLine: '…' })),
  ])
}

/** "Advance": decide the next step, split it into child goals and tasks, log with the date. */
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
  return base === null ? relative : joinVaultPath(base, relative)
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
    const entries = (await readGoalPathEntries(app, goal, goalFolder ?? goal.parent?.path ?? '')).map((entry) => ({
      ...entry,
      notePath: absolute(base, entry.notePath),
    }))
    return buildGoalPathBlock(entries, { subject: 'goal' })?.text ?? null
  } catch (error) {
    console.warn('[Goals] Could not read the goal path', error)
    return null
  }
}

/**
 * Starts a goal session ("advance" or "brainstorm") for `goal` and shows it
 * in the terminal of `hostView` — the tree unless said otherwise (the goal
 * screen shows its own), opened when it is not open.
 * Returns the run id, or null when it could not start (the person is told why).
 */
export async function startGoalSession(
  plugin: GoalSessionPlugin,
  goal: TFile,
  mode: GoalSessionMode = 'brainstorm',
  options: { hostView?: string; choice?: AiLaunchChoice } = {},
): Promise<string | null> {
  const manager = readySessionStarter(plugin)
  if (!manager) return null
  const app = plugin.app
  const base = vaultBasePath(app)
  return startProposalSession(plugin, manager, goal, 'goal', options.hostView ?? VIEW_TYPE_GOAL_TREE, async (proposalPath) => {
    const input: GoalPromptInput = {
      goalName: goal.basename,
      goalNotePath: absolute(base, goal.path),
      goalPath: await goalPathBlockFor(app, goal, getGoalFolderPath(plugin.settings), base),
      proposalPath: absolute(base, proposalPath),
    }
    return mode === 'advance'
      ? {
          name: t('goals.advance.sessionName', 'Advance goal - {name}', { name: goalName(goal.basename) }),
          prompt: advancePrompt(input),
        }
      : {
          name: t('goals.brainstorm.sessionName', 'Brainstorm goal - {name}', { name: goalName(goal.basename) }),
          prompt: brainstormPrompt(input),
        }
  }, options.choice)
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
  /** The project's memory note (MEMORY.md), when it exists. */
  memoryPath?: string | null
  /** The project's sources folder (sources/), when it exists. */
  sourcesPath?: string | null
  /** The goal the project is linked to, when it is. */
  goalName?: string | null
  /** The project's open tasks as they are now (names), so the AI does not repeat them. */
  existingTasks: readonly string[]
  /** The goal path block (top-level goal down to the project's goal), put first when given. */
  goalPath?: string | null
  /** The file the AI writes its proposal to (absolute when known). */
  proposalPath: string
}

export interface ProjectBrainstormPromptInput extends ProjectAdvancePromptInput {
  /** The project was made just now ("Create with AI"). */
  creating?: boolean
  /** True when creating and AGENTS.md already has instructions. */
  hasInstructions?: boolean
  /** The template its note was made from (absolute when known). */
  templatePath?: string | null
}

/** An example proposal for the prompt, so the AI sees the exact shape. */
function proposalExample(kind: AiProposalTargetKind, name: string, update?: AiProposalUpdate): string {
  return JSON.stringify(
    {
      version: AI_PROPOSAL_VERSION,
      target: { kind, name },
      ...(update ? { update } : {}),
      tasks: [{ name: '…', date: 'YYYY-MM-DD', memo: null }],
      ...(kind === 'goal'
        ? {
            goals: [{ name: '…', due: 'YYYY-MM-DD', purpose: '…', successLine: '…' }],
            log: [{ date: 'YYYY-MM-DD', text: '…' }],
          }
        : {}),
    },
    null,
    2,
  )
}

function proposalForm(example: string): string[] {
  return [goalSessionPrompts().session.proposalTitle, '```json', example, '```']
}

/** The open tasks, one line each, so a name cannot break the list or start a line of its own. */
function existingTaskLines(names: readonly string[]): string[] {
  if (names.length === 0) return []
  const tasks = names.map((name) => `  - ${name.replace(/\s+/g, ' ').trim()}`)
  return ['', goalSessionPrompts().projectAdvance.existing, ...tasks]
}

function projectVars(input: ProjectBrainstormPromptInput): Record<string, string> {
  return {
    name: input.projectName,
    path: input.projectNotePath,
    instructions: input.instructionsPath ?? '',
    memory: input.memoryPath ?? '',
    sources: input.sourcesPath ?? '',
    goal: input.goalName ?? '',
    proposalPath: input.proposalPath,
    template: input.templatePath ?? '',
  }
}

/** The project note, its instructions, memory, sources and goal: what both project sessions open with. */
function projectHead(input: ProjectBrainstormPromptInput, intro: string): string[] {
  const p = goalSessionPrompts().projectAdvance
  const v = projectVars(input)
  return [
    fillPrompt(intro, v),
    fillPrompt(p.note, v),
    ...(input.instructionsPath ? [fillPrompt(p.instructions, v)] : []),
    ...(input.memoryPath ? [fillPrompt(p.memory, v)] : []),
    ...(input.sourcesPath ? [fillPrompt(p.sources, v)] : []),
    ...(input.goalName ? [fillPrompt(p.goal, v)] : []),
  ]
}

/**
 * "Advance" on a project: the AI reads the project, its instructions, the
 * goal path and the tasks it has, and proposes the next tasks. On the
 * person's OK it writes them as a proposal file; the plugin shows it and
 * makes the task notes (receiveProposal), so the AI writes no note itself.
 */
export function projectAdvancePrompt(input: ProjectAdvancePromptInput): string {
  const { session, projectAdvance: p } = goalSessionPrompts()
  const v = projectVars(input)
  return compose(input.goalPath, [
    ...projectHead(input, p.intro),
    '',
    p.read,
    ...(input.memoryPath ? [p.readMemory] : []),
    ...(input.sourcesPath ? [p.readSources] : []),
    p.split,
    p.dates,
    session.confirmNotes,
    session.approvedNotes,
    session.projectUpdate,
    session.projectLimits,
    fillPrompt(session.projectProposal, v),
    session.keepFiles,
    session.ask,
    ...existingTaskLines(input.existingTasks),
    '',
    ...proposalForm(proposalExample('project', input.projectName, { content: '…', instructions: '…' })),
  ])
}

/**
 * "Brainstorm" on a project, and the session a project made with AI starts
 * with: talk it through, then hand back the note body, the AI instructions
 * and the next tasks as one proposal.
 */
export function projectBrainstormPrompt(input: ProjectBrainstormPromptInput): string {
  const { session, projectAdvance: p, projectBrainstorm: b } = goalSessionPrompts()
  const v = projectVars(input)
  return compose(input.goalPath, [
    ...projectHead(input, b.intro),
    ...(input.creating ? [input.hasInstructions ? b.createdNoteOnly : b.created] : []),
    ...(input.templatePath ? [fillPrompt(b.template, v)] : []),
    '',
    b.read,
    ...(input.memoryPath ? [p.readMemory] : []),
    ...(input.sourcesPath ? [p.readSources] : []),
    b.questions,
    b.tasks,
    session.confirmNotes,
    session.approvedNotes,
    session.projectUpdate,
    session.projectLimits,
    fillPrompt(session.projectProposal, v),
    session.keepFiles,
    session.ask,
    ...existingTaskLines(input.existingTasks),
    '',
    ...proposalForm(proposalExample('project', input.projectName, { content: '…', instructions: '…' })),
  ])
}

export interface GoalCreatePromptInput {
  goalName: string
  goalNotePath: string
  goalPath?: string | null
  proposalPath: string
  templatePath?: string | null
}

/** The session a goal made with AI starts with: agree on its purpose and success line, then hand them back. */
export function goalCreatePrompt(input: GoalCreatePromptInput): string {
  const { session, goalCreate: c } = goalSessionPrompts()
  const v: Record<string, string> = {
    name: input.goalName,
    path: input.goalNotePath,
    proposalPath: input.proposalPath,
    template: input.templatePath ?? '',
  }
  return compose(input.goalPath, [
    fillPrompt(c.intro, v),
    fillPrompt(session.note, v),
    c.created,
    ...(input.templatePath ? [fillPrompt(c.template, v)] : []),
    '',
    c.read,
    c.questions,
    c.write,
    fillPrompt(session.proposal, v),
    session.keepFiles,
    session.ask,
    '',
    ...proposalForm(proposalExample('goal', input.goalName, { purpose: '…', successLine: '…' })),
  ])
}

/**
 * Starts "Advance" or "Brainstorm" on a project and shows it in the goal
 * tree's terminal; the proposal the AI hands back is written at once.
 * Returns the run id, or null when it could not start (the person is told why).
 */
export async function startProjectSession(
  plugin: GoalSessionPlugin,
  project: TFile,
  options: {
    mode: GoalSessionMode
    choice?: AiLaunchChoice
    goal: TFile | null
    goalCurrent?: PickedReferencesCheck
    /** Revision captured when the AI was picked (shared with the caller, e.g. project board). */
    revision?: NoteRevision
    /** Start on the project as it is by then, not only as it was when asked: the "Edit" dialog, which has just saved it. */
    anyRevision?: boolean
    existingTasks: readonly string[]
    /** The project was made just now ("Create with AI"). */
    creating?: boolean
    templatePath?: string | null
    /** Its AGENTS.md when just written, before the project's link to it is indexed. */
    instructionsNote?: TFile | null
  },
): Promise<string | null> {
  const manager = readySessionStarter(plugin)
  if (!manager) return null
  const app = plugin.app
  const base = vaultBasePath(app)
  // The session's tab shows the name people see; the prompt keeps the note name, which the proposal's target must match.
  const shown = projectName(project.basename, app.metadataCache.getFileCache(project)?.frontmatter, plugin.settings.projectTitlePrefix ?? '')
  return startProposalSession(plugin, manager, project, 'project', VIEW_TYPE_GOAL_TREE, async (proposalPath, picked) => {
    const store = new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
    const room = await store.ensureRoom(project, options.instructionsNote, picked)
    if (room.changed) {
      notifyPickChanged()
      return null
    }
    if (room.failed) {
      new Notice(t('projectInstructions.roomFailed', 'Could not prepare the project AI folder. Starting the session anyway.'))
    } else if (room.made) {
      new Notice(t('projectInstructions.roomMade', 'Prepared the project AI folder: {path}', { path: room.made }))
    }
    let hasInstructions = false
    if (options.creating && room.instructions) {
      try {
        hasInstructions = stripFrontmatter(await app.vault.adapter.read(room.instructions)).trim().length > 0
      } catch {
        hasInstructions = false
      }
    }
    const input: ProjectBrainstormPromptInput = {
      projectName: project.basename,
      projectNotePath: absolute(base, project.path),
      instructionsPath: room.instructions ? absolute(base, room.instructions) : null,
      memoryPath: room.memory ? absolute(base, room.memory) : null,
      sourcesPath: room.sources ? absolute(base, room.sources) : null,
      goalName: options.goal?.basename ?? null,
      existingTasks: options.existingTasks,
      goalPath: options.goal ? await goalPathBlockFor(app, options.goal, getGoalFolderPath(plugin.settings), base) : null,
      proposalPath: absolute(base, proposalPath),
      creating: options.creating,
      hasInstructions,
      templatePath: options.templatePath ? absolute(base, options.templatePath) : null,
    }
    return options.mode === 'advance'
      ? {
          name: t('goals.projectAdvance.sessionName', 'Advance project - {name}', { name: shown }),
          prompt: projectAdvancePrompt(input),
        }
      : {
          name: t('goals.projectBrainstorm.sessionName', 'Brainstorm project - {name}', { name: shown }),
          prompt: projectBrainstormPrompt(input),
        }
  }, options.choice, options.goalCurrent, options.anyRevision, options.revision)
}

/** Starts the session a goal made with AI begins with, in the goal tree's terminal. */
export async function startGoalCreateSession(
  plugin: GoalSessionPlugin,
  goal: TFile,
  options: { templatePath?: string | null } = {},
): Promise<string | null> {
  const manager = readySessionStarter(plugin)
  if (!manager) return null
  const app = plugin.app
  const base = vaultBasePath(app)
  return startProposalSession(plugin, manager, goal, 'goal', VIEW_TYPE_GOAL_TREE, async (proposalPath) => ({
    name: t('goals.brainstorm.sessionName', 'Brainstorm goal - {name}', { name: goalName(goal.basename) }),
    prompt: goalCreatePrompt({
      goalName: goal.basename,
      goalNotePath: absolute(base, goal.path),
      goalPath: await goalPathBlockFor(app, goal, getGoalFolderPath(plugin.settings), base),
      proposalPath: absolute(base, proposalPath),
      templatePath: options.templatePath ? absolute(base, options.templatePath) : null,
    }),
  }))
}

/**
 * Runs a session that hands back a proposal file for `target`. Project text
 * changes wait for confirmation in Obsidian. Other items apply at once:
 * new tasks and child goals show in the goal tree, and the notes whose text
 * was written open in tabs beside `hostView`, the view whose terminal shows it.
 */
async function startProposalSession(
  plugin: GoalSessionPlugin,
  manager: SessionStarter,
  target: TFile,
  kind: AiProposalTargetKind,
  hostView: string,
  build: (proposalPath: string, picked?: PickedProject) => Promise<{ name: string; prompt: string } | null>,
  choice?: AiLaunchChoice,
  goalCurrent?: PickedReferencesCheck,
  anyRevision = false,
  existingRevision?: NoteRevision,
): Promise<string | null> {
  if (choice && !canUsePickedLaunch(manager)) return null
  const app = plugin.app
  const revision = existingRevision ?? noteRevision(app, target)
  const picked = choice && { choice, goalCurrent, anyRevision, revision }
  const pickedProject: PickedProject | undefined = picked && !anyRevision
    ? {
        revision,
        current: () =>
          revision.current() &&
          picked.goalCurrent?.() !== false &&
          picked.choice.referencesCurrent?.() !== false,
        adopt: (path, version) => {
          picked.goalCurrent?.adopt?.(path, version)
          picked.choice.referencesCurrent?.adopt?.(path, version)
        },
      }
    : undefined
  // A session that will be a task names it in its proposal path, which tells a resumed conversation its task.
  const taskId = sessionTaskStarter(plugin, manager) ? generateTaskId() : undefined
  const proposalPath = newProposalPath(Date.now(), Math.random, taskId)
  try {
    await ensureProposalInbox(app.vault.adapter)
  } catch (error) {
    console.error('[Goals] Could not make the proposal inbox', error)
    new Notice(t('goals.brainstorm.failed', 'Could not start working on the goal with AI.'))
    return null
  }
  if (picked && ((!picked.anyRevision && !picked.revision.current()) || picked.goalCurrent?.() === false || picked.choice.referencesCurrent?.() === false)) {
    notifyPickChanged()
    return null
  }
  const built = await build(proposalPath, pickedProject)
  if (!built) return null
  const runId = await runInView(plugin, manager, hostView, built.name, built.prompt, { key: kind, note: target, taskId }, picked)
  if (!runId) return null
  watchSessionProposals(plugin, manager, runId, proposalPath, target, kind, hostView)
  return runId
}

/**
 * Writes each proposal the session `runId` hands back at `proposalPath`, at
 * once (the person said OK in the terminal): new tasks and child goals show
 * in the goal tree, and the notes whose text was written open in tabs beside
 * `hostView`. Watches until the session ends, or the plugin unloads.
 */
export function watchSessionProposals(
  plugin: GoalSessionPlugin,
  manager: Pick<SessionStarter, 'getRun'>,
  runId: string,
  proposalPath: string,
  target: TFile,
  kind: AiProposalTargetKind,
  hostView: string,
  previous?: string,
  previousMtime?: number,
  inShell = false,
): void {
  const app = plugin.app
  const claim = () => claimSession(app.vault.adapter, proposalPath)
  // The list offers what is left once the CLI ended, so the shell's watch claims only what it takes.
  const release = inShell ? undefined : claim()
  if (release === null) return
  let taking: (() => void) | null = null
  const store = new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
  // Shared by every watcher of this proposal file, as when its conversation is
  // reopened from the history: what an earlier run wrote is not written again,
  // and one proposal at a time is written, a revised one after the last.
  const shared = proposalStateFor(app, proposalPath)
  // A resumed CLI can start before the previous run's final poll.
  while (shared.stopWatch) shared.stopWatch()
  shared.runs.add(runId)
  shared.taken = previous
  const anyTerminal = () => [...shared.runs].some(id => isRunAlive(manager, id, true))
  let loaded = true
  let ended = false
  const cleanups = new Set<() => void>()
  const active = () => loaded && plugin.aiTaskManager === manager
  const refresh = async () => shared.revisions.merge(await readWrittenRecord(app.vault.adapter, proposalPath))
  let processing = 0
  if (!inShell) shared.misses = 0
  const stopWatch = watchProposal({
    adapter: app.vault.adapter,
    path: proposalPath,
    previous,
    previousMtime,
    exclusive: !inShell,
    // Leave the proposal available for retry if its record cannot be read.
    beforeTake: () => refresh().then(() => {
      shared.misses = 0
      if (!inShell || ended) return
      taking = claim()
      if (!taking) throw new Error('The list is saving this proposal')
    }, error => {
      const before = shared.misses
      // The next poll retries a single miss. Without one, it counts as lasting.
      shared.misses += anyTerminal() ? 1 : 2
      if (before < 2 && shared.misses >= 2) new Notice(t('goals.proposal.unreadable'))
      throw error
    }),
    isAlive: () => inShell ? anyTerminal() : isRunAlive(manager, runId, false),
    onStop: (taken, takenMtime) => {
      shared.stopWatch = undefined
      ended = true
      for (const cleanup of cleanups) cleanup()
      cleanups.clear()
      if (release) void shared.queue.then(release, release)
      taking?.()
      // The terminal goes on as a shell, where the person may continue the conversation.
      if (loaded && !inShell && anyTerminal()) {
        watchSessionProposals(plugin, manager, runId, proposalPath, target, kind, hostView, taken, takenMtime, true)
      }
    },
    canRetry: () => processing === 0,
    onProposal: (text, consume, retry) => {
      const free = taking
      taking = null
      shared.taken = text
      processing++
      let decision: ProjectUpdateApproval | undefined
      let cancelled = false
      let deferred = false
      const pending: { kept: AiProposal | null } = { kept: null }
      shared.queue = shared.queue.then(async () => {
        const failures = proposalRetry(app.vault.adapter, proposalPath, text, previous)
        // A resumed proposal may briefly disappear while the CLI rewrites the same selection.
        const retryOnly = retry || failures.resumed ? await failures.read() : null
        const recordWrites = async (kept: AiProposal, result: AiProposalApplyResult) => {
          shared.revisions.remember(kept, result)
          // Skipping the save after one bad read would let a restart repeat what was just made.
          await refresh().catch(refresh)
          await saveWrittenRecord(app.vault.adapter, proposalPath, shared.revisions.written())
        }
        const result = await receiveProposal(
          {
            app,
            createTask: (taskName, date, options) => new TaskCreationService(plugin).createTaskFile(taskName, date, undefined, options),
            goalFolder: getGoalFolderPath(plugin.settings) ?? '',
            headings: goalTemplateHeadings(),
            readInstructions: project => store.readProposalTarget(project),
            saveInstructions: (project, text, expected) => store.saveApproved(project, text, expected, active),
            isActive: active,
            proposalCurrent: async () => await app.vault.adapter.read(proposalPath) === text,
            beforeReview: async result => {
              if (!pending.kept) return
              await failures.save(pending.kept, result)
              await recordWrites(pending.kept, result)
            },
            onProjectCancel: () => {
              cancelled = true
              decision = { content: false, instructions: false }
            },
            onProjectSelection: selection => { decision = selection },
            registerCleanup: cleanup => {
              if (ended) cleanup()
              else cleanups.add(cleanup)
              return () => cleanups.delete(cleanup)
            },
            keep: proposal => {
              const kept = shared.revisions.keepNew(proposal)
              const remaining = retryOnly ? retryOnly(kept) : { proposal: kept, deferred: false }
              pending.kept = remaining?.proposal ?? null
              deferred = remaining?.deferred ?? false
              return pending.kept ?? { ...kept, tasks: [], goals: [], log: [], update: undefined }
            },
          },
          text,
          target,
          kind,
        )
        if (!pending.kept) return
        // Only an explicit rejection can discard replacements that were never saved.
        const expectedUpdates = Object.keys(pending.kept.update ?? {}).length
        const done = !deferred && !result?.failed.length && (cancelled || (result?.updated ?? 0) === expectedUpdates)
        await failures.save(pending.kept, result, decision, done)
        if (result) await recordWrites(pending.kept, result)
        if (!active()) return
        if (done) await consume()
        if (!result || result.written.length === 0) return
        const host = app.workspace.getLeavesOfType(hostView)[0] ?? null
        await openWrittenNotes(app.workspace, result.written, host)
      }).catch((error) => console.error('[Goals] Could not make the proposed notes', error))
        .finally(() => {
          processing--
          free?.()
        })
    },
  })
  shared.stopWatch = stopWatch
  plugin.register?.(() => {
    loaded = false
    stopWatch()
  })
}

/** Whether the session is still going; true when the manager cannot tell (the watch then ends with the plugin). */
function isRunAlive(manager: Pick<SessionStarter, 'getRun'>, runId: string, inShell: boolean): boolean {
  if (typeof manager.getRun !== 'function') return true
  const run = manager.getRun(runId)
  if (!inShell && run?.cliEndedAt != null) return false
  const status = run?.status
  return status === 'starting' || status === 'running' || status === 'stopping'
}

/** Opens (or shows) `viewType`, starts the session there and shows it in its terminal. */
async function runInView(
  plugin: GoalSessionPlugin,
  manager: SessionStarter,
  viewType: string,
  name: string,
  prompt: string,
  link: SessionTaskStart['link'] & { taskId?: string },
  picked?: { choice: AiLaunchChoice; revision: NoteRevision; anyRevision: boolean; goalCurrent?: PickedReferencesCheck },
): Promise<string | null> {
  const app = plugin.app
  const base = vaultBasePath(app)
  // The view first, so the session opens where the person is looking.
  const leaf = await revealView(app.workspace, viewType)

  // Prompt construction and revealing the view both yield to vault changes.
  try {
    const session = { cwd: base ?? '', name, prompt }
    let record: { id: string }
    const asTask = sessionTaskStarter(plugin, manager)
    if (asTask) {
      let current = () => plugin.aiTaskManager === manager
      if (picked) {
        if (!canUsePickedLaunch(manager)) return null
        current = pickCurrent(plugin, manager, picked)
      }
      if (!current()) return null
      const launch = defaultAiLaunch(plugin.settings)
      const choice = picked?.choice ?? { host: launch.host, modelId: '', effort: 'automatic', mode: 'brainstorm' }
      const runId = await startSessionTask(plugin, asTask, {
        name, link: { key: link.key, note: link.note }, taskId: link.taskId, current,
        choice: { ...choice, session: { prompt, cwd: session.cwd } },
      })
      if (!runId) return null
      record = { id: runId }
    } else if (picked) {
      if (!canUsePickedLaunch(manager)) return null
      const current = pickCurrent(plugin, manager, picked)
      if (!current()) return null
      const launch = pickedLaunch(picked.choice)
      record = await manager.startPickedAgentSession({ ...session, host: launch.host, extraArgs: launch.args, current })
    } else {
      const launch = defaultAiLaunch(plugin.settings)
      record = await manager.startAgentSession({ ...session, host: launch.host, extraArgs: launch.args })
    }
    ;(leaf.view as unknown as Partial<GoalSessionHost>).showAgentRun?.(record.id)
    return record.id
  } catch (error) {
    // The final guard has already explained why this particular choice expired.
    if (picked && error instanceof Error && error.name === 'AiPickCancelledError') return null
    console.error('[Goals] Could not start the goal session', error)
    new Notice(t('goals.brainstorm.failed', 'Could not start working on the goal with AI.'))
    return null
  }
}

/** Whether the pick still holds: the notes, the AI and its effort, told to the person when not. */
function pickCurrent(
  plugin: GoalSessionPlugin,
  manager: Parameters<typeof checkPickedEffort>[1],
  picked: { choice: AiLaunchChoice; revision: NoteRevision; anyRevision: boolean; goalCurrent?: PickedReferencesCheck },
): () => boolean {
  const { choice, revision } = picked
  return () => {
    if (plugin.aiTaskManager !== manager) {
      notifyPickUnavailable()
      return false
    }
    if ((!picked.anyRevision && !revision.current())
      || picked.goalCurrent?.() === false || choice.referencesCurrent?.() === false
      || !isAiTaskFeatureAvailable(plugin) || !getEnabledAiHosts(plugin.settings).includes(choice.host)) {
      notifyPickChanged()
      return false
    }
    return checkPickedEffort(choice, manager)
  }
}
