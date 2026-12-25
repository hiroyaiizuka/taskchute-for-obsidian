import { Notice } from 'obsidian'
import { t } from '@/i18n'

/**
 * What a screen that opens a note, is typed in and then saves does when the
 * note changed meanwhile (a sync, an AI, another screen), the same everywhere:
 *
 * - what was not edited on the screen is not written, so the other change stays;
 * - when something edited there changed elsewhere too, nothing is saved, this
 *   error is thrown and the screen keeps what was typed.
 */
export class ChangedElsewhereError extends Error {
  readonly name = 'ChangedElsewhereError'

  constructor(message = 'Changed elsewhere since it was shown') {
    super(message)
  }
}

export function noticeChangedElsewhere(): void {
  new Notice(changedElsewhereText())
}

export function changedElsewhereText(): string {
  return t(
    'common.changedElsewhere',
    'This was changed elsewhere, so nothing was saved. What you wrote is still here. Copy it, then open this again to see the latest.',
  )
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

export interface EditedValue<T> {
  /** As it was when the screen opened. */
  shown: T
  /** As it is on the screen now. */
  entered: T
  /** As the note has it now. */
  now: T
  /** When the screen may word `shown` in another way than the note does. */
  edited?: boolean
}

/** The value to write. Throws {@link ChangedElsewhereError} when it was edited both here and elsewhere. */
export function settleEdit<T>({ shown, entered, now, edited = !same(entered, shown) }: EditedValue<T>): T {
  if (same(now, shown)) return entered
  if (!edited) return now
  if (same(now, entered)) return entered
  throw new ChangedElsewhereError()
}

/** {@link settleEdit} for each field of `entered`. */
export function mergeEdit<T extends object>(shown: T, entered: T, now: T): T {
  const merged = { ...entered }
  for (const key of Object.keys(entered) as Array<keyof T>) {
    merged[key] = settleEdit({ shown: shown[key], entered: entered[key], now: now[key] })
  }
  return merged
}

/** Frontmatter keys that a dialog shows as one setting. */
export interface FrontmatterSetting {
  edited: boolean
  keys: readonly string[]
  /** Keys that saving the setting also writes. */
  alongside?: readonly string[]
}

/**
 * For a dialog that rewrites many keys of `now` at once: call it before they
 * are written, and the function it returns after. That one puts back the
 * settings that changed elsewhere and were not edited in the dialog. Throws
 * {@link ChangedElsewhereError}, with `now` as it was, when one was edited in both.
 */
export function guardFrontmatter(
  shown: Record<string, unknown>,
  now: Record<string, unknown>,
  settings: readonly FrontmatterSetting[],
): () => void {
  const changed = settings.filter(({ keys }) => keys.some((key) => !same(shown[key], now[key])))
  if (changed.some(({ edited }) => edited)) throw new ChangedElsewhereError()
  const kept = changed.flatMap(({ keys, alongside = [] }) => [...keys, ...alongside].map((key) => [key, now[key]] as const))
  return () => {
    for (const [key, value] of kept) {
      if (value === undefined) delete now[key]
      else now[key] = value
    }
  }
}
