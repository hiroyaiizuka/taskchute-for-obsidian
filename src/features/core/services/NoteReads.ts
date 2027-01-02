import type { TFile } from 'obsidian'

/**
 * Node reads files on four threads, shared by the whole app, and a file still on
 * its way from a cloud drive holds its thread until it is there. Three leaves
 * one free, so that saving a timer or a comment does not wait for the list.
 */
export const NOTES_AT_ONCE = 3

interface Reading {
  text: Promise<string>
  mtime: number | undefined
  underWay: boolean
}

/**
 * The texts of the notes of a list: each is read once per load, a few at a time.
 * It outlives a load that was given up, whose reads may still hold their threads.
 */
export class NoteReads {
  private readonly readings = new Map<TFile, Reading>()
  private readonly waiting: Array<() => void> = []
  private readonly failed = new Set<TFile>()
  private running = 0

  constructor(private readonly read: (file: TFile) => Promise<string>) {}

  /** A new load: reads everything anew, but joins what is still on its way. */
  begin(): void {
    this.stop()
    this.failed.clear()
    for (const [file, { underWay, mtime }] of this.readings) {
      if (!underWay || mtime !== file.stat?.mtime) this.readings.delete(file)
    }
  }

  /** What has not started yet never will. */
  stop(): void {
    this.waiting.length = 0
  }

  text(file: TFile): Promise<string> {
    let reading = this.readings.get(file)
    if (!reading) {
      reading = { text: Promise.resolve(''), mtime: file.stat?.mtime, underWay: false }
      this.readings.set(file, reading)
      reading.text = this.readInTurn(file, reading)
    }
    return reading.text
  }

  /** Whether a read of this note ended in an error. */
  hasFailed(file: TFile): boolean {
    return this.failed.has(file)
  }

  /** Reads these notes, asked for in this order; each call gives the next one that is there, or failed. */
  arrivals(files: Iterable<TFile>): () => Promise<TFile> {
    const there: TFile[] = []
    let wake: () => void = () => undefined
    const arrive = (file: TFile) => {
      there.push(file)
      wake()
    }
    for (const file of files) void this.text(file).then(() => arrive(file), () => arrive(file))
    return async () => {
      while (there.length === 0) await new Promise<void>((resolve) => { wake = resolve })
      return there.shift() as TFile
    }
  }

  private async readInTurn(file: TFile, reading: Reading): Promise<string> {
    if (this.running >= NOTES_AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve))
    else this.running += 1
    reading.underWay = true
    try {
      return await this.read(file)
    } catch (error) {
      this.failed.add(file)
      throw error
    } finally {
      reading.underWay = false
      const next = this.waiting.shift()
      if (next) next()
      else this.running -= 1
    }
  }
}
