import { FileSystemAdapter, Notice, Platform, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOAL_TREE, type TaskChutePluginLike } from '@/types'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { ProUpgradeModal, proUpgradeTitle } from '@/features/license/ui/ProUpgradeModal'
import { shouldOfferProUpgrade } from '@/features/license/ui/ProUpgradePrompt'
import { showLeaf } from '@/utils/showLeaf'
import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'
import { GOAL_DUE_KEY, getGoalFolderPath } from './GoalConfig'
import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS, collectGoalChain, extractSection } from './GoalPath'
import { GoalRepository } from './GoalRepository'

/**
 * Goal sessions (LEV-433): a Claude Code session about one goal, opened in
 * the terminal under the goal tree. It is not an AI task: no task note, no
 * timer, nothing in the task list. Each goal's row menu has two of them:
 * "Advance with AI" (do the next step together, then write it back into the
 * goal note) and "Brainstorm with AI" (below). "Create goal ▾ → Brainstorm it
 * with AI" makes the goal first, then brainstorms it. Both get the goal path
 * (the top-level goal down to this one), like an AI task does.
 *
 * Like Addness's goal brainstorm, the AI reads the goal's context, shows the
 * gap between its success line and where things are, talks it through, then
 * proposes child goals and makes them once the person says OK.
 *
 * The AI may write only the goal note and new child goal notes. The prompt
 * says so, and the session runs in manual mode, so every write is shown in
 * the terminal and waits for the person's OK.
 */

type BrainstormPlugin = Pick<TaskChutePluginLike, 'app' | 'settings' | 'manifest' | 'pathManager'> & {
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
}

function sessionStarter(manager: unknown): SessionStarter | null {
  const candidate = manager as Partial<SessionStarter> | null | undefined
  return typeof candidate?.startAgentSession === 'function' ? (candidate as SessionStarter) : null
}

/** Why "Refine goal" can't be used here, or null when it can (or the Pro dialog explains it). */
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
    message: t('goals.brainstorm.proMessage', 'Refining a goal with AI needs TaskChute Plus Pro.'),
  }).open()
  return true
}

/** Manual mode: every write the AI wants to make waits for the person's OK. */
export const BRAINSTORM_ARGS: readonly string[] = ['--permission-mode', 'manual']

/**
 * What a goal session is for: "advance" moves the goal one step forward with
 * the person, "brainstorm" talks it through and proposes child goals.
 */
export type GoalSessionMode = 'advance' | 'brainstorm'

export interface BrainstormPromptInput {
  goalName: string
  /** The goal note as the AI should open it (absolute when known). */
  goalNotePath: string
  /** The goals folder, where child goal notes go (absolute when known). */
  goalsFolderPath: string
  headings: { purpose: string; successLine: string }
  /** The goal path block (top-level goal down to this one), appended when given. */
  goalPath?: string | null
}

function withGoalPath(lines: string[], goalPath: string | null | undefined): string {
  return goalPath ? [...lines, '', goalPath].join('\n') : lines.join('\n')
}

/** "Advance": the first message — read, pick one next step, do it together, write it back. */
export function advancePrompt(input: BrainstormPromptInput): string {
  const vars = {
    name: input.goalName,
    path: input.goalNotePath,
    folder: input.goalsFolderPath,
    purpose: input.headings.purpose,
    successLine: input.headings.successLine,
    due: GOAL_DUE_KEY,
  }
  return withGoalPath(
    [
      t('goals.advance.prompt.intro', 'Move the goal "{name}" one step forward, together with me.', vars),
      t('goals.brainstorm.prompt.note', 'Goal note: {path}', vars),
      t(
        'goals.brainstorm.prompt.folder',
        'Goals folder: {folder} (one note per goal; a child goal has `parent_goal: "[[parent name]]"` in its frontmatter)',
        vars,
      ),
      '',
      t('goals.brainstorm.prompt.stepsTitle', 'How to proceed:'),
      t(
        'goals.advance.prompt.step1',
        '1. Read the goal\'s context first: this note ("{purpose}", "{successLine}", what was done before and the rest), the goal path below, its child goals (notes in the goals folder whose parent_goal is this goal) and the projects and tasks linked to it. Show me, briefly, where things are against the "{successLine}".',
        vars,
      ),
      t(
        'goals.advance.prompt.step2',
        '2. Propose the one next step that moves it forward most and that we can do now, in this session, with what it would produce. Ask in plain text, not with a multiple-choice menu, and start once I say OK.',
        vars,
      ),
      t(
        'goals.advance.prompt.step3',
        '3. Do that step with me. When I have to decide or check something, ask me one thing at a time.',
        vars,
      ),
      t(
        'goals.advance.prompt.step4',
        '4. Write the result into the body of this goal note: under a "## {log}" section at the end (make it if it is missing), add today\'s date, what we did, what it produced, and the next step. Change the "{successLine}" only when I agree.',
        { ...vars, log: t('goals.advance.logHeading', 'Progress with AI') },
      ),
      t('goals.advance.prompt.step5', '5. Finally, tell me what you wrote and what the next step is.', vars),
      '',
      t('goals.brainstorm.prompt.rulesTitle', 'Rules:'),
      t(
        'goals.advance.prompt.rule1',
        '- Write the result into this goal note. Before you create or change any other file, tell me which file and why, and wait for my OK. Delete nothing.',
        vars,
      ),
      t(
        'goals.brainstorm.prompt.rule2',
        '- In this goal note, change no frontmatter other than `{due}`, and do not delete what other sections say.',
        vars,
      ),
      t(
        'goals.brainstorm.prompt.rule3',
        '- Read and search notes with your file tools (Read, Glob, Grep), not with shell commands, so reading never stops to ask me.',
        vars,
      ),
    ],
    input.goalPath,
  )
}

/** "Brainstorm": the first message — what to read, how to proceed, and what it may write. */
export function brainstormPrompt(input: BrainstormPromptInput): string {
  const vars = {
    name: input.goalName,
    path: input.goalNotePath,
    folder: input.goalsFolderPath,
    purpose: input.headings.purpose,
    successLine: input.headings.successLine,
    due: GOAL_DUE_KEY,
  }
  const lines = [
    t('goals.brainstorm.prompt.intro', 'Refine the goal "{name}" together with me, by talking it through.', vars),
    t('goals.brainstorm.prompt.note', 'Goal note: {path}', vars),
    t(
      'goals.brainstorm.prompt.folder',
      'Goals folder: {folder} (one note per goal; a child goal has `parent_goal: "[[parent name]]"` in its frontmatter)',
      vars,
    ),
    '',
    t('goals.brainstorm.prompt.stepsTitle', 'How to proceed:'),
    t(
      'goals.brainstorm.prompt.step1',
      '1. Read the goal\'s context first: this note ("{purpose}", "{successLine}" and the rest), its parent goal, its child goals (notes in the goals folder whose parent_goal is this goal) and the projects and tasks linked to it. Show me, briefly, the gap between the "{successLine}" and where things are now. If the "{successLine}" is vague, agree on it with me first.',
      vars,
    ),
    t(
      'goals.brainstorm.prompt.step2',
      '2. Put the open questions and options to me one at a time, and sort things out from my answers. Ask in plain text, not with a multiple-choice menu.',
      vars,
    ),
    t(
      'goals.brainstorm.prompt.step3',
      '3. Once it is sorted out, show me a list of child goals, each small enough to finish on its own and each with its own "{successLine}". Do not repeat the child goals that already exist; add only what is missing.',
      vars,
    ),
    t(
      'goals.brainstorm.prompt.step4',
      '4. When I say OK, create those child goal notes in the goals folder (frontmatter `parent_goal: "[[{name}]]"` and `status: todo`; body with "## {purpose}" and "## {successLine}" sections), and write what we talked about and decided into the body of this goal note.',
      vars,
    ),
    t('goals.brainstorm.prompt.step5', '5. Finally, list the notes you created and what you wrote.', vars),
    '',
    t('goals.brainstorm.prompt.rulesTitle', 'Rules:'),
    t(
      'goals.brainstorm.prompt.rule1',
      '- You may write only this goal note and new child goal notes in the goals folder. Do not create, change or delete any other file (reading is fine).',
      vars,
    ),
    t(
      'goals.brainstorm.prompt.rule2',
      '- In this goal note, change no frontmatter other than `{due}`, and do not delete what other sections say.',
      vars,
    ),
    t(
      'goals.brainstorm.prompt.rule3',
      '- Read and search notes with your file tools (Read, Glob, Grep), not with shell commands, so reading never stops to ask me.',
      vars,
    ),
  ]
  return withGoalPath(lines, input.goalPath)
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
export async function startGoalBrainstorm(
  plugin: BrainstormPlugin,
  goal: TFile,
  headings: { purpose: string; successLine: string },
  mode: GoalSessionMode = 'brainstorm',
): Promise<string | null> {
  if (offerProForBrainstorm(plugin)) return null
  const reason = brainstormUnavailableReason(plugin)
  if (reason) {
    new Notice(reason)
    return null
  }
  // AI tasks are on, so a manager is there. One without startAgentSession was
  // built by the release before an in-place update (it is adopted as is); a
  // reload replaces it. Saying "turn AI tasks on" here would be wrong.
  const manager = sessionStarter(plugin.aiTaskManager)
  if (!manager) {
    new Notice(
      t(
        'goals.brainstorm.reloadNeeded',
        'TaskChute was updated while Obsidian was open. Reload Obsidian (or restart it) to refine goals with AI.',
      ),
    )
    return null
  }
  const app = plugin.app
  const base = vaultBasePath(app)
  const folder = getGoalFolderPath(plugin.settings) ?? goal.parent?.path ?? ''
  const name =
    mode === 'advance'
      ? t('goals.advance.sessionName', 'Advance goal - {name}', { name: goal.basename })
      : t('goals.brainstorm.sessionName', 'Brainstorm goal - {name}', { name: goal.basename })
  const promptInput: BrainstormPromptInput = {
    goalName: goal.basename,
    goalNotePath: absolute(base, goal.path),
    goalsFolderPath: absolute(base, folder),
    headings,
    goalPath: await goalPathBlockFor(app, goal, getGoalFolderPath(plugin.settings), base),
  }

  // The goal tree first, so the session opens where the person is looking.
  const workspace = app.workspace
  let leaf = workspace.getLeavesOfType(VIEW_TYPE_GOAL_TREE)[0]
  if (!leaf) {
    leaf = workspace.getLeaf('tab')
    await leaf.setViewState({ type: VIEW_TYPE_GOAL_TREE, active: true })
  }
  await showLeaf(workspace, leaf)

  try {
    const record = await manager.startAgentSession({
      host: 'claude',
      cwd: base ?? '',
      name,
      prompt: mode === 'advance' ? advancePrompt(promptInput) : brainstormPrompt(promptInput),
      extraArgs: BRAINSTORM_ARGS,
    })
    ;(leaf.view as unknown as Partial<GoalSessionHost>).showAgentRun?.(record.id)
    return record.id
  } catch (error) {
    console.error('[Goals] Could not start refining the goal', error)
    new Notice(t('goals.brainstorm.failed', 'Could not start refining the goal with AI.'))
    return null
  }
}
