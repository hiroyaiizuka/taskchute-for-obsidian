import { ChangedElsewhereError, mergeEdit } from '@/utils/changedElsewhere'
import { TFile, TFolder, normalizePath, type App, type TAbstractFile } from 'obsidian'
import { t } from '@/i18n'
import { AI_TASK_HOSTS, type AiTaskHost } from '@/features/ai-task/types'
import type { PathManagerLike } from '@/types'
import { formatDate, formatTime } from '@/utils/date'
import { safeNoteName } from '@/utils/safeNoteName'
import { listFilesInFolder, listFoldersInFolder } from '@/utils/vaultFiles'
import type { BotNotes } from './botPrompt'
import { AGENTS_NOTE, MEMORY_NOTE, SKILLS_FOLDER, SOUL_NOTE } from './botNoteNames'
import { countField, readItemExchanges, readNoteParts, textField, viaField, writeNoteParts, type NoteParts } from './botNote'
import type { JobChange } from './botJobChange'
import { forgetNarrowedJob } from './botSkipConsent'
import { changeJobNote, giveJobId, inJobOrder, newBotJobs, newJobNote, normalizeJobChange, originalJobs, readJobNote, type JobInput } from './botJobs'
import {
  targetOf,
  type Bot,
  type BotItem,
  type BotItemExchange,
  type BotItemStatus,
  type BotJob,
  type BotProjects,
  type BotRun,
  type BotRunStatus,
  type BotSuggestion,
  type BotSuggestionStatus,
} from './botTypes'

const SETTINGS_FILE = 'bot.json'
const SCHEMA_VERSION = 1
/** Of `bot.json`: from 2 on the schedules are notes. The old ones stay in it for the plugins of before. */
const SETTINGS_VERSION = 2
const JOBS_FOLDER = 'schedules'
/** The runs that are read; older ones stay in the folder. */
const RUNS_READ = 60
const RELOAD_MS = 150

const ITEM_STATUSES: readonly BotItemStatus[] = ['needs_you', 'in_progress', 'done', 'canceled']
const SUGGESTION_STATUSES: readonly BotSuggestionStatus[] = ['open', 'accepted', 'dismissed']
const RUN_STATUSES: readonly BotRunStatus[] = ['running', 'done', 'failed', 'skipped']

/** What was agreed on in a chat is of a schedule that works with tools by now, which only the user changes. */
export class JobIsTaskError extends Error {
  constructor() {
    super('The schedule works with tools')
    this.name = 'JobIsTaskError'
  }
}

export class JobNameTakenError extends Error {
  constructor(name: string) {
    super(`There is a schedule named "${name}" already`)
    this.name = 'JobNameTakenError'
  }
}

export class BotNameTakenError extends Error {
  constructor(name: string) {
    super(`There is a Bot named "${name}" already`)
    this.name = 'BotNameTakenError'
  }
}

type StorePathManager = Pick<PathManagerLike, 'ensureFolderExists'> & { getAiPath?: () => string }

export type NewBotItem = Pick<BotItem, 'bot' | 'dedupeKey' | 'question' | 'options' | 'reason'>
export type NewBotSuggestion = Pick<BotSuggestion, 'title' | 'project' | 'reason'>

/** The Bots of this vault, with their questions, suggestions and runs, as their notes say. */
export class BotStore {
  private bots_: readonly Bot[] = []
  private items_: readonly BotItem[] = []
  private readonly suggestions_ = new Map<string, readonly BotSuggestion[]>()
  private readonly runs_ = new Map<string, readonly BotRun[]>()
  /** What was read of each note, until it is written again. */
  private readonly read = new Map<string, { mtime: number; text: string }>()
  private readonly listeners = new Set<() => void>()
  private reloadTimer = 0
  /** One read at a time, so that whoever waits for one sees what it wrote. */
  private reading: Promise<void> = Promise.resolve()
  private isLoaded = false
  /** One move of schedules out of `bot.json` at a time. */
  private moving: Promise<void> = Promise.resolve()

  constructor(
    private readonly app: App,
    private readonly pathManager: StorePathManager,
  ) {}

  /** Those not archived first come first; the archived ones are after them. */
  get bots(): readonly Bot[] {
    return this.bots_
  }

  /** False until the vault was looked at once. */
  get loaded(): boolean {
    return this.isLoaded
  }

  bot(id: string): Bot | undefined {
    return this.bots_.find((bot) => bot.id === id)
  }

  /** Newest first. */
  items(botId: string): readonly BotItem[] {
    return this.items_.filter((item) => item.bot === botId)
  }

  item(itemId: string): BotItem | undefined {
    return this.items_.find((item) => item.itemId === itemId)
  }

  /** Newest first. */
  suggestions(botId: string): readonly BotSuggestion[] {
    return this.suggestions_.get(botId) ?? []
  }

  /** Newest first. */
  runs(botId: string): readonly BotRun[] {
    return this.runs_.get(botId) ?? []
  }

  /** How many questions wait for the user: of one Bot, or of all that are not archived. */
  waiting(botId?: string): number {
    const live = new Set(this.bots_.filter((bot) => (botId === undefined ? !bot.archived : bot.id === botId)).map((bot) => bot.id))
    return this.items_.filter((item) => item.status === 'needs_you' && live.has(item.bot)).length
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Something that is shown with the notes changed. */
  tell(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /** Follows what other devices, or the user, write. Returns how to stop. */
  watch(): () => void {
    const { vault } = this.app
    const heard = (file: TAbstractFile): void => {
      if (this.isOurs(file.path)) this.scheduleReload()
    }
    const refs = [
      vault.on('create', heard),
      vault.on('modify', heard),
      vault.on('delete', heard),
      vault.on('rename', (file, oldPath) => {
        if (this.isOurs(file.path) || this.isOurs(oldPath)) this.scheduleReload()
        else void this.followProject(oldPath, file.path)
      }),
    ]
    return () => {
      window.clearTimeout(this.reloadTimer)
      refs.forEach((ref) => vault.offref(ref))
    }
  }

  reload(): Promise<void> {
    this.reading = this.reading.catch(() => undefined).then(() => this.readAll())
    return this.reading
  }

  private async readAll(): Promise<void> {
    const bots = await this.readBots()
    for (const bot of bots) {
      // A copy says nothing of the schedule whose ID it has.
      for (const job of bot.jobs) if (job.problem !== 'sameId') forgetNarrowedJob(this.app, bot.id, job)
    }
    const items = await this.readItems()
    const suggestions = await Promise.all(bots.map((bot) => this.readSuggestions(bot)))
    const runs = await Promise.all(bots.map((bot) => this.readRuns(bot)))
    this.bots_ = bots
    this.items_ = items
    this.suggestions_.clear()
    this.runs_.clear()
    bots.forEach((bot, index) => {
      this.suggestions_.set(bot.id, suggestions[index])
      this.runs_.set(bot.id, runs[index])
    })
    this.isLoaded = true
    this.tell()
  }

  // --- the Bots ---

  async create(name: string, projects: BotProjects, { about = '', host = null }: { about?: string; host?: AiTaskHost | null } = {}): Promise<Bot> {
    const room = this.roomOf(name)
    await this.ensureFolder(room)
    const settings = {
      schemaVersion: SETTINGS_VERSION,
      id: newId('bot'),
      createdAt: new Date().toISOString(),
      projects,
      ...(host === null ? {} : { host }),
      archived: false,
    }
    try {
      await this.app.vault.create(`${room}/${SOUL_NOTE}`, about.trim() === '' ? defaultSoul(name) : `# ${name}\n\n${about.trim()}\n`)
      await this.app.vault.create(`${room}/${AGENTS_NOTE}`, '')
      await this.app.vault.create(`${room}/${MEMORY_NOTE}`, '')
      await this.writeOriginalJobs(room, newBotJobs())
      await this.app.vault.create(`${room}/${SETTINGS_FILE}`, `${JSON.stringify(settings, null, 2)}\n`)
    } catch (error) {
      // Half a room would hold on to the name without being a Bot.
      const half = this.app.vault.getAbstractFileByPath(room)
      if (half) await this.app.fileManager.trashFile(half)
      throw error
    }
    await this.reload()
    const made = this.bot(settings.id)
    if (!made) throw new Error('The new Bot could not be read')
    return made
  }

  async rename(bot: Bot, name: string): Promise<void> {
    if (name === bot.name) return
    const folder = this.app.vault.getAbstractFileByPath(bot.room)
    if (!folder) return
    await this.app.fileManager.renameFile(folder, this.roomOf(name, bot))
    await this.reload()
  }

  async setArchived(bot: Bot, archived: boolean): Promise<void> {
    await this.changeSettings(bot, (settings) => ({ ...settings, archived }))
  }

  async setHost(bot: Bot, host: AiTaskHost): Promise<void> {
    await this.changeSettings(bot, (settings) => ({ ...settings, host }))
  }

  // --- its schedules ---

  /** Throws when another schedule of the Bot has the name. */
  async addJob(bot: Bot, job: JobInput): Promise<BotJob> {
    const id = await this.makeJob(await this.withJobNotes(bot), job)
    await this.reload()
    const created = this.bot(bot.id)?.jobs.find((entry) => entry.id === id)
    if (!created) throw new Error('The new schedule could not be read')
    return created
  }

  /**
   * Throws when another schedule of the Bot has the name. With `asShown`, `job`
   * is what a dialog showed: what changed in the note since then stays, and
   * ChangedElsewhereError is thrown when that was edited in the dialog too.
   */
  async changeJob(bot: Bot, job: BotJob, change: Partial<JobInput>, asShown = false, isFromChat = false): Promise<void> {
    const current = await this.withJobNotes(bot)
    const file = this.jobFile(current, job)
    const { name = job.name, ...rest } = change
    const normalized = normalizeJobChange(rest)
    const path = `${current.room}/${JOBS_FOLDER}/${name}.md`
    if (name !== job.name && this.isTaken(path, file)) throw new JobNameTakenError(name)
    this.read.delete(file.path)
    await this.app.vault.process(file, (text) => {
      if (isFromChat) refuseTask(text, file.path)
      const changed = changeJobNote(text, asShown ? mergeEdit<Partial<JobInput>>(job, normalized, readJobNote(text, file.path)) : normalized)
      if (changed === null) throw new Error(`The properties of ${file.path} cannot be read`)
      return changed
    })
    if (name !== job.name) await this.app.fileManager.renameFile(file, path)
    await this.reload()
  }

  async removeJob(bot: Bot, job: BotJob): Promise<void> {
    await this.app.fileManager.trashFile(this.jobFile(await this.withJobNotes(bot), job))
    await this.reload()
  }

  /**
   * What was agreed on in a chat. A new one whose name is taken gets a number.
   * Throws JobIsTaskError, and changes none of them, when a note says by now
   * that its schedule works with tools.
   */
  async applyJobChanges(bot: Bot, changes: readonly JobChange[]): Promise<void> {
    const current = await this.withJobNotes(bot)
    const known = changes.map(({ id, after }) => ({ after, job: current.jobs.find((each) => each.id === id) }))
    for (const { job } of known) if (job) await this.refuseTaskNote(current, job)
    for (const { job, after } of known) {
      if (job && after) await this.changeJob(current, job, { ...after, name: job.name }, false, true)
      else if (job) {
        await this.refuseTaskNote(current, job)
        await this.removeJob(current, job)
      } else if (after) {
        const name = safeNoteName(after.name) || t('bot.schedule.title', 'Schedule')
        await this.makeJob(current, { ...after, name: this.freeJobName(current.room, name) })
      }
    }
    await this.reload()
  }

  /** The note itself is read: what it says may not have been taken up here yet. */
  private async refuseTaskNote(bot: Bot, job: BotJob): Promise<void> {
    const file = this.jobFile(bot, job)
    refuseTask(await this.app.vault.read(file), file.path)
  }

  /**
   * On the computer the Bots work on: the schedules of `bot.json` become notes,
   * and one that was written by hand gets its id.
   */
  async settleJobs(botId: string): Promise<void> {
    const known = this.bot(botId)
    if (!known || (known.hasJobNotes && !known.jobs.some(needsId))) return
    const bot = await this.withJobNotes(known)
    for (const { path } of bot.jobs.filter(needsId)) {
      const file = path === null ? null : this.app.vault.getAbstractFileByPath(path)
      if (!(file instanceof TFile)) continue
      this.read.delete(file.path)
      await this.app.vault.process(file, (text) => giveJobId(text, newId('job'), new Date().toISOString()) ?? text)
    }
    await this.reload()
  }

  /** The Bot, whose schedules are notes from now on. */
  private async withJobNotes(bot: Bot): Promise<Bot> {
    if (!this.bot(bot.id)?.hasJobNotes) {
      this.moving = this.moving.catch(() => undefined).then(() => this.moveJobs(bot.id))
      await this.moving
    }
    const moved = this.bot(bot.id)
    if (!moved) throw new Error('The Bot is gone')
    return moved
  }

  private async moveJobs(botId: string): Promise<void> {
    const bot = this.bot(botId)
    if (!bot || bot.hasJobNotes) return
    const made = new Set((await this.readJobs(bot.room)).map(({ id }) => id))
    await this.writeOriginalJobs(bot.room, bot.jobs.filter(({ id }) => !made.has(id)))
    await this.changeSettings(bot, (settings) => ({ ...settings, schemaVersion: SETTINGS_VERSION }))
  }

  private async writeOriginalJobs(room: string, jobs: readonly BotJob[]): Promise<void> {
    await this.ensureFolder(`${room}/${JOBS_FOLDER}`)
    const now = new Date().toISOString()
    for (const job of jobs) {
      await this.app.vault.create(`${room}/${JOBS_FOLDER}/${this.freeJobName(room, job.name)}.md`, newJobNote(job.id, job, now))
    }
  }

  private async makeJob({ room }: Bot, job: JobInput): Promise<string> {
    const path = `${room}/${JOBS_FOLDER}/${job.name}.md`
    if (this.isTaken(path)) throw new JobNameTakenError(job.name)
    const id = newId('job')
    await this.ensureFolder(`${room}/${JOBS_FOLDER}`)
    await this.app.vault.create(path, newJobNote(id, job, new Date().toISOString()))
    return id
  }

  private freeJobName(room: string, name: string): string {
    let free = name
    for (let number = 2; this.isTaken(`${room}/${JOBS_FOLDER}/${free}.md`); number += 1) free = `${name} ${number}`
    return free
  }

  /** Also in other letter case, which is the same file on most computers. */
  private isTaken(path: string, of?: TFile): boolean {
    const folder = path.slice(0, path.lastIndexOf('/'))
    return listFilesInFolder(this.app, folder, { recursive: false }).some((file) => file !== of && file.path.toLowerCase() === path.toLowerCase())
  }

  private jobFile(bot: Bot, job: BotJob): TFile {
    const path = job.path ?? bot.jobs.find(({ id }) => id === job.id)?.path
    const file = path ? this.app.vault.getAbstractFileByPath(path) : null
    if (!(file instanceof TFile)) throw new Error(`The schedule ${job.name} is gone`)
    return file
  }

  /** Its room goes to the trash, and nobody waits for its questions any more. The tasks made from it stay. */
  async remove(bot: Bot): Promise<void> {
    for (const item of this.items(bot.id)) {
      if (item.status === 'needs_you' || item.status === 'in_progress') await this.cancel(item.itemId)
    }
    const folder = this.app.vault.getAbstractFileByPath(bot.room)
    if (folder) await this.app.fileManager.trashFile(folder)
    await this.reload()
  }

  // --- the questions ---

  async addItem(item: NewBotItem): Promise<void> {
    const itemId = newId('c')
    await this.ensureFolder(this.itemsFolder)
    await this.app.vault.create(
      this.itemPath(itemId),
      writeNoteParts({
        fields: {
          schemaVersion: SCHEMA_VERSION,
          itemId,
          kind: 'card',
          status: 'needs_you',
          createdAt: new Date().toISOString(),
          bot: item.bot,
          dedupeKey: item.dedupeKey,
          question: item.question,
          options: [...item.options],
          answer: null,
          answeredAt: null,
          answeredVia: null,
        },
        body: item.reason,
      }),
    )
  }

  /** Records a user answer (initial or follow-up) so the Bot takes it on its next run. */
  async answer(itemId: string, answer: string): Promise<void> {
    if (answer.trim() === '') return
    await this.changeNote(this.itemPath(itemId), ({ fields, body }) => {
      const status = ITEM_STATUSES.find((known) => known === fields['status'])
      if (!status || status === 'canceled') return null
      const answeredAt = new Date().toISOString()
      const exchange: BotItemExchange = {
        id: newId('a'),
        answer,
        answeredAt,
        answeredVia: 'ui',
        pending: true,
        reply: null,
        repliedAt: null,
        movedTo: null,
      }
      const exchanges = [...readItemExchanges(fields), exchange]
      return {
        fields: {
          ...fields,
          status: 'in_progress',
          answer,
          answeredAt,
          answeredVia: 'ui',
          exchanges,
        },
        body,
      }
    })
    await this.reload()
  }

  async cancel(itemId: string): Promise<void> {
    await this.changeNote(this.itemPath(itemId), ({ fields, body }) => {
      if (fields['status'] !== 'needs_you' && fields['status'] !== 'in_progress') return null
      const exchanges = readItemExchanges(fields).filter((turn) => !turn.pending)
      const last = exchanges.at(-1)
      return {
        fields: {
          ...fields,
          status: last ? 'done' : 'canceled',
          answer: last?.answer ?? null,
          answeredAt: last?.answeredAt ?? null,
          answeredVia: last?.answeredVia ?? null,
          exchanges,
        },
        body,
      }
    })
    await this.reload()
  }

  /** Match against the note inside vault.process: another answer can arrive while the Bot works. */
  async received(itemId: string, taken: { exchangeId: string; reply: string; movedTo?: string | null }): Promise<void> {
    await this.changeNote(this.itemPath(itemId), ({ fields, body }) => {
      if (fields['status'] !== 'in_progress' || !taken.reply.trim()) return null
      const exchanges = readItemExchanges(fields)
      const turn = exchanges.find((entry) => entry.id === taken.exchangeId)
      if (!turn?.pending) return null
      turn.pending = false
      turn.movedTo = taken.movedTo ?? null
      turn.reply = taken.reply
      turn.repliedAt = new Date().toISOString()
      const status = exchanges.some((entry) => entry.pending) ? 'in_progress' : 'done'
      return { fields: { ...fields, status, exchanges }, body }
    })
    await this.reload()
  }

  // --- the suggestions ---

  async addSuggestion(bot: Bot, suggestion: NewBotSuggestion): Promise<void> {
    const room = this.roomNow(bot)
    if (!room) return
    const suggestionId = newId('s')
    await this.ensureFolder(`${room}/suggestions`)
    await this.app.vault.create(
      `${room}/suggestions/${suggestionId}.md`,
      writeNoteParts({
        fields: {
          schemaVersion: SCHEMA_VERSION,
          suggestionId,
          status: 'open',
          createdAt: new Date().toISOString(),
          title: suggestion.title,
          project: suggestion.project,
        },
        body: suggestion.reason,
      }),
    )
  }

  async setSuggestion(bot: Bot, suggestionId: string, status: BotSuggestionStatus): Promise<void> {
    await this.changeNote(`${bot.room}/suggestions/${suggestionId}.md`, ({ fields, body }) => ({ fields: { ...fields, status }, body }))
    await this.reload()
  }

  /** The room of a Bot by the name it has now, which may have changed while it was at work. Null when it is gone. */
  private roomNow(bot: Bot): string | null {
    return this.bot(bot.id)?.room ?? null
  }

  // --- the runs ---

  async addRun(
    bot: Bot,
    run: Pick<BotRun, 'kind' | 'status' | 'skipped'> & Partial<Pick<BotRun, 'name' | 'aiTask' | 'chatRunId' | 'text'>>,
    at = new Date(),
  ): Promise<string> {
    const { text = '', aiTask, chatRunId, ...rest } = run
    const runId = `${formatDate(at)}-${formatTime(at).replace(':', '')}-${newId('run')}`
    await this.ensureFolder(`${bot.room}/runs`)
    await this.app.vault.create(
      `${bot.room}/runs/${runId}.md`,
      writeNoteParts({
        fields: {
          schemaVersion: SCHEMA_VERSION,
          runId,
          ...rest,
          ...(aiTask ? { aiTask: true } : {}),
          ...(chatRunId ? { chatRunId } : {}),
          startedAt: at.toISOString(),
          endedAt: run.status === 'skipped' ? at.toISOString() : null,
          cards: 0,
          suggestions: 0,
        },
        body: text,
      }),
    )
    await this.reload()
    return runId
  }

  async setRunChat(bot: Bot, runId: string, chatRunId: string): Promise<void> {
    await this.changeNote(`${this.roomNow(bot) ?? bot.room}/runs/${runId}.md`, (note) => ({
      fields: { ...note.fields, chatRunId },
      body: note.body,
    }))
    await this.reload()
  }

  /** `chatRunId` null: its chat leads nowhere, as no agent was asked in it. */
  async endRun(
    bot: Bot,
    runId: string,
    end: Pick<BotRun, 'status' | 'text'> & Partial<Pick<BotRun, 'cards' | 'suggestions' | 'chatRunId'>>,
  ): Promise<void> {
    const { text, chatRunId, ...fields } = end
    await this.changeNote(`${this.roomNow(bot) ?? bot.room}/runs/${runId}.md`, (note) => {
      const { chatRunId: known, ...kept } = note.fields
      const chat = chatRunId === undefined ? known : chatRunId
      return {
        fields: { ...kept, ...fields, ...(chat ? { chatRunId: chat } : {}), endedAt: new Date().toISOString() },
        body: text,
      }
    })
    await this.reload()
  }

  // --- the notes of a Bot ---

  /** What a Bot goes by, as it is given each time. */
  async notesOf(room: string): Promise<BotNotes> {
    const skills = await Promise.all(this.skills(room).map(async (file) => ({ name: file.basename, text: await this.app.vault.read(file) })))
    return {
      soul: await this.readNote(`${room}/${SOUL_NOTE}`),
      agents: await this.readNote(`${room}/${AGENTS_NOTE}`),
      memory: await this.readNote(`${room}/${MEMORY_NOTE}`),
      skills,
    }
  }

  /** The notes with the steps it repeats, by name. */
  skills(room: string): TFile[] {
    return listFilesInFolder(this.app, `${room}/${SKILLS_FOLDER}`, { markdownOnly: true, recursive: false }).sort((a, b) => a.basename.localeCompare(b.basename))
  }

  /** Changes a note of a Bot in one go; one that is not there begins empty. */
  async changeText(path: string, change: (text: string) => string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) await this.app.vault.process(file, change)
    else await this.writeNote(path, change(''))
  }

  async removeNote(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (file) await this.app.fileManager.trashFile(file)
  }

  noteFile(path: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? file : null
  }

  async readNote(path: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? this.app.vault.read(file) : ''
  }

  /**
   * Saves what the user typed over `before` in a note of a Bot, wherever its
   * room is by now. The path that was written, or null when the Bot is gone.
   * Throws ChangedElsewhereError, with the note as it is, when it changed meanwhile.
   */
  async saveTyped(botId: string, note: string, text: string, before: string): Promise<string | null> {
    const bot = this.bot(botId)
    if (!bot) return null
    const path = `${bot.room}/${note}`
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) {
      await this.writeNote(path, text)
      return path
    }
    await this.app.vault.process(file, (current) => {
      if (current !== before && current !== text) throw new ChangedElsewhereError()
      return text
    })
    return path
  }

  async writeNote(path: string, text: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) {
      await this.app.vault.modify(file, text)
      return
    }
    await this.ensureFolder(path.slice(0, path.lastIndexOf('/')))
    await this.app.vault.create(path, text)
  }

  // --- reading ---

  private get aiFolder(): string {
    return this.pathManager.getAiPath?.() ?? 'TaskChute/AI'
  }

  private get botsFolder(): string {
    return `${this.aiFolder}/Bots`
  }

  private get itemsFolder(): string {
    return `${this.aiFolder}/Items`
  }

  private isOurs(path: string): boolean {
    return [this.botsFolder, this.itemsFolder].some((folder) => path === folder || path.startsWith(`${folder}/`))
  }

  private itemPath(itemId: string): string {
    return `${this.itemsFolder}/${itemId}.md`
  }

  /** The folder of a Bot named so; throws when another has it. */
  private roomOf(name: string, of?: Bot): string {
    const room = normalizePath(`${this.botsFolder}/${name}`)
    const same = listFoldersInFolder(this.app, this.botsFolder, { recursive: false }).find(
      ({ path }) => path.toLowerCase() === room.toLowerCase(),
    )
    if (same && same.path !== of?.room) throw new BotNameTakenError(name)
    return room
  }

  private scheduleReload(): void {
    window.clearTimeout(this.reloadTimer)
    this.reloadTimer = window.setTimeout(() => {
      this.reload().catch((error: unknown) => console.error('[Bot] Could not read the notes', error))
    }, RELOAD_MS)
  }

  private async readBots(): Promise<Bot[]> {
    const bots: Bot[] = []
    for (const { path } of listFoldersInFolder(this.app, this.botsFolder, { recursive: false })) {
      const text = await this.textOf(`${path}/${SETTINGS_FILE}`)
      const settings = text === null ? null : readSettings(text)
      const id = settings?.['id']
      // Copied by hand, two rooms have the same id: the questions belong to the first.
      if (!settings || typeof id !== 'string' || bots.some((bot) => bot.id === id)) continue
      const hasJobNotes = typeof settings['schemaVersion'] === 'number' && settings['schemaVersion'] >= SETTINGS_VERSION
      bots.push({
        id,
        name: path.slice(path.lastIndexOf('/') + 1),
        room: path,
        createdAt: typeof settings['createdAt'] === 'string' ? settings['createdAt'] : '',
        projects: readProjects(settings['projects']),
        host: AI_TASK_HOSTS.find((host) => host === settings['host']) ?? null,
        jobs: hasJobNotes ? await this.readJobs(path) : originalJobs(settings['schedule']),
        hasJobNotes,
        archived: settings['archived'] === true,
      })
    }
    return bots.sort((a, b) => Number(a.archived) - Number(b.archived) || a.createdAt.localeCompare(b.createdAt))
  }

  private async readJobs(room: string): Promise<BotJob[]> {
    const files = listFilesInFolder(this.app, `${room}/${JOBS_FOLDER}`, { markdownOnly: true, recursive: false })
    const texts = await Promise.all(files.map((file) => this.textOf(file.path)))
    const jobs = inJobOrder(files.flatMap((file, index) => (texts[index] === null ? [] : [readJobNote(texts[index], file.path)])))
    // One note copied from another would run twice at each time.
    return jobs.map(({ createdAt: _createdAt, ...job }, index) => {
      const isCopy = job.id !== '' && jobs.findIndex(({ id }) => id === job.id) < index
      return isCopy ? { ...job, problem: 'sameId' } : job
    })
  }

  private async readItems(): Promise<BotItem[]> {
    const files = listFilesInFolder(this.app, this.itemsFolder, { markdownOnly: true, recursive: false })
    const items = await Promise.all(files.map((file) => this.partsOf(file, readItem)))
    return items.flatMap((item) => (item ? [item] : [])).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private async readSuggestions(bot: Bot): Promise<BotSuggestion[]> {
    const files = listFilesInFolder(this.app, `${bot.room}/suggestions`, { markdownOnly: true, recursive: false })
    const found = await Promise.all(files.map((file) => this.partsOf(file, readSuggestion)))
    return found.flatMap((suggestion) => (suggestion ? [suggestion] : [])).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private async readRuns(bot: Bot): Promise<BotRun[]> {
    const files = listFilesInFolder(this.app, `${bot.room}/runs`, { markdownOnly: true, recursive: false })
      // Their names begin with the time.
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(0, RUNS_READ)
    const runs = await Promise.all(files.map((file) => this.partsOf(file, readRun)))
    return runs.flatMap((run) => (run ? [run] : [])).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  private async partsOf<T>(file: TFile, read: (parts: NoteParts, file: TFile) => T | null): Promise<T | null> {
    const parts = readNoteParts((await this.textOf(file.path)) ?? '')
    return parts && read(parts, file)
  }

  private async textOf(path: string): Promise<string | null> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) {
      this.read.delete(path)
      return null
    }
    const known = this.read.get(path)
    if (known?.mtime === file.stat.mtime) return known.text
    const { mtime } = file.stat
    try {
      const text = await this.app.vault.read(file)
      this.read.set(path, { mtime, text })
      return text
    } catch (error) {
      // One note out of reach does not take the others with it.
      console.error('[Bot] Could not read a note', path, error)
      return null
    }
  }

  // --- writing ---

  private async ensureFolder(path: string): Promise<void> {
    let made = ''
    for (const part of path.split('/')) {
      made = made ? `${made}/${part}` : part
      if (!(this.app.vault.getAbstractFileByPath(made) instanceof TFolder)) await this.pathManager.ensureFolderExists(made)
    }
  }

  /** `change` gives the note as it is to be, or null to leave it. */
  private async changeNote(path: string, change: (parts: NoteParts) => NoteParts | null): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) return
    this.read.delete(path)
    await this.app.vault.process(file, (text) => {
      const parts = readNoteParts(text)
      const changed = parts && change(parts)
      return changed ? writeNoteParts(changed) : text
    })
  }

  private async changeSettings(bot: Bot, change: (settings: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    const path = `${bot.room}/${SETTINGS_FILE}`
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) return
    this.read.delete(path)
    await this.app.vault.process(file, (text) => {
      const settings = readSettings(text)
      return settings ? `${JSON.stringify(change(settings), null, 2)}\n` : text
    })
    await this.reload()
  }

  /** A note, or a folder of them, was renamed: the Bots go on looking after it, and asking about it. */
  private async followProject(oldPath: string, path: string): Promise<void> {
    const moved = (project: string): string =>
      project === oldPath || project.startsWith(`${oldPath}/`) ? path + project.slice(oldPath.length) : project
    for (const bot of this.bots_) {
      if (bot.projects === 'all' || !bot.projects.some((project) => moved(project) !== project)) continue
      await this.changeSettings(bot, (settings) => {
        const projects = readProjects(settings['projects'])
        return { ...settings, projects: projects === 'all' ? projects : projects.map(moved) }
      })
    }
    let isChanged = false
    for (const [botId, suggestions] of [...this.suggestions_]) {
      const room = this.bot(botId)?.room
      for (const { suggestionId, project } of suggestions) {
        if (!room || !project || moved(project) === project) continue
        isChanged = true
        await this.changeNote(`${room}/suggestions/${suggestionId}.md`, ({ fields, body }) => ({ fields: { ...fields, project: moved(project) }, body }))
      }
    }
    for (const item of [...this.items_]) {
      const target = targetOf(item)
      if (moved(target) === target) continue
      isChanged = true
      const dedupeKey = item.dedupeKey.slice(0, -target.length) + moved(target)
      await this.changeNote(this.itemPath(item.itemId), ({ fields, body }) => ({ fields: { ...fields, dedupeKey }, body }))
    }
    if (isChanged) await this.reload()
  }
}

/** One that is not run needs none yet. */
function needsId({ id, problem }: BotJob): boolean {
  return id === '' && problem === null
}

function defaultSoul(name: string): string {
  return [
    `# ${name}`,
    `- ${t('bot.soul.look', 'Look over the goals and projects, and offer the next step')}`,
    `- ${t('bot.soul.ask', 'Do not go ahead alone. The user decides: ask in the list of what waits')}`,
    `- ${t('bot.soul.estimates', 'Do not change the estimates the user entered')}`,
    '',
  ].join('\n')
}

/** Lowercase, so that it can be a file name everywhere. */
function newId(prefix: string): string {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${prefix}-${Date.now().toString(36)}${random}`
}

function readSettings(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function readProjects(value: unknown): BotProjects {
  return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string') : 'all'
}

function readItem({ fields, body }: NoteParts, file: TFile): BotItem | null {
  const status = ITEM_STATUSES.find((known) => known === fields['status'])
  const bot = textField(fields, 'bot')
  const question = textField(fields, 'question')
  if (!status || !bot || !question || fields['kind'] !== 'card') return null
  const { options } = fields
  return {
    itemId: file.basename,
    status,
    createdAt: textField(fields, 'createdAt') ?? '',
    bot,
    dedupeKey: textField(fields, 'dedupeKey') ?? '',
    question,
    options: Array.isArray(options) ? options.map(String) : [],
    answer: textField(fields, 'answer'),
    answeredAt: textField(fields, 'answeredAt'),
    answeredVia: viaField(fields),
    exchanges: readItemExchanges(fields),
    reason: body,
    changedAt: file.stat.mtime,
  }
}

function readSuggestion({ fields, body }: NoteParts, file: TFile): BotSuggestion | null {
  const status = SUGGESTION_STATUSES.find((known) => known === fields['status'])
  const title = textField(fields, 'title')
  if (!status || !title) return null
  return {
    suggestionId: file.basename,
    status,
    createdAt: textField(fields, 'createdAt') ?? '',
    title,
    project: textField(fields, 'project'),
    reason: body,
  }
}

function readRun({ fields, body }: NoteParts, file: TFile): BotRun | null {
  const kind = textField(fields, 'kind')
  const status = RUN_STATUSES.find((known) => known === fields['status'])
  const startedAt = textField(fields, 'startedAt')
  if (!kind || !status || !startedAt) return null
  const { skipped } = fields
  const chatRunId = textField(fields, 'chatRunId')
  return {
    runId: file.basename,
    kind,
    name: textField(fields, 'name'),
    status,
    startedAt,
    endedAt: textField(fields, 'endedAt'),
    cards: countField(fields, 'cards'),
    suggestions: countField(fields, 'suggestions'),
    skipped: skipped === 'closed' || skipped === 'limit' || skipped === 'quota' || skipped === 'busy' ? skipped : null,
    text: body,
    ...(fields['aiTask'] === true ? { aiTask: true } : {}),
    ...(chatRunId ? { chatRunId } : {}),
  }
}

function refuseTask(text: string, path: string): void {
  if (readJobNote(text, path).kind === 'ai-task') throw new JobIsTaskError()
}
