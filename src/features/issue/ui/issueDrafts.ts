/** What is typed into the cards and is in no note yet (LEV-757). */
import type { TFile } from 'obsidian'
import type { SeenIssue } from '../IssueRefs'
import type { ShownCard } from '../IssueRepository'
import type { IssueCardEditor } from './IssueCardEditor'
import type { CardField } from './IssueCardFields'

export interface Draft {
  text: string
  /** The card it was typed into. */
  shown: ShownCard
  /**
   * Why it is not in its note though that was tried. `refused`: the note changed
   * elsewhere, so the same text is not tried again. Null: not tried yet.
   */
  problem: 'refused' | 'failed' | null
}

/** By note, so that no redraw and no closing of the screen loses a text. */
export class IssueDrafts {
  /** What writes into the notes: the open cards of every screen, and what saves a text without one. */
  readonly editors = new Set<IssueCardEditor>()
  /** The issue screens that are open. */
  readonly screens = new Set<object>()
  private readonly byFile = new Map<TFile, Map<CardField, Draft>>()
  private readonly movedTo = new WeakMap<TFile, TFile>()

  files(): TFile[] {
    return [...this.byFile.keys()]
  }

  of(file: TFile): ReadonlyMap<CardField, Draft> {
    return this.byFile.get(file) ?? new Map<CardField, Draft>()
  }

  /** A text that could not be written is there. */
  hasProblem(file: TFile): boolean {
    return [...this.of(file).values()].some(({ problem }) => problem !== null)
  }

  set(file: TFile, field: CardField, draft: Draft): void {
    this.byFile.set(file, (this.byFile.get(file) ?? new Map<CardField, Draft>()).set(field, draft))
  }

  delete(file: TFile, field: CardField): void {
    const fields = this.byFile.get(file)
    fields?.delete(field)
    if (fields?.size === 0) this.byFile.delete(file)
  }

  clear(file: TFile): void {
    this.byFile.delete(file)
  }

  /** The file a note has now, when it was followed from `file`. */
  now(file: TFile): TFile {
    let now = file
    for (let next = this.movedTo.get(now); next; next = this.movedTo.get(now)) now = next
    return now
  }

  /**
   * Takes each text and each open card along to the file its note has now, and
   * tells which texts went. One for a field that has another text there stays where it is.
   */
  follow(findMoved: (seen: SeenIssue) => TFile | null): { file: TFile; field: CardField; draft: Draft }[] {
    const moved: { file: TFile; field: CardField; draft: Draft }[] = []
    for (const from of this.files()) {
      for (const [field, draft] of [...this.of(from)]) {
        const file = findMoved(draft.shown.note)
        if (!file || this.of(file).has(field)) continue
        draft.shown = withFile(draft.shown, file)
        this.movedTo.set(from, file)
        this.delete(from, field)
        this.set(file, field, draft)
        moved.push({ file, field, draft })
      }
    }
    for (const editor of this.editors) {
      const file = findMoved(editor.note)
      if (!file) continue
      this.movedTo.set(editor.file, file)
      editor.follow(file)
    }
    return moved
  }
}

const stores = new WeakMap<object, IssueDrafts>()

export function draftsIn(vault: object): IssueDrafts {
  const known = stores.get(vault) ?? new IssueDrafts()
  stores.set(vault, known)
  return known
}

/** The same card, to be saved into another file. What it says stays, so a change in that file is still seen as one. */
export function withFile(shown: ShownCard, file: TFile): ShownCard {
  return { ...shown, note: { ...shown.note, file, path: file.path } }
}
