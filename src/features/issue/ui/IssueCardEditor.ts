/**
 * What is typed into a card, until the note has it (LEV-757). Each text keeps
 * the note it was typed over, and is saved against that one: where the note
 * changed since, nothing is written and the text stays.
 */
import type { TFile } from 'obsidian'
import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import type { HypothesisStatus, IssueValue, QuestionStatus } from '../IssueConfig'
import { issueTitle } from '../IssueFileName'
import { asReadBack } from '../IssueNoteSections'
import type { IssueNote } from '../IssueNoteReader'
import type { IssueRepository, ShownCard } from '../IssueRepository'
import { cardText } from './IssueCard'
import type { CardEditing, CardField } from './IssueCardFields'
import { draftsIn, withFile, type Draft, type IssueDrafts } from './issueDrafts'
import { sectionHeading } from './issueLabels'

export interface CardEditorOptions {
  repository: IssueRepository
  /** Says why something was not saved. */
  onFailed: (error: unknown) => void
  /** The card is to be drawn again from the note. */
  onStale: () => void
}

export class IssueCardEditor implements CardEditing {
  private saves: Promise<unknown> = Promise.resolve()
  private waiting = 0
  /** What is being written: its field holds on to what is typed, even the text from before. */
  private readonly writing = new Set<CardField>()

  constructor(
    private shown: ShownCard,
    private readonly options: CardEditorOptions,
  ) {}

  get file(): TFile {
    return this.shown.note.file
  }

  /** The note, as the card shows it. */
  get note(): IssueNote {
    return this.shown.note
  }

  /** The same note has another file now: what is typed from here on is for that one. */
  follow(file: TFile): void {
    this.shown = withFile(this.shown, file)
  }

  /** Once nothing is left to write: until then the file is not what the card will show. */
  async settled(): Promise<void> {
    while (!this.isSettled) await this.saves
  }

  get isSettled(): boolean {
    return this.waiting === 0
  }

  textOf(field: CardField): string {
    return this.draft(field)?.text ?? cardText(this.shown, field)
  }

  isUnsaved(field: CardField): boolean {
    return this.draft(field) !== undefined
  }

  type(field: CardField, text: string): void {
    const shown = this.draft(field)?.shown ?? this.shown
    if (text === cardText(shown, field) && !this.writing.has(field)) this.drafts.delete(this.file, field)
    else this.drafts.set(this.file, field, { text, shown, isRefused: false })
  }

  save(field: CardField): Promise<boolean> {
    return this.inTurn(() => this.write(field))
  }

  /** What was typed and not tried yet: for a screen that closes with the cursor still in a field. */
  saveAll(): Promise<unknown> {
    const fields = [...this.drafts.of(this.file)].filter(([, draft]) => !draft.isRefused).map(([field]) => field)
    return Promise.all(fields.map((field) => this.save(field)))
  }

  showLatest(field: CardField): void {
    this.drafts.delete(this.file, field)
    this.options.onStale()
  }

  setStatus(status: QuestionStatus | HypothesisStatus): void {
    void this.inTurn(async () => {
      try {
        const { note } = this.shown
        await this.options.repository.update(note.file, { status }, note)
        this.shown = { ...this.shown, note: { ...note, status } as ShownCard['note'] }
      } catch (error) {
        this.options.onFailed(error)
      }
      this.options.onStale()
    })
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    this.waiting += 1
    const turn = this.saves.then(work).finally(() => {
      this.waiting -= 1
    })
    this.saves = turn
    return turn
  }

  private async write(field: CardField): Promise<boolean> {
    const draft = this.draft(field)
    if (!draft) return true
    // Another note can have the name of one that is gone: only the screen finds out which one it is now.
    if (draft.isRefused || this.options.repository.isGone(this.file)) return false
    if (field === 'title' && oneLine(draft.text) === '') {
      // A note has to have one: the title it has comes back.
      this.drafts.delete(this.file, field)
      return true
    }
    this.writing.add(field)
    try {
      const written = await this.put(field, draft)
      this.shown = withText(this.shown, field, written)
      const now = this.draft(field)
      if (now === draft) this.drafts.delete(this.file, field)
      // Typed meanwhile, over what is in the note now.
      else if (now) this.drafts.set(this.file, field, { ...now, shown: withText(now.shown, field, written) })
      return true
    } catch (error) {
      draft.isRefused = error instanceof ChangedElsewhereError
      this.options.onFailed(error)
      return false
    } finally {
      this.writing.delete(field)
    }
  }

  /** Resolves to what the note has now. */
  private async put(field: CardField, { text, shown }: Draft): Promise<IssueValue | null> {
    const { repository } = this.options
    const { note } = shown
    switch (field) {
      case 'title':
        await repository.rename(note.file, oneLine(text), note)
        return issueTitle(note.file.basename)
      case 'due':
        await repository.update(note.file, { due: text || null }, note)
        return text || null
      case 'aim':
      case 'result': {
        const value = valueOf(text)
        await repository.update(note.file, { [field]: value }, note)
        return value
      }
      default:
        await repository.writeSection(note.file, field, text, sectionHeading(field), shown.sections[field] ?? '', note)
        return asReadBack(text)
    }
  }

  private get drafts(): IssueDrafts {
    return draftsIn(this.options.repository.vault)
  }

  private draft(field: CardField): Draft | undefined {
    return this.drafts.of(this.file).get(field)
  }
}

/** The card once `value` is written: the note said so, and nothing else of it was looked at. */
function withText(shown: ShownCard, field: CardField, value: IssueValue | null): ShownCard {
  switch (field) {
    case 'title':
    case 'due':
    case 'aim':
    case 'result':
      return { ...shown, note: { ...shown.note, [field]: value } }
    default:
      return { ...shown, sections: { ...shown.sections, [field]: String(value ?? '') } }
  }
}

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim()
}

/** A number is written as one, and only when it reads the same: `007` and `45%` are words. */
function valueOf(text: string): IssueValue | null {
  const line = oneLine(text)
  if (line === '') return null
  return String(Number(line)) === line && Number.isFinite(Number(line)) ? Number(line) : line
}
