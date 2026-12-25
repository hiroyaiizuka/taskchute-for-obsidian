import { Notice, TFile } from 'obsidian'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { watchSessionProposals } from '@/features/goal/goalSession'
import { watchUnappliedProposals } from '@/features/goal/proposal/UnappliedProposalWatcher'

export const path = '.taskchute/inbox/proposal-tc-task-1-123-abcde.json'
export const record = path.replace('.json', '.written.json')
export const rules = 'AI/Site/AGENTS.md'
export const header = '---\nai_instructions: "[[AI/Site/AGENTS]]"\n---\n\n'
export const advance = (ms = 0) => jest.advanceTimersByTimeAsync(ms)
export const poll = () => advance(1600)
export const scan = () => advance(30_000)

export type DiskStep = { op: 'read' | 'write' | 'create' | 'process'; path: string; text?: string }

/**
 * A vault where only `files` survives a restart. Each open() is a session and each watch() a plugin
 * that offers what is left, over the same disk. `hook.on` runs before every step and may throw or wait.
 */
export function proposalDisk(kind: 'project' | 'goal') {
  const note = (kind === 'project' ? 'Projects' : 'Goals') + '/Site.md'
  const files = new Map([
    [note, header + (kind === 'project' ? 'Body\n' : '## Purpose\n\nOld purpose\n\n## Success line\n\nOld result\n')],
    [rules, 'Rules\n'],
  ])
  const notes = new Map<string, TFile>()
  const fileAt = (p: string) => {
    if (!files.has(p)) return null
    if (!notes.has(p)) {
      notes.set(p, Object.assign(new TFile(), {
        path: p, basename: p.replace(/^.*\/|\.md$/g, ''), extension: 'md', stat: { mtime: Date.now() - 1000 },
      }))
    }
    return notes.get(p)!
  }
  let mtime = Date.now()
  let buttons: HTMLButtonElement[] = []
  const hook: { on?: (step: DiskStep) => void | Promise<void> } = {}
  const told: string[] = []
  ;(Notice as unknown as jest.Mock).mockImplementation((message: string) => { told.push(message) })
  jest.spyOn(TaskCreationService.prototype, 'createTaskFile').mockImplementation(async name => {
    let p = 'Tasks/' + name + '.md'
    await hook.on?.({ op: 'create', path: p })
    for (let n = 2; files.has(p); n++) p = 'Tasks/' + name + ' ' + n + '.md'
    files.set(p, name)
    return fileAt(p)!
  })

  const newApp = () => ({
    vault: {
      adapter: {
        exists: async (p: string) => files.has(p) || p === '.taskchute/inbox',
        stat: async () => ({ type: 'file' as const, mtime, ctime: mtime, size: 1 }),
        list: async () => ({ files: [...files.keys()], folders: [] }),
        read: async (p: string) => {
          await hook.on?.({ op: 'read', path: p })
          if (!files.has(p)) throw new Error('missing ' + p)
          return files.get(p)!
        },
        write: async (p: string, text: string) => {
          await hook.on?.({ op: 'write', path: p, text })
          files.set(p, text)
        },
        remove: async (p: string) => void files.delete(p),
      },
      getAbstractFileByPath: (p: string) =>
        p === 'Goals' || p === 'Projects' ? { children: [fileAt(note)] } : fileAt(p),
      create: async (p: string, text: string) => {
        await hook.on?.({ op: 'create', path: p, text })
        files.set(p, text)
        return fileAt(p)!
      },
      read: async (f: TFile) => files.get(f.path)!,
      process: async (f: TFile, change: (raw: string) => string) => {
        const next = change(files.get(f.path)!)
        if (hook.on) await hook.on({ op: 'process', path: f.path, text: next }) // Otherwise in one go, as in Obsidian.
        files.set(f.path, next)
      },
    },
    metadataCache: {
      getFileCache: () => null, fileToLinktext: () => 'Site',
      getFirstLinkpathDest: (link: string) => fileAt(link + '.md'),
    },
    fileManager: { processFrontMatter: async () => undefined },
    workspace: { getLeavesOfType: () => [], getLeaf: () => ({ openFile: async () => undefined }) },
  })
  let app = newApp()
  let unload: (() => void)[] = []
  const plugin = () => ({
    app, settings: { goalsFolder: 'Goals' },
    pathManager: { getProjectFolderPath: () => 'Projects', getTaskFolderPath: () => 'Tasks' },
    register: (fn: () => void) => unload.push(fn),
    _notify: (message: string | DocumentFragment) => {
      if (typeof message === 'string') return void told.push(message)
      buttons.push(message.querySelector('button')!)
      told.push('[Review] ' + message.querySelector('.taskchute-proposal-notice')!.textContent)
    },
  })
  const close = async () => {
    unload.forEach(fn => fn())
    unload = []
    buttons = []
    await advance()
  }

  return {
    files, told, hook,
    note: () => files.get(note)!,
    rules: () => files.get(rules)!,
    edit: (text: string) => files.set(note, text),
    made: (folder: string) => [...files.keys()].filter(p => p.startsWith(folder + '/') && p !== note),
    recorded: () => JSON.parse(files.get(record) ?? '[]') as string[],
    /** The CLI writes its proposal file. `space` changes only the JSON formatting. */
    send: (parts: object, space?: number) => {
      files.set(path, JSON.stringify({ version: 1, target: { kind, name: 'Site' }, tasks: [], ...parts }, null, space))
      mtime++
    },
    open: (resumed = false) => {
      const run: { status: string; cliEndedAt?: number } = { status: 'running' }
      const manager = { getRun: () => run }
      watchSessionProposals({ ...plugin(), aiTaskManager: manager } as never, manager, 'run', path, fileAt(note)!, kind, 'tree',
        resumed ? files.get(path) : undefined, resumed ? mtime : undefined)
      return { end: async () => { run.cliEndedAt = 1; await poll() } }
    },
    /** Starts the plugin's look at what is left in the inbox. */
    watch: async () => {
      unload.push(watchUnappliedProposals(plugin() as never))
      await advance()
    },
    /** Presses the button of the latest offer. False when there is none left to press. */
    review: async () => {
      const button = buttons.at(-1)
      buttons = []
      button?.click()
      await advance()
      return !!button
    },
    /** The screen reloads: the plugin stops while its pending work still finishes. */
    reload: close,
    /** Obsidian quits: nothing but the files is left, as they were at that moment. */
    restart: async () => {
      const disk = [...files]
      await close()
      files.clear()
      for (const [key, value] of disk) files.set(key, value)
      app = newApp()
    },
  }
}

const modal = (kind: 'live' | 'import') => document.querySelector<HTMLElement>(
  kind === 'live' ? '.taskchute-proposal-confirm:not(.taskchute-proposal-import)' : '.taskchute-proposal-import')
const inputs = (kind: 'live' | 'import') => Array.from(modal(kind)?.querySelectorAll<HTMLInputElement>('input') ?? [])

/** The fields a screen still lets the person choose, or null when it is not open. */
export const choices = (kind: 'live' | 'import') =>
  modal(kind) && inputs(kind).filter(input => !input.disabled).map(input => input.dataset.field)

export const save = async (kind: 'live' | 'import', ...fields: string[]) => {
  for (const input of inputs(kind)) if (fields.includes(input.dataset.field!)) input.click()
  modal(kind)!.querySelector<HTMLButtonElement>('button.mod-cta')!.click()
  await advance()
}

export const press = async (selector: string) => {
  document.querySelector<HTMLElement>(selector)!.click()
  await advance()
}
