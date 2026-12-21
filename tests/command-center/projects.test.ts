import { TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import type { AiRunRecord } from '@/features/ai-task/types'
import { projectGroups } from '@/features/command-center/projects'

function run(id: string, changes: Partial<AiRunRecord> = {}): AiRunRecord {
  return { id, taskPath: id + '.md', status: 'running', host: 'claude', ...changes } as AiRunRecord
}

test('groups by resolved path, keeps ambiguous or broken links out and skips finished sessions', () => {
  const file = (path: string) => Object.assign(new TFile(), { path, basename: 'Atlas', extension: 'md' })
  const a = file('Projects/A/Atlas.md')
  const b = file('Projects/B/Atlas.md')
  const tasks = [
    run('one'), run('two'), run('three'), run('four'), run('five'),
    run('ended', { cliEndedAt: 0 }), run('closed', { viewClosed: true }),
    run('done', { status: 'succeeded' }), run('terminal', { host: 'shell' }),
  ]
  const fields: Record<string, unknown> = {
    'one.md': { project_path: a.path },
    'two.md': { project_path: b.path },
    'three.md': { project: '[[Atlas]]' },
    'four.md': { project_path: 'gone.md', project: '[[Atlas]]' },
  }
  const files = [a, b, ...tasks.map(task => file(task.taskPath))]
  let folder = 'Projects'
  const plugin = {
    app: {
      vault: { getAbstractFileByPath: (path: string) => path === folder
        ? { path, children: folder === 'Projects' ? [a, b] : [b] } : files.find(f => f.path === path) },
      metadataCache: { getFileCache: (f: TFile) => ({ frontmatter: fields[f.path] }) },
    },
    settings: {}, pathManager: { getProjectFolderPath: () => folder },
  } as unknown as TaskChutePluginLike
  const { groups, unlinked } = projectGroups(plugin, tasks)
  expect(groups.map(group => [group.path, group.runs.map(r => r.id)])).toEqual([
    [a.path, ['one']], [b.path, ['two']],
  ])
  expect(unlinked.map(r => r.id)).toEqual(['three', 'four', 'five'])

  folder = 'Projects/B'
  const moved = projectGroups(plugin, [tasks[0]])
  expect(moved.groups.map(group => [group.path, group.runs.map(r => r.id)])).toEqual([
    [a.path, ['one']], [b.path, []],
  ])
  expect(moved.unlinked).toEqual([])
})
