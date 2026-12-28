import type { TaskChutePluginLike } from '@/types'
import { moveProject, projectComparator, syncPinnedProjectsOnDelete, syncPinnedProjectsOnRename, watchPinnedProjects } from '@/features/project/openProjects'

const pin = 'Projects/Pin.md'
const a = 'Projects/A.md'
const b = 'Projects/B.md'
const remote = 'Other/Offline.md'
const x = 'Projects/X.md'
const y = 'Projects/Y.md'

function stored() {
  const settings = { pinnedProjects: [pin, remote], projectOrder: [pin, b, remote, a], projectsFolder: 'Projects' }
  const writes: typeof settings[] = []
  const plugin = {
    settings,
    saveSettings: async () => { writes.push(JSON.parse(JSON.stringify(settings)) as typeof settings) },
  } as unknown as TaskChutePluginLike
  return { plugin, writes }
}

test('a folder rename saves the moved paths and pins together just once', () => {
  const { plugin, writes } = stored()
  syncPinnedProjectsOnRename(plugin, 'Projects', 'New')
  syncPinnedProjectsOnRename(plugin, 'Projects', 'New')
  expect(writes).toEqual([{
    pinnedProjects: ['New/Pin.md', remote],
    projectOrder: ['New/Pin.md', 'New/B.md', remote, 'New/A.md'],
    projectsFolder: 'Projects',
  }])
})

test.each([
  { before: [b, x, y, a], after: [x, y, b] },
  { before: [a, x, y, b], after: [b, x, y] },
])('renaming A to deleted B keeps the slot of A in $before', ({ before, after }) => {
  const { plugin, writes } = stored()
  plugin.settings.pinnedProjects = []
  plugin.settings.projectOrder = before
  expect(syncPinnedProjectsOnDelete(plugin, b)).toBe(false)
  expect(syncPinnedProjectsOnRename(plugin, 'Projects/Missing.md', b)).toBe(false)
  expect(writes).toHaveLength(0)
  expect(syncPinnedProjectsOnRename(plugin, a, b)).toBe(true)
  expect(writes).toEqual([{ pinnedProjects: [], projectOrder: after, projectsFolder: 'Projects' }])
})

test('a folder rename replaces only matching stale destinations and keeps hidden paths and pins', () => {
  const { plugin, writes } = stored()
  const hidden = 'New/Hidden.md'
  plugin.settings.projectOrder = ['New/A.md', remote, b, hidden, a, pin, 'New/B.md']
  expect(syncPinnedProjectsOnRename(plugin, 'Projects', 'New')).toBe(true)
  expect(syncPinnedProjectsOnRename(plugin, 'Projects', 'New')).toBe(false)
  expect(writes).toEqual([{
    pinnedProjects: ['New/Pin.md', remote],
    projectOrder: [remote, 'New/B.md', hidden, 'New/A.md', 'New/Pin.md'],
    projectsFolder: 'Projects',
  }])
})

test('only the rename persists for an unpinned project, unrelated events never write', () => {
  const { plugin, writes } = stored()
  syncPinnedProjectsOnRename(plugin, b, 'Projects/Z.md')
  syncPinnedProjectsOnDelete(plugin, 'Projects/Z.md')
  syncPinnedProjectsOnDelete(plugin, 'Projects/Z.md')
  syncPinnedProjectsOnRename(plugin, 'Else', 'Elsewhere')
  expect(writes.map((s) => s.projectOrder)).toEqual([[pin, 'Projects/Z.md', remote, a]])
  expect(writes.map((s) => s.pinnedProjects)).toEqual([[pin, remote]])
})

test('a second device keeps hidden slots, puts unknown projects below pins, and never crosses the boundary', () => {
  const { plugin } = stored()
  const settings = { ...plugin.settings, pinnedProjects: [pin], projectOrder: [pin, b, remote, a] }
  const added = 'Projects/Z.md'
  const paths = [pin, a, b, added]
  expect([...paths].sort(projectComparator(settings))).toEqual([pin, added, b, a])
  expect(moveProject(settings, paths, added, pin)).toBeNull()
  expect(moveProject(settings, paths, remote, a)).toBeNull()
  expect(moveProject(settings, paths, a, a)).toBeNull()
  const projectOrder = moveProject(settings, paths, a, added)
  expect(projectOrder).toEqual([pin, a, added, remote, b])
  expect(settings.projectOrder).toEqual([pin, b, remote, a])
  const reopened = JSON.parse(JSON.stringify({ ...settings, projectOrder })) as typeof settings
  expect([...paths, remote].sort(projectComparator(reopened))).toEqual([pin, a, added, remote, b])
  expect([added, pin, a].sort(projectComparator(reopened))).toEqual([pin, a, added])
})

test('moving a pin keeps both pins ahead of the remaining projects', () => {
  const { plugin } = stored()
  expect(moveProject(plugin.settings, [pin, a, b, remote], remote, pin)).toEqual([remote, pin, b, a])
})

test.each(['Projects/Folder/B.md', 'Projects/Folder'])('receiving an unpinned deletion of %s never overwrites newer synced settings', (path) => {
  const old = { pinnedProjects: [pin], projectOrder: [pin, 'Projects/Folder/B.md', a], projectsFolder: 'Projects' }
  const newer = { pinnedProjects: [pin, remote], projectOrder: [pin, remote, a], projectsFolder: 'Other' }
  let disk = JSON.stringify(newer)
  const saveSettings = jest.fn(async () => { disk = JSON.stringify(old) })
  const handlers = new Map<string, (file: { path: string }) => void>()
  watchPinnedProjects({
    app: { vault: { on: (event: string, handler: (file: { path: string }) => void) => handlers.set(event, handler) } },
    register: jest.fn(), registerEvent: jest.fn(), settings: old, saveSettings,
  } as unknown as Parameters<typeof watchPinnedProjects>[0])
  handlers.get('delete')!({ path })
  expect(JSON.parse(disk)).toEqual(newer)
  expect(saveSettings).not.toHaveBeenCalled()
  expect(old.projectOrder).toEqual([pin, 'Projects/Folder/B.md', a])
  expect(['Projects/Folder/B.md', a, pin].sort(projectComparator(old))).toEqual([pin, 'Projects/Folder/B.md', a])
})

test.each([pin, 'Projects'])('removing pins by deleting %s persists only once and leaves remote paths alone', (path) => {
  const { plugin, writes } = stored()
  syncPinnedProjectsOnDelete(plugin, path)
  syncPinnedProjectsOnDelete(plugin, path)
  expect(writes).toEqual([{
    pinnedProjects: [remote], projectOrder: path === pin ? [b, remote, a] : [remote], projectsFolder: 'Projects',
  }])
})
