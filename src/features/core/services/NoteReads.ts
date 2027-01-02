import type { TFile } from 'obsidian'

/**
 * Node reads files on four threads, shared by the whole app, and a file still on
 * its way from a cloud drive holds its thread until it is there. Three leaves
 * one free, so that saving a timer or a comment does not wait for the list.
 */
export const NOTES_AT_ONCE = 3

/** The texts of the notes for one load of the list: each is read once, a few at a time. */
export class NoteReads {
  private readonly texts = new Map<TFile, Promise<string>>()
  private readonly waiting: Array<() => void> = []
  private readonly failed = new Set<TFile>()
  private running = 0

  constructor(private readonly read: (file: TFile) => Promise<string>) {}

  /** Starts to read these notes, in this order, without waiting for them. */
  ahead(files: Iterable<TFile>): void {
    for (const file of files) void this.text(file).catch(() => undefined)
  }

  text(file: TFile): Promise<string> {
    let text = this.texts.get(file)
    if (!text) this.texts.set(file, text = this.readInTurn(file))
    return text
  }

  /** Whether a read of this note ended in an error. */
  hasFailed(file: TFile): boolean {
    return this.failed.has(file)
  }

  /** What has not started yet never will. */
  stop(): void {
    this.waiting.length = 0
  }

  private async readInTurn(file: TFile): Promise<string> {
    if (this.running >= NOTES_AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve))
    else this.running += 1
    try {
      return await this.read(file)
    } catch (error) {
      this.failed.add(file)
      throw error
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.running -= 1
    }
  }
}
