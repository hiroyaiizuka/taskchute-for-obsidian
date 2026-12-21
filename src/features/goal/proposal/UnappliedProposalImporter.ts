import type { TFile } from 'obsidian'
import type TaskChutePlusPlugin from '@/main'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf } from '@/features/project/instructions/ProjectInstructionsStore'
import { getGoalFolderPath } from '../GoalConfig'
import { goalTemplateHeadings } from '../registerGoalCommands'
import { AI_PROPOSAL_UPDATE_KEYS, parseAiProposal, type AiProposal, type AiProposalUpdateKey } from './AiProposal'
import { creationKey, logLines, type AiProposalApplyResult } from './AiProposalApplier'
import { isProposalPath, isProposalWatched } from './ProposalInbox'
import { captureFileSnapshot, StaleTargetError, verifyFileSnapshot, type FileSnapshot } from './proposalDiff'
import { receiveProposal } from './receiveProposal'
import { includeSessionWrites, proposalStateFor } from './proposalState'
import { proposalRetry } from './proposalRetry'
import { openWrittenNotes, updateKey } from './openWrittenNotes'

export type ProposalHost = Pick<TaskChutePlusPlugin, 'app' | 'settings' | 'pathManager' | '_notify'>
export type Choice = { key: string; field: string } & (
  | { kind: 'update'; field: AiProposalUpdateKey; value: string }
  | { kind: 'task'; value: AiProposal['tasks'][number] }
  | { kind: 'goal'; value: AiProposal['goals'][number] }
  | { kind: 'log'; value: AiProposal['log'][number] }
)

export function choicesOf(proposal: AiProposal): Choice[] {
  const items: Choice[] = []
  for (const field of AI_PROPOSAL_UPDATE_KEYS[proposal.target.kind]) {
    const value = proposal.update?.[field]
    if (value) items.push({ kind: 'update', field, value, key: updateKey(field, value) })
  }
  proposal.tasks.forEach((value, i) => items.push({
    kind: 'task', value, field: 'task-' + i, key: creationKey('task', value.name),
  }))
  proposal.goals.forEach((value, i) => items.push({
    kind: 'goal', value, field: 'goal-' + i, key: creationKey('goal', value.name),
  }))
  proposal.log.forEach((value, i) => items.push({
    kind: 'log', value, field: 'log-' + i, key: 'log:' + logLines([value]),
  }))
  return items
}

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

export function fresh(mtime: number | undefined, file: TFile): boolean {
  const age = Date.now() - (mtime ?? NaN)
  return age >= 0 && age <= 86_400_000 && file.stat.mtime > 0 && file.stat.mtime <= (mtime ?? 0)
}

export class ReviewError extends Error {}

export interface Preview {
  proposalText: string
  recordText: string | null
  proposal: AiProposal
  target: TFile
  note: FileSnapshot
  rules?: FileSnapshot
  items: Choice[]
  written: Set<string>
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

function succeeded(items: Choice[], result: AiProposalApplyResult): Choice[] {
  let logged = result.logged
  const created = new Set(result.createdKeys)
  return items.filter(item => {
    if (item.kind === 'update') return result.updatedFields.includes(item.field)
    if (item.kind === 'log') return logged-- > 0
    return created.has(item.key)
  })
}

export class UnappliedProposalImporter {
  private readonly record: string
  private readonly store: ProjectInstructionsStore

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
    const { proposal } = parsed
    const items = choicesOf(proposal)
    if (!items.length || new Set(items.map(item => item.key)).size !== items.length) {
      throw new ReviewError(t('goals.proposal.badData'))
    }
    const { recordText, written } = await this.readRecord()
    this.guard()
    const target = resolveTarget(this.plugin, proposal.target)
    const note = await captureFileSnapshot(vault, target)
    this.guard()
    const rules = proposal.update?.instructions ? await this.store.readProposalTarget(target) : undefined
    this.guard()
    const stat = await vault.adapter.stat(this.path).catch(() => null)
    this.guard()
    const caution = recordText !== null || !fresh(stat?.mtime, target)
    return { proposalText, recordText, proposal, target, note, rules, items, written, caution }
  }

  // Finish recording completed writes even if the plugin stopped during creation.
  private async verifyInbox(preview: Preview, recordText = preview.recordText): Promise<void> {
    const { adapter } = this.plugin.app.vault
    if ((await this.readRecord()).recordText !== recordText) throw new StaleTargetError(this.record)
    this.guardRecord()
    if (await adapter.read(this.path) !== preview.proposalText) throw new StaleTargetError(this.path)
    this.guardRecord()
  }

  async apply(preview: Preview, keys: Set<string>, open: () => boolean): Promise<'done' | 'partial' | 'failed' | 'unrecorded'> {
    const items = preview.items.filter(item => keys.has(item.key) && !preview.written.has(item.key))
    if (!items.length) return 'failed'
    const selected = selectedProposal(preview.proposal, items)
    const { target, note, rules } = preview
    const { app, settings } = this.plugin
    const { vault } = app
    const { adapter } = vault
    this.guard()
    // A removed note would otherwise fail the snapshot check as a generic edit.
    if (resolveTarget(this.plugin, selected.target) !== target) throw new StaleTargetError(note.path)
    if (selected.update?.instructions && rules) {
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
    if (!result) return 'failed'
    const successes = succeeded(items, result)
    const written = new Set([...preview.written, ...successes.map(item => item.key)])
    // The notes exist even if the record write or readback fails.
    const { revisions } = proposalStateFor(app, this.path)
    revisions.merge(written)
    const record = JSON.stringify([...written])
    const complete = !result.failed.length && preview.items.every(item => written.has(item.key))
    try {
      await this.verifyInbox(preview)
      if (successes.length) await adapter.write(this.record, record)
      const retry = proposalRetry(adapter, this.path, preview.proposalText)
      const failedUpdate = result.failed.some(item => item.kind === 'target') ? selected.update : undefined
      await retry.save(result, failedUpdate, revisions.keepNew(preview.proposal))
      if (!successes.length) return 'failed'
      await this.verifyInbox(preview, record)
    } catch {
      return 'unrecorded'
    }
    if (complete && this.available()) {
      // A verified record also prevents a duplicate if cleanup fails.
      await adapter.remove(this.path).catch(() => undefined)
    }
    const files = [...result.written, ...result.created]
    if (this.active() && files.length) {
      await openWrittenNotes(app.workspace, files, null).catch(error => console.warn('[Goals] Opening notes failed', error))
    }
    return complete ? 'done' : 'partial'
  }
}
