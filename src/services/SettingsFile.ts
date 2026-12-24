import type { Plugin } from 'obsidian'
import { sleepWithStableTimer } from '@/utils/stableTimer'

/** A sync tool may still be writing the file. */
const REREAD_FOR_MS = 1_000
const REREAD_EVERY_MS = 200

/** Kept on the app: turned off and on, the plugin starts anew while its last saves are still under way. */
interface Turns { last: Promise<unknown>; fileBroken: boolean }
const TURNS = Symbol.for('taskchute-plus.settings-file')

/** Without the license code, which belongs to a device and not to the vault (LEV-389). */
const copyOf = (settings: unknown): string =>
  JSON.stringify(settings, (key, value: unknown) => (key === 'licenseCode' ? undefined : value), 2)

/**
 * The settings in data.json, and a copy of them beside it (LEV-715). Obsidian
 * empties a file before it writes it, so a save writes the copy first, and
 * data.json first while that is the one that cannot be read: killed at any
 * moment, one of the two is whole.
 */
export class SettingsFile {
  /** Where the last loadData() found the settings. A missing data.json counts as the file. */
  loadedFrom: 'file' | 'copy' | 'neither' = 'file'
  /** Whether that took more than one look, and so some time. */
  readAgain = false

  constructor(
    private readonly plugin: Plugin,
    /** Obsidian's own: null without a file, undefined for one that cannot be read. */
    private readonly readFile: () => Promise<unknown>,
    private readonly writeFile: (settings: unknown) => Promise<void>,
  ) {}

  private get turns(): Turns {
    const holder = this.plugin.app as { [TURNS]?: Turns }
    return (holder[TURNS] ??= { last: Promise.resolve(), fileBroken: false })
  }

  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const { turns } = this
    const result = turns.last.then(run)
    turns.last = result.catch(() => undefined)
    return result
  }

  private path(name: string): string {
    const { app, manifest } = this.plugin
    return `${manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`}/${name}`
  }

  /** What data.json holds once the saves under way are done. */
  read(): Promise<unknown> {
    return this.inTurn(async () => {
      const stored = await this.readFile()
      this.turns.fileBroken = stored === undefined
      return stored
    })
  }

  /** The settings to start with; loadedFrom then says whether there are any. */
  async loadData(): Promise<unknown> {
    let stored = await this.read()
    for (let waited = 0; stored === undefined && waited < REREAD_FOR_MS; waited += REREAD_EVERY_MS) {
      this.readAgain = true
      await sleepWithStableTimer(REREAD_EVERY_MS)
      stored = await this.read()
    }
    this.loadedFrom = 'file'
    if (stored !== undefined) {
      // Neither the start nor a save waits for the copy, which iCloud may have to fetch first.
      if (stored !== null) void this.readCopy().then(() => this.inTurn(() => this.renewCopy()))
      return stored
    }
    const copy = await this.inTurn(() => this.readCopy())
    this.loadedFrom = copy !== null ? 'copy' : 'neither'
    return copy === null ? undefined : (JSON.parse(copy) as unknown)
  }

  /** Writes the copy if it is not that of data.json, as after an update or a sync. */
  private async renewCopy(): Promise<void> {
    const stored = await this.readFile()
    if (stored && (await this.readCopy()) !== copyOf(stored)) await this.writeCopy(stored)
  }

  /** Writes what the settings are when its turn comes. Fails only if data.json cannot be written. */
  save(current: () => unknown): Promise<void> {
    return this.inTurn(async () => {
      const { turns } = this
      const settings: unknown = JSON.parse(JSON.stringify(current()))
      const repairs = turns.fileBroken
      if (!repairs) await this.writeCopy(settings)
      turns.fileBroken = true
      await this.writeFile(settings)
      // Obsidian keeps a failed write to itself, and then the copy is all there is.
      if ((await this.readFile()) === undefined) return
      turns.fileBroken = false
      if (repairs) await this.writeCopy(settings)
    })
  }

  /** Moves data.json out of the way, so that the next load finds none; unless a sync has brought it, or the copy, by now. */
  async setAside(): Promise<void> {
    if ((await this.read()) !== undefined || (await this.readCopy()) !== null) return
    await this.plugin.app.vault.adapter.rename(this.path('data.json'), this.path(`data-unreadable-${Date.now()}.json`))
  }

  /** The text of the copy, or null if there is none to use. */
  private async readCopy(): Promise<string | null> {
    try {
      const text = await this.plugin.app.vault.adapter.read(this.path('data-backup.json'))
      return text.startsWith('{') && JSON.parse(text) ? text : null
    } catch {
      return null
    }
  }

  private async writeCopy(settings: unknown): Promise<void> {
    try {
      await this.plugin.app.vault.adapter.write(this.path('data-backup.json'), copyOf(settings))
    } catch (error) {
      console.warn('[TaskChute] Could not keep a copy of the settings', error)
    }
  }
}
