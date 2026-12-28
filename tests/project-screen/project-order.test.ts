import type { TaskChutePluginLike } from '@/types'
import { moveProject, projectComparator, syncPinnedProjectsOnDelete, syncPinnedProjectsOnRename } from '@/features/project/openProjects'

const pin = 'Projects/Pin.md'
const a = 'Projects/A.md'
const b = 'Projects/B.md'
const remote = 'Other/Offline.md'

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

test('renaming and deleting an unpinned project each persist once, unrelated events never write', () => {
  const { plugin, writes } = stored()
  syncPinnedProjectsOnRename(plugin, b, 'Projects/Z.md')
  syncPinnedProjectsOnDelete(plugin, 'Projects/Z.md')
  syncPinnedProjectsOnDelete(plugin, 'Projects/Z.md')
  syncPinnedProjectsOnRename(plugin, 'Else', 'Elsewhere')
  expect(writes.map((s) => s.projectOrder)).toEqual([[pin, 'Projects/Z.md', remote, a], [pin, remote, a]])
  expect(writes.map((s) => s.pinnedProjects)).toEqual([[pin, remote], [pin, remote]])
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
