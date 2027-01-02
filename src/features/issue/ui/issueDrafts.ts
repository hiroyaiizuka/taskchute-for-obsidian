/** What is typed into the cards and is in no note yet (LEV-757). */
import type { TFile } from 'obsidian'
import type { SeenIssue } from '../IssueRefs'
import type { ShownCard } from '../IssueRepository'
import type { CardField } from './IssueCardFields'

export interface Draft {
  text: string
  /** The card it was typed into. */
  shown: ShownCard
  /** The note changed elsewhere, so this text was not saved; the same text is not tried again. */
  isRefused: boolean
}

/** By note, so that no redraw and no closing of the screen loses a text. */
export class IssueDrafts {
  private readonly byFile = new Map<TFile, Map<CardField, Draft>>()

  files(): TFile[] {
    return [...this.byFile.keys()]
  }

  of(file: TFile): ReadonlyMap<CardField, Draft> {
    return this.byFile.get(file) ?? new Map<CardField, Draft>()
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

  /** Takes each text along to the file its note has now. One for a field that has another text there stays where it is. */
  follow(findMoved: (seen: SeenIssue) => TFile | null): void {
    for (const file of this.files()) {
      for (const [field, draft] of [...this.of(file)]) {
        const now = findMoved(draft.shown.note)
        if (!now || this.of(now).has(field)) continue
        draft.shown = withFile(draft.shown, now)
        this.delete(file, field)
        this.set(now, field, draft)
      }
    }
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
