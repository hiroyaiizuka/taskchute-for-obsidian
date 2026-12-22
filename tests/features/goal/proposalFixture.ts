import { TFile } from 'obsidian'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { watchProposal } from '@/features/goal/proposal/ProposalInbox'
import { watchUnappliedProposals } from '@/features/goal/proposal/UnappliedProposalWatcher'

const path = '.taskchute/inbox/proposal-tc-task-1-123-abcde.json'
const record = path.replace('.json', '.written.json')
const rules = 'AI/Site/AGENTS.md'
const header = '---\nstatus: todo\nai_instructions: "[[AI/Site/AGENTS]]"\n---\n\n'
const tick = () => jest.advanceTimersByTimeAsync(0)
const modal = () => document.querySelector<HTMLElement>('.taskchute-proposal-import')!
const save = () => modal().querySelector<HTMLButtonElement>('button.mod-cta')!
const check = (field: string) => modal().querySelector<HTMLInputElement>(`input[data-field="${field}"]`)!
const submit = async () => { save().click(); await tick() }

function fixture(project = false, watch = true) {
  const kind = project ? 'project' : 'goal'
  const folder = project ? 'Projects' : 'Goals'
  const note = folder + '/Site.md'
  const file = (p: string, basename = 'Site') => Object.assign(new TFile(), {
    path: p, basename, extension: 'md', stat: { mtime: Date.now() - 1000 },
  })
  const target = file(note)
  const agents = file(rules, 'AGENTS')
  const children = [target]
  const text = JSON.stringify({
    version: 1, target: { kind, name: 'Site' }, tasks: [{ name: 'First' }, { name: 'Next' }],
    update: project ? { content: 'New body', instructions: 'New rules' } : { purpose: 'New purpose', successLine: 'New result' },
    ...(!project && { log: [{ date: '2026-12-19', text: 'Started' }], goals: [{ name: 'Child', successLine: 'Done' }] }),
  })
  const files = new Map([[path, text], [note, header + (project ? 'Body\n' : '## Purpose\n\nOld purpose\n\n## Success line\n\nOld result\n')], [rules, '---\ntype: guide\n---\n\nRules\n']])
  const adapter = {
    exists: jest.fn(async (p: string) => files.has(p) || p === '.taskchute/inbox'),
    read: jest.fn(async (p: string) => files.get(p)!),
    stat: jest.fn(async () => ({ type: 'file' as const, ctime: Date.now(), mtime: Date.now(), size: text.length })),
    list: jest.fn(async () => ({ files: [...files.keys()] })),
    write: jest.fn(async (p: string, data: string) => void files.set(p, data)),
    remove: jest.fn(async (p: string) => void files.delete(p)),
    mkdir: jest.fn(),
  }
  /** Replaces only the next write of the application record. */
  const nextRecordWrite = (replace: (file: string, data: string) => Promise<void>) => {
    const write = adapter.write.getMockImplementation()!
    adapter.write.mockImplementation(async (file, data) => {
      if (file !== record) return write(file, data)
      adapter.write.mockImplementation(write)
      await replace(file, data)
    })
  }
  const vault = {
    adapter, getAbstractFileByPath: (p: string) => p === folder ? { children } : p === note ? target : p === rules ? agents : null,
    read: jest.fn(async (f: TFile) => files.get(f.path)!),
    process: jest.fn(async (f: TFile, change: (raw: string) => string) => {
      files.set(f.path, change(files.get(f.path)!))
    }),
  }
  const create = jest.spyOn(TaskCreationService.prototype, 'createTaskFile').mockImplementation(async name => file(name + '.md', name))
  const notify = jest.fn()
  const host = {
    app: {
      vault, metadataCache: { getFirstLinkpathDest: () => agents, fileToLinktext: () => 'Site' },
      fileManager: { processFrontMatter: jest.fn() },
      workspace: { getLeavesOfType: () => [], getLeaf: () => ({ openFile: jest.fn() }) },
    },
    pathManager: { getProjectFolderPath: () => 'Projects', getTaskFolderPath: () => 'Tasks' },
    settings: { goalsFolder: 'Goals' }, _notify: notify,
  }
  const start = () => watchUnappliedProposals(host as unknown as Parameters<typeof watchUnappliedProposals>[0])
  const stop = watch ? start() : () => undefined
  const review = async () => {
    await tick()
    const fragment = notify.mock.calls.filter(([value]) => value instanceof DocumentFragment).at(-1)?.[0] as DocumentFragment
    const button = fragment.querySelector('button')!
    button.click()
    button.click()
    await tick()
    expect(document.querySelectorAll('.taskchute-proposal-import')).toHaveLength(1)
  }
  const live = () => watchProposal({ adapter, path, isAlive: () => true, onProposal: jest.fn() })
  return { host, start, stop, review, files, create, text, note, children, target, vault, adapter, nextRecordWrite, live, notify }
}

export { path, record, rules, header, tick, modal, save, check, submit, fixture }
