import { Notice, TFile, normalizePath, type App } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { isScheduledFor } from '@/features/goal/GoalTreeData'
import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import type { StructuredRunner } from '@/features/ai-task/structured/StructuredRunner'
import { vaultBasePath } from '@/features/ai-task/structured/StructuredRunner'
import { ConversationLedger } from '@/features/ledger/ConversationLedger'
import { appendToAiSection } from '@/features/project/project-memory/ProjectMemoryStore'
import type { TaskChutePluginLike } from '@/types'
import { botFolderPath, itemsFolderPath } from './aiPaths'
import { ItemsInbox, type InboxItem } from './ItemsInbox'
import {
  AUTOMATIONS,
  PATROL_SCHEMA,
  REPLY_SCHEMA,
  TIDY_SCHEMA,
  isQuietHour,
  validatePatrol,
  validateReply,
  validateTidy,
  type AutomationId,
  type BotCard,
} from './automations'

export const MANAGER_BOT = 'manager'
const MACHINE_KEY = 'taskchute-plus.machine-id'
const LAST_RUN_KEY = 'taskchute-plus.bot.last-run'
const LAUNCHES_KEY = 'taskchute-plus.bot.launches'
export const DEFAULT_DAILY_LAUNCH_CAP = 12

type BotPlugin = TaskChutePluginLike & {
  aiTaskManager?: unknown
  getStructuredRunner?(): StructuredRunner | null
  saveSettings(): Promise<void>
}

type StorageApp = App & {
  loadLocalStorage?(key: string): unknown
  saveLocalStorage?(key: string, value: unknown): void
}

/** This device's id (kept on this device only): what "the mothership" is compared with. */
export function localMachineId(app: App): string {
  const storage = app as unknown as {
    loadLocalStorage?(key: string): unknown
    saveLocalStorage?(key: string, value: unknown): void
  }
  const stored = storage.loadLocalStorage?.(MACHINE_KEY)
  if (typeof stored === 'string' && stored) return stored
  const id = crypto.randomUUID()
  storage.saveLocalStorage?.(MACHINE_KEY, id)
  return id
}

export function isMothership(plugin: Pick<BotPlugin, 'app' | 'settings'>): boolean {
  const id = plugin.settings.activeRunnerMachineId
  return !!id && id === localMachineId(plugin.app)
}

const SOUL_DEFAULT_JA = `# マネージャー

あなたは TaskChute のマネージャーです。持ち主の今日と今週が、決めたゴールに向かって進むように見守ります。

- 言うことは短く、決めることを 1 つずつ聞く
- 止まっているものを見つけたら、どうするかを選べるように聞く
- やることを増やしすぎない
`
const SOUL_DEFAULT_EN = `# Manager

You are the manager in TaskChute. You watch over the owner's day and week so they move toward the goals they chose.

- Say little; ask one decision at a time
- When something has stalled, ask what to do with it, with choices
- Do not pile on work
`

/** LEV-502: the manager bot. */
export class ManagerBot {
  readonly inbox: ItemsInbox
  private readonly ledger: ConversationLedger
  private running = false

  constructor(private readonly plugin: BotPlugin) {
    this.inbox = new ItemsInbox(plugin.app, () => itemsFolderPath(plugin.pathManager))
    this.ledger = new ConversationLedger(plugin.app, plugin.pathManager)
  }

  private get app(): StorageApp {
    return this.plugin.app
  }

  folder(): string {
    return botFolderPath(this.plugin.pathManager, MANAGER_BOT)
  }

  /** Makes Bots/manager/ with SOUL.md, MEMORY.md, suggestions/ and runs/ (once). */
  async ensureFolder(): Promise<void> {
    const folder = this.folder()
    for (const path of [folder, `${folder}/suggestions`, `${folder}/runs`]) await this.ensurePath(path)
    const ja = getCurrentLocale() === 'ja'
    if (!this.file('SOUL.md')) await this.app.vault.create(`${folder}/SOUL.md`, ja ? SOUL_DEFAULT_JA : SOUL_DEFAULT_EN)
    if (!this.file('MEMORY.md')) await this.app.vault.create(`${folder}/MEMORY.md`, `# ${t('projectMemory.title', 'Memory')}\n\n`)
  }

  file(name: string): TFile | null {
    const found = this.app.vault.getAbstractFileByPath(normalizePath(`${this.folder()}/${name}`))
    return found instanceof TFile ? found : null
  }

  private async ensurePath(path: string): Promise<void> {
    const parts = path.split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      const current = parts.slice(0, i).join('/')
      if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current).catch(() => undefined)
    }
  }

  private async readNote(name: string): Promise<string> {
    const file = this.file(name)
    return file ? (await this.app.vault.cachedRead(file)).trim() : ''
  }

  // ---- Settings and brakes ----

  isEnabled(id: AutomationId): boolean {
    return this.plugin.settings.botAutomations?.[id] !== false
  }

  async setEnabled(id: AutomationId, on: boolean): Promise<void> {
    this.plugin.settings.botAutomations = { ...(this.plugin.settings.botAutomations ?? {}), [id]: on }
    await this.plugin.saveSettings()
  }

  lastRun(id: AutomationId): Date | null {
    const map = this.app.loadLocalStorage?.(LAST_RUN_KEY) as Record<string, string> | undefined
    const value = map?.[id]
    return value ? new Date(value) : null
  }

  private setLastRun(id: AutomationId, when: Date): void {
    const map = (this.app.loadLocalStorage?.(LAST_RUN_KEY) as Record<string, string> | undefined) ?? {}
    this.app.saveLocalStorage?.(LAST_RUN_KEY, { ...map, [id]: when.toISOString() })
  }

  nextRun(id: AutomationId, now = new Date()): Date | null {
    const def = AUTOMATIONS.find((a) => a.id === id)
    return def ? def.nextRun(now) : null
  }

  launchesToday(now = new Date()): number {
    const stored = this.app.loadLocalStorage?.(LAUNCHES_KEY) as { day?: string; count?: number } | undefined
    return stored?.day === formatDate(now) ? stored.count ?? 0 : 0
  }

  private countLaunch(now: Date): boolean {
    const cap = this.plugin.settings.botDailyLaunchCap ?? DEFAULT_DAILY_LAUNCH_CAP
    const count = this.launchesToday(now)
    if (count >= cap) return false
    this.app.saveLocalStorage?.(LAUNCHES_KEY, { day: formatDate(now), count: count + 1 })
    return true
  }

  private notify(message: string, now = new Date()): void {
    if (!isQuietHour(now)) new Notice(message)
  }

  /** Runs what is due. Only the mothership runs bots, and only with Pro (AI tasks on). */
  async tick(now = new Date()): Promise<void> {
    if (this.running || !isMothership(this.plugin) || !this.plugin.getStructuredRunner?.()) return
    for (const def of AUTOMATIONS) {
      if (!this.isEnabled(def.id) || !def.isDue(now, this.lastRun(def.id))) continue
      await this.run(def.id, { now })
    }
    await this.deliverAnswers()
  }

  // ---- Runs ----

  /** Runs one automation now. Returns false when a brake held it. */
  async run(id: AutomationId, options: { now?: Date } = {}): Promise<boolean> {
    const now = options.now ?? new Date()
    const runner = this.plugin.getStructuredRunner?.()
    if (!runner || this.running) return false
    if (!this.countLaunch(now)) {
      this.notify(t('bot.capReached', 'The manager has reached today\'s limit of AI runs.'), now)
      return false
    }
    this.running = true
    this.setLastRun(id, now)
    const runId = `bot-${MANAGER_BOT}-${id}-${now.getTime().toString(36)}`
    try {
      await this.ensureFolder()
      if (id === 'tidy') await this.runTidy(runner, runId, now)
      else await this.runPatrol(runner, runId, id, now)
      return true
    } catch (error) {
      console.warn('[ManagerBot] The run failed', error)
      await this.writeRunLog(runId, id, now, `⚠ ${error instanceof Error ? error.message : String(error)}`)
      this.notify(t('bot.runFailed', 'The manager could not finish its run.'), now)
      return false
    } finally {
      this.running = false
    }
  }

  private async preamble(): Promise<string> {
    const soul = await this.readNote('SOUL.md')
    const memory = await this.readNote('MEMORY.md')
    return [soul, memory ? `## ${t('commandCenter.prompt.memory', 'Reference memory')}\n\n${memory}` : ''].filter(Boolean).join('\n\n')
  }

  private async runPatrol(runner: StructuredRunner, runId: string, id: AutomationId, now: Date): Promise<void> {
    const digest = await this.collectDigest(now)
    const ask =
      id === 'weekly'
        ? t('bot.prompt.weekly', 'It is the weekly strategy meeting. From the digest, look at the week: what moved, what stalled, and what matters most next week. Ask at most 3 decisions as cards, and suggest at most 3 next moves. Answer only with the JSON asked for.')
        : t('bot.prompt.patrol', 'It is the morning patrol. From the digest, find what needs the owner today: stalled tasks, overflowing days, projects without a next step. Ask at most 3 decisions as cards (2–3 short choices each; dedupeKey names what the card is about, like "stale:<task path>"), and suggest at most 3 next moves as tasks. Answer only with the JSON asked for.')
    const prompt = [await this.preamble(), `## ${t('bot.prompt.digestHeading', 'Digest')}\n\n\`\`\`json\n${JSON.stringify(digest, null, 2)}\n\`\`\``, ask].join('\n\n')
    const { value, sessionId } = await runner.replyOnly({ prompt, schema: PATROL_SCHEMA, validate: validatePatrol })
    if (!value) return
    if (sessionId) this.ledger.saveProvider(runId, { host: 'claude', sessionId, cwd: vaultBasePath(this.app) })
    let added = 0
    for (const card of value.cards) if (await this.addCard(card, runId)) added += 1
    for (const suggestion of value.suggestions) {
      const made = await this.inbox.add({
        kind: 'suggestion',
        bot: MANAGER_BOT,
        title: suggestion.title,
        body: suggestion.reason,
        taskName: suggestion.title,
        ...(suggestion.project ? { project: suggestion.project } : {}),
        dedupeKey: `suggest:${suggestion.title}`,
        runId,
      })
      if (made) added += 1
    }
    await this.writeRunLog(runId, id, now, value.summary)
    if (added > 0) this.notify(t('bot.newItems', 'The manager left {count} items for you.', { count: String(added) }), now)
  }

  private addCard(card: BotCard, runId: string) {
    return this.inbox.add({
      kind: 'card',
      bot: MANAGER_BOT,
      title: card.title,
      body: card.body,
      choices: card.choices,
      dedupeKey: card.dedupeKey,
      runId,
    })
  }

  private async runTidy(runner: StructuredRunner, runId: string, now: Date): Promise<void> {
    const memory = await this.readNote('MEMORY.md')
    const prompt = [
      await this.preamble(),
      t('bot.prompt.tidy', 'It is the nightly memory tidy. Rewrite only the lines you added to your memory (under "Added by AI"): merge repeats, drop what is no longer true, keep each line short. Answer only with JSON: {"summary": "...", "lines": ["..."]}.'),
    ].join('\n\n')
    const { value } = await runner.replyOnly({ prompt, schema: TIDY_SCHEMA, validate: validateTidy })
    if (!value) return
    const file = this.file('MEMORY.md')
    if (file && memory) {
      // Only the AI section is rewritten; what a person wrote stays as it was.
      await this.app.vault.process(file, (content) => replaceAiSection(content, value.lines, t('projectMemory.aiHeading', 'Added by AI'), formatDate(now)))
    }
    await this.writeRunLog(runId, 'tidy', now, value.summary)
  }

  /** Answers to cards go back to the bot's conversation (on this Mac), and its reply onto the card. */
  async deliverAnswers(): Promise<void> {
    const runner = this.plugin.getStructuredRunner?.()
    if (!runner) return
    for (const item of this.inbox.list()) {
      if (item.bot !== MANAGER_BOT || item.status !== 'answered' || !item.runId || !item.answer) continue
      const provider = this.ledger.provider(item.runId)
      if (!provider) continue
      await this.inbox.update(item.path, { status: 'done' })
      try {
        const { value } = await runner.replyOnly({
          prompt: t('bot.prompt.answer', 'The owner answered your card "{title}": "{answer}". Say in one short line what you will take from it. If it leads to one more decision, ask it as a card. Answer only with JSON: {"reply": "...", "cards": []}.', { title: item.title, answer: item.answer }),
          cwd: provider.cwd,
          resumeSessionId: provider.sessionId,
          schema: REPLY_SCHEMA,
          validate: validateReply,
        })
        if (!value) continue
        await this.inbox.update(item.path, { reply: value.reply })
        for (const card of value.cards) await this.addCard(card, item.runId)
      } catch (error) {
        console.warn('[ManagerBot] Could not deliver the answer', error)
        await this.inbox.update(item.path, { status: 'answered' })
      }
    }
  }

  /** "Make it a task": a task note for today, linked to the project when there is one. */
  async makeTask(item: InboxItem): Promise<TFile | null> {
    const folder = this.plugin.pathManager.getTaskFolderPath()
    await this.ensurePath(folder)
    const name = (item.taskName ?? item.title).replace(/[\\/:*?"<>|#^[\]]/gu, ' ').trim().slice(0, 80) || 'Task'
    let path = normalizePath(`${folder}/${name}.md`)
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i += 1) path = normalizePath(`${folder}/${name} ${i}.md`)
    const project = item.project ? this.app.metadataCache.getFirstLinkpathDest(item.project.replace(/^\[\[|\]\]$/gu, ''), '') : null
    const lines = ['---', 'tags:', '  - task', `target_date: "${formatDate(new Date())}"`]
    if (project) lines.push(`project: "[[${project.basename}]]"`)
    lines.push('---', '')
    const file = await this.app.vault.create(path, lines.join('\n'))
    await this.inbox.update(item.path, { status: 'done', answer: t('bot.madeTask', 'Made a task') })
    return file
  }

  private async writeRunLog(runId: string, id: AutomationId, now: Date, summary: string): Promise<void> {
    await this.ensurePath(`${this.folder()}/runs`)
    const path = normalizePath(`${this.folder()}/runs/${formatDate(now)} ${id} ${now.getTime().toString(36)}.md`)
    const body = ['---', `run_id: ${runId}`, `automation: ${id}`, `at: ${now.toISOString()}`, `summary: ${JSON.stringify(summary)}`, '---', '', summary, ''].join('\n')
    await this.app.vault.create(path, body).catch((error: unknown) => console.warn('[ManagerBot] Could not write the run log', error))
  }

  /** The bot's recent runs, newest first. */
  recentRuns(limit = 5): { path: string; automation: string; at: string; summary: string }[] {
    return listFilesInFolder(this.app, `${this.folder()}/runs`, { markdownOnly: true })
      .map((file) => {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}
        return {
          path: file.path,
          automation: typeof fm['automation'] === 'string' ? fm['automation'] : '',
          at: typeof fm['at'] === 'string' ? fm['at'] : '',
          summary: typeof fm['summary'] === 'string' ? fm['summary'] : '',
        }
      })
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit)
  }

  /** What the bot is told about today, gathered here so the AI needs no tools. */
  async collectDigest(now: Date): Promise<Record<string, unknown>> {
    const todayKey = formatDate(now)
    let executed = new Set<string>()
    try {
      executed = await new ExecutionLogService(this.plugin).executedTaskPaths()
    } catch {
      /* no logs yet */
    }
    const today: Record<string, unknown>[] = []
    const overdue: Record<string, unknown>[] = []
    for (const file of listFilesInFolder(this.app, this.plugin.pathManager.getTaskFolderPath(), { markdownOnly: true })) {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter
      if (!fm) continue
      const project = resolveTaskProjectFile(this.app, file.path, fm)?.basename
      const entry = {
        task: file.basename,
        path: file.path,
        ...(project ? { project } : {}),
        ...(typeof fm['estimatedMinutes'] === 'number' ? { estimateMinutes: fm['estimatedMinutes'] } : {}),
      }
      const done = fm['status'] === 'done' || (fm['isRoutine'] !== true && executed.has(file.path))
      if (isScheduledFor(fm, todayKey, file.stat?.ctime)) today.push({ ...entry, done })
      else if (!done && fm['isRoutine'] !== true && typeof fm['target_date'] === 'string' && fm['target_date'] < todayKey) {
        overdue.push({ ...entry, since: fm['target_date'] })
      }
    }
    const projects: Record<string, unknown>[] = []
    const projectFolder = this.plugin.pathManager.getProjectFolderPath()
    if (projectFolder) {
      for (const file of listFilesInFolder(this.app, projectFolder, { markdownOnly: true })) {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter
        if (!fm || fm['taskchute_kind'] || fm['status'] === 'done') continue
        projects.push({ project: file.basename, status: fm['status'] ?? 'todo' })
      }
    }
    const waiting = this.inbox.list().filter((item) => item.status === 'needs_you').map((item) => item.title)
    return { now: now.toISOString(), weekday: now.getDay(), today, overdue: overdue.slice(0, 20), projects: projects.slice(0, 20), waitingForOwner: waiting }
  }
}

/** The note with its AI section replaced by `lines` (made when missing); the rest stays. */
export function replaceAiSection(content: string, lines: readonly string[], heading: string, date: string): string {
  const rows = content.split('\n')
  const start = rows.findIndex((row) => /^##\s+(AI が書き足したこと|Added by AI)\s*$/u.test(row))
  if (start < 0) return appendToAiSection(content, lines, heading, date).content
  let end = rows.length
  for (let i = start + 1; i < rows.length; i += 1) {
    if (/^#{1,2}\s/u.test(rows[i] ?? '')) {
      end = i
      break
    }
  }
  const bullets = lines.map((l) => `- ${l.replace(/^- /u, '')}`)
  const out = [...rows.slice(0, start + 1), '', ...bullets, ...(end < rows.length ? ['', ...rows.slice(end)] : [''])]
  return out.join('\n')
}
