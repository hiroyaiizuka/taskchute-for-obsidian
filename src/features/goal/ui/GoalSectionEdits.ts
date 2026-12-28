import type { TFile } from 'obsidian'
import type { GoalSectionKey } from '../GoalNoteSections'

const pending = new WeakMap<TFile, Map<GoalSectionKey, GoalSectionEdits>>()

/** Panels opened during a save share its queue and the revision it commits. */
export class GoalSectionEdits {
  private tail = Promise.resolve()
  private written?: { value: string }

  constructor(private readonly file: TFile, private readonly key: GoalSectionKey, public shown: string) {}

  static open(file: TFile, key: GoalSectionKey, shown: string, saves: Set<Promise<void>>): GoalSectionEdits {
    const panel = new GoalSectionEdits(file, key, shown)
    const field = pending.get(file)?.get(key)
    if (!field) return panel
    const writtenAtOpen = field.written
    saves.add(field.tail)
    const done = () => {
      saves.delete(field.tail)
      // Follow only writes since opening. A new write can repeat an earlier value.
      if (field.written && field.written !== writtenAtOpen) panel.recordWrite(field.written.value)
    }
    void field.tail.then(done, done)
    return panel
  }

  recordWrite(value: string): void {
    this.written = { value }
    this.shown = value
  }

  async run(save: () => Promise<void>): Promise<void> {
    const fields = pending.get(this.file) ?? new Map<GoalSectionKey, GoalSectionEdits>()
    pending.set(this.file, fields)
    const previous = fields.get(this.key)?.tail
    fields.set(this.key, this)
    const next = (previous ?? Promise.resolve()).then(save, save)
    this.tail = next
    try {
      await next
    } finally {
      if (fields.get(this.key)?.tail === next) fields.delete(this.key)
    }
  }
}
