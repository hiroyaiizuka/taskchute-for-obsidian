import { TFile, type Vault } from 'obsidian'
import { stripFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import { extractSection } from '../GoalPath'

export interface DiffLine {
  kind: 'same' | 'remove' | 'add'
  text: string
}

/** Stable LCS. Keep matching ends and show a replacement for very large middles. */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.split(/\r?\n/) : []
  const b = after ? after.split(/\r?\n/) : []
  const lines: DiffLine[] = []
  let first = 0
  while (first < a.length && a[first] === b[first]) lines.push({ kind: 'same', text: a[first++] })
  let m = a.length - first
  let n = b.length - first
  while (m && n && a[first + m - 1] === b[first + n - 1]) {
    m--
    n--
  }
  const width = n + 1
  const cells = (m + 1) * width
  const lengths = cells <= 1_000_000 ? new Uint32Array(cells) : null
  if (lengths) {
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        const at = i * width + j
        lengths[at] = a[first + i] === b[first + j]
          ? lengths[at + width + 1] + 1
          : Math.max(lengths[at + width], lengths[at + 1])
      }
    }
  }
  let i = 0
  let j = 0
  while (i < m || j < n) {
    const at = i * width + j
    if (i < m && j < n && a[first + i] === b[first + j]) {
      lines.push({ kind: 'same', text: a[first + i++] })
      j++
    } else if (i < m && (!lengths || j === n || lengths[at + width] >= lengths[at + 1])) {
      lines.push({ kind: 'remove', text: a[first + i++] })
    } else {
      lines.push({ kind: 'add', text: b[first + j++] })
    }
  }
  for (let k = first + m; k < a.length; k++) lines.push({ kind: 'same', text: a[k] })
  return lines
}

export function renderDiffPreview(
  container: HTMLElement, before: string, after: string, labels: { empty: string; unchanged: string },
): void {
  const preview = container.createDiv({ cls: 'taskchute-proposal-diff' })
  const lines = computeLineDiff(before, after)
  if (!lines.some(line => line.kind !== 'same')) {
    preview.setText(lines.length ? labels.unchanged : labels.empty)
    return
  }
  for (const { kind, text } of lines) {
    const row = preview.createDiv({ cls: 'taskchute-proposal-diff__line is-' + kind })
    const tag = kind === 'add' ? 'ins' : kind === 'remove' ? 'del' : 'span'
    row.createSpan({ cls: 'taskchute-proposal-diff__sign', text: kind === 'add' ? '+' : kind === 'remove' ? '−' : ' ' })
    row.createEl(tag, { text: text || ' ' })
  }
}

/** Leave indentation and trailing spaces intact. Exclude the separators replaceBody supplies. */
export function extractNoteBody(raw: string): string {
  const body = stripFrontmatter(raw)
  return (body === raw ? body : body.replace(/^\r?\n/, '')).replace(/\r?\n$/, '')
}

export function extractGoalSection(raw: string, headings: readonly string[]): string {
  return extractSection(stripFrontmatter(raw), headings)
}

export interface FileSnapshot {
  path: string
  /** null means verified absent, never a read error. */
  raw: string | null
}

export class StaleTargetError extends Error {
  constructor(path: string) {
    super('Proposal target changed: ' + path)
    this.name = 'StaleTargetError'
  }
}

/** The project links its instructions to another note, which a proposal must not replace. */
export class InstructionsNotReplaceableError extends StaleTargetError {
  constructor(readonly path: string) {
    super(path)
  }
}

export function assertInstructionsFile(path: string): void {
  if (!/(^|\/)AGENTS\.md$/i.test(path)) throw new InstructionsNotReplaceableError(path)
}

type SnapshotVault = Pick<Vault, 'getAbstractFileByPath' | 'read' | 'adapter'>

export async function captureFileSnapshot(vault: SnapshotVault, target: TFile | string): Promise<FileSnapshot> {
  const path = typeof target === 'string' ? target : target.path
  if (!path) throw new StaleTargetError(path)
  const file = vault.getAbstractFileByPath(path)
  if (typeof target !== 'string' && file !== target) throw new StaleTargetError(path)
  if (file && !(file instanceof TFile)) throw new StaleTargetError(path)
  const raw = file ? await vault.read(file) : await vault.adapter.exists(path) ? await vault.adapter.read(path) : null
  if ((raw !== null && typeof raw !== 'string') ||
      (file && (file.path !== path || vault.getAbstractFileByPath(path) !== file || raw === null))) {
    throw new StaleTargetError(path)
  }
  return { path, raw }
}

export async function verifyFileSnapshot(vault: SnapshotVault, snapshot: FileSnapshot): Promise<void> {
  const current = await captureFileSnapshot(vault, snapshot.path)
  if (current.raw !== snapshot.raw) throw new StaleTargetError(snapshot.path)
}
