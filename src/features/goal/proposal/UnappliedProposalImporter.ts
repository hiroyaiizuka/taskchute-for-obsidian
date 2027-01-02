import type { TFile } from 'obsidian'
import type TaskChutePlusPlugin from '@/main'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readWikilinkPath } from '@/utils/wikilink'
import { taskProjectFields } from '@/features/project/taskProject'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf } from '@/features/project/instructions/ProjectInstructionsStore'
import { getGoalFolderPath, GOAL_PARENT_KEY } from '../GoalConfig'
import { goalTemplateHeadings } from '../registerGoalCommands'
import { parseAiProposal, type AiProposal } from './AiProposal'
import { isProposalPath, isProposalWatched } from './ProposalInbox'
import { captureFileSnapshot, StaleTargetError, verifyFileSnapshot, type FileSnapshot } from './proposalDiff'
import { candidateName, choicesOf, matchesCreation, matchesText, noteFields, type Choice } from './proposalNoteMatch'
import { receiveProposal } from './receiveProposal'
import { includeSessionWrites, proposalStateFor } from './proposalState'
import { proposalRetry } from './proposalRetry'
import { openWrittenNotes } from './openWrittenNotes'

export { choicesOf, type Choice }
export type ProposalHost = Pick<TaskChutePlusPlugin, 'app' | 'settings' | 'pathManager' | '_notify'>

export function parseRecord(text: string | null): Set<string> {
  if (text === null) return new Set()
  const keys: unknown = JSON.parse(text)
  if (!Array.isArray(keys) || !keys.every(key => typeof key === 'string')) throw new Error('Invalid proposal record')
  return new Set<string>(keys)
}

export function resolveTarget(plugin: ProposalHost, target: AiProposal['target']): TFile {
  const folder = target.kind === 'goal' ? getGoalFolderPath(plugin.settings) : projectsFolderOf(plugin.pathManager)
  if (!folder) throw new ReviewError(t('goals.proposal.noFolder'))
  const matches = listFilesInFolder(plugin.app, folder, { markdownOnly: true }).filter(file => file.basename === target.name)
  if (matches.length !== 1) throw new ReviewError(t(matches.length ? 'goals.proposal.duplicate' : 'goals.proposal.missing'))
  return matches[0]
}

export class ReviewError extends Error {}

export interface Preview {
  proposalText: string
  recordText: string | null
  proposal: AiProposal
  target: TFile
  note: FileSnapshot
  rules?: FileSnapshot
  writtenRulesForDisplay?: FileSnapshot
  items: Choice[]
  written: Set<string>
  matched: Set<string>
  caution: boolean
}

function selectedProposal(original: AiProposal, items: Choice[]): AiProposal {
  const selected: AiProposal = { version: original.version, target: original.target, tasks: [], goals: [], log: [] }
  for (const item of items) {
    switch (item.kind) {
      case 'task': selected.tasks.push(item.value); break
      case 'goal': selected.goals.push(item.value); break
      case 'log': selected.log.push(item.value); break
      case 'update': (selected.update ??= {})[item.field] = item.value; break
    }
  }
  return selected
}

export class UnappliedProposalImporter {
  private readonly record: string
  private readonly store: ProjectInstructionsStore
  /** The proposal as the person was shown it, kept even when it cannot be imported. */
  private shown?: string

  constructor(readonly plugin: ProposalHost, readonly path: string, private readonly active: () => boolean) {
    this.record = path.replace(/\.json$/u, '.written.json')
    this.store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
  }

  available(): boolean {
    return this.active() && this.canRecord()
  }

  private canRecord(): boolean {
    return isProposalPath(this.path) && !isProposalWatched(this.plugin.app.vault.adapter, this.path)
  }

  private guard(): void {
    if (!this.available()) throw new ReviewError(t('goals.proposal.busy'))
  }

  private guardRecord(): void {
    if (!this.canRecord()) throw new ReviewError(t('goals.proposal.busy'))
  }

  private async readRecord(): Promise<{ recordText: string | null; written: Set<string> }> {
    const { adapter } = this.plugin.app.vault
    this.guardRecord()
    try {
      const exists = await adapter.exists(this.record)
      this.guardRecord()
      const recordText = exists ? await adapter.read(this.record) : null
      return { recordText, written: includeSessionWrites(this.plugin.app, this.path, parseRecord(recordText)) }
    } catch (error) {
      if (error instanceof ReviewError) throw error
      throw new ReviewError(t('goals.proposal.badRecord'))
    }
  }

  async preview(): Promise<Preview> {
    const { vault } = this.plugin.app
    this.guard()
    const proposalText = await vault.adapter.read(this.path)
    this.guard()
    const parsed = parseAiProposal(proposalText)
    if (!parsed.ok) throw new ReviewError(t('goals.proposal.badData'))
    this.shown = proposalText
    const { proposal } = parsed
    const items = choicesOf(proposal)
    if (!items.length || new Set(items.map(item => item.key)).size !== items.length) {
      throw new ReviewError(t('goals.proposal.badData'))
    }
    const { recordText, written } = await this.readRecord()
    this.guard()
    if (items.some(item => item.kind === 'task' && !written.has(item.key))) {
      await this.plugin.pathManager?.requireGroupFolderPath?.('task')
      this.guard()
    }
    const status = await this.inspectNotes(proposal, items, written)
    const writtenRulesForDisplay = proposal.update?.instructions && !status.rules
      ? await this.store.readProposalTarget(status.target).catch(() => undefined)
      : undefined
    this.guard()
    return { proposalText, recordText, proposal, items, written, ...status, writtenRulesForDisplay }
  }

  async inspectNotes(proposal: AiProposal, items: Choice[], written: Set<string>) {
    const { app, settings, pathManager } = this.plugin
    const target = resolveTarget(this.plugin, proposal.target)
    const note = await captureFileSnapshot(app.vault, target)
    if (note.raw === null || !noteFields(note.raw)) throw new ReviewError(t('goals.proposal.unreadable'))
    this.guard()
    const pending = items.filter(item => !written.has(item.key))
    const rules = pending.some(item => item.field === 'instructions') ? await this.store.readProposalTarget(target) : undefined
    if (rules?.raw != null && !noteFields(rules.raw)) throw new ReviewError(t('goals.proposal.unreadable'))
    this.guard()
    const matched = new Set<string>()
    const folders = new Map<string, TFile[]>()
    let proposed: number | undefined
    let caution = false
    for (const item of pending) {
      if (item.kind === 'update' || item.kind === 'log') {
        const raw = item.field === 'instructions' ? rules?.raw : note.raw
        if (raw && matchesText(item, raw)) matched.add(item.key)
        continue
      }
      const folder = item.kind === 'goal' ? getGoalFolderPath(settings) : pathManager?.getTaskFolderPath?.()
      if (!folder?.trim()) throw new ReviewError(t('goals.proposal.noFolder'))
      const files = folders.get(folder) ?? listFilesInFolder(app, folder, { markdownOnly: true })
      folders.set(folder, files)
      let count = 0
      let uncertain = false
      for (const file of files) {
        if (file === target || !candidateName(item, file.basename)) continue
        const raw = await app.vault.read(file)
        this.guard()
        const frontmatter = noteFields(raw)
        if (!frontmatter) throw new ReviewError(t('goals.proposal.unreadable'))
        const project = proposal.target.kind === 'project'
        const link = readWikilinkPath(frontmatter[item.kind === 'goal' ? GOAL_PARENT_KEY : proposal.target.kind])
        if (!link && !(project && frontmatter.project_path)) continue
        const destination = project
          ? taskProjectFields({ app, plugin: this.plugin }, file.path, frontmatter).projectPath
          : link && app.metadataCache.getFirstLinkpathDest(link, file.path)?.path
        if (destination !== target.path) {
          if (!destination || (!project && link === target.basename)) uncertain = true
          continue
        }
        if (item.kind === 'task' && !item.value.date && proposed === undefined) {
          const stat = await app.vault.adapter.stat(this.path).catch(() => null)
          this.guard()
          proposed = stat?.type === 'file' ? stat.mtime : 0
        }
        if (matchesCreation(item, raw, frontmatter, file.stat?.ctime, proposed ?? 0)) count++
        else uncertain = true
      }
      if (count === 1) matched.add(item.key)
      else if (uncertain || count > 1) caution = true
    }
    return { target, note, rules, matched, caution }
  }

  private async verifyInbox(preview: Preview): Promise<void> {
    const { adapter } = this.plugin.app.vault
    if ((await this.readRecord()).recordText !== preview.recordText) throw new StaleTargetError(this.record)
    this.guardRecord()
    if (await adapter.read(this.path) !== preview.proposalText) throw new StaleTargetError(this.path)
    this.guardRecord()
  }

  canDiscard(): boolean {
    return this.shown !== undefined && this.available()
  }

  /** The record of what was written stays, so the same proposal sent again does not repeat it. */
  async discard(open: () => boolean): Promise<'discarded' | 'notDiscarded'> {
    const { adapter } = this.plugin.app.vault
    this.guard()
    const text = this.shown
    if (text === undefined || await adapter.read(this.path) !== text) throw new StaleTargetError(this.path)
    this.guard()
    if (!open()) throw new StaleTargetError(this.path)
    try {
      await adapter.remove(this.path)
    } catch {
      return 'notDiscarded'
    }
    await proposalRetry(adapter, this.path, text).clear()
    return 'discarded'
  }

  async apply(preview: Preview, keys: Set<string>, open: () => boolean): Promise<'done' | 'partial' | 'outdated' | 'failed' | 'unrecorded'> {
    const items = preview.items.filter(item => keys.has(item.key) && !preview.written.has(item.key) && !preview.matched.has(item.key))
    if (!items.length) return 'failed'
    const selected = selectedProposal(preview.proposal, items)
    const { target, note, rules } = preview
    const { app, settings } = this.plugin
    const { vault } = app
    const { adapter } = vault
    this.guard()
    // A removed note would otherwise fail the snapshot check as a generic edit.
    if (resolveTarget(this.plugin, selected.target) !== target) throw new StaleTargetError(note.path)
    if (preview.items.some(item => item.kind === 'task' || item.kind === 'goal')) {
      const current = await this.inspectNotes(preview.proposal, preview.items, preview.written)
      if (current.caution !== preview.caution || preview.items.some(item => current.matched.has(item.key) !== preview.matched.has(item.key))) {
        throw new StaleTargetError(note.path)
      }
    }
    if (rules) {
      const current = await this.store.readProposalTarget(target)
      if (current.path !== rules.path) throw new StaleTargetError(rules.path)
      this.guard()
      await verifyFileSnapshot(vault, rules)
    }
    this.guard()
    await verifyFileSnapshot(vault, note)
    await this.verifyInbox(preview)
    this.guard()
    if (!open()) throw new StaleTargetError(this.path)
    if (target.path !== note.path || resolveTarget(this.plugin, selected.target) !== target) throw new StaleTargetError(note.path)
    const retry = proposalRetry(adapter, this.path, preview.proposalText)
    try {
      await retry.mark()
    } catch {
      return 'failed'
    }
    const active = () => this.available() && target.path === note.path && vault.getAbstractFileByPath(note.path) === target
    const result = await receiveProposal({
      app, isActive: active, notify: () => undefined,
      goalFolder: getGoalFolderPath(settings) ?? '', headings: goalTemplateHeadings(),
      createTask: (name, date, options) => new TaskCreationService(this.plugin).createTaskFile(name, date, undefined, options),
      approvedProjectUpdates: { content: note, instructions: selected.update?.instructions ? rules : undefined },
      readInstructions: project => this.store.readProposalTarget(project),
      saveInstructions: (project, text, expected) => this.store.saveApproved(project, text, expected, active),
      approvedGoal: selected.target.kind === 'goal' ? note : undefined,
    }, JSON.stringify(selected), target, selected.target.kind)
    // The notes exist even if the plugin stopped, the CLI rewrote the proposal or the record write fails.
    const { revisions } = proposalStateFor(app, this.path)
    if (result && (result.createdKeys.length + result.updated + result.logged)) {
      revisions.merge(preview.matched)
    }
    if (result) revisions.remember(selected, result)
    await retry.save(selected, result, undefined, false, revisions.keepNew(preview.proposal))
    if (!result || !(result.createdKeys.length + result.updated + result.logged)) return 'failed'
    try {
      await this.readRecord().catch(() => this.readRecord())
      const record = JSON.stringify(revisions.written())
      await adapter.write(this.record, record)
      if (await adapter.read(this.record) !== record) throw new StaleTargetError(this.record)
    } catch {
      return 'unrecorded'
    }
    const written = new Set(revisions.written())
    const complete = preview.items.every(item => written.has(item.key))
    const rewritten = await adapter.read(this.path).catch(() => null) !== preview.proposalText
    if (complete && !rewritten && this.available()) {
      // A verified record also prevents a duplicate if cleanup fails.
      await adapter.remove(this.path).catch(() => undefined)
    }
    const files = [...result.written, ...result.created]
    if (this.active() && files.length) {
      await openWrittenNotes(app.workspace, files, null).catch(error => console.warn('[Goals] Opening notes failed', error))
    }
    if (rewritten || result.stale) return 'outdated'
    return complete ? 'done' : 'partial'
  }
}
