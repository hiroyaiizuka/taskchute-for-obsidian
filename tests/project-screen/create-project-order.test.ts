import { Notice, TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { openCreateProject } from '@/features/project/createProjectFromDialog'
import { ProjectEditModal } from '@/features/project/instructions/ui/ProjectEditModal'
import { projectComparator } from '@/features/project/openProjects'
import { setObsidianLanguage } from '@tests/utils/locale'

jest.mock('@/features/project/instructions/ui/ProjectEditModal', () => ({
  ProjectEditModal: jest.fn(() => ({ openWithFocus: jest.fn() })),
}))
jest.mock('@/services/projects', () => ({
  ProjectBoardService: class {
    createProject() { return Promise.resolve({ file: { path: 'Projects/Zoo.md' } }) }
  },
}))

test.each([false, true])('create from the shared dialog before any reorder (save fails: %s)', async (fails) => {
  setObsidianLanguage('ja')
  const pin = 'Projects/Pin.md'
  const created = 'Projects/Zoo.md'
  const paths = ['Projects/A.md', pin, created]
  const files = paths.map((path) => Object.assign(new TFile(), { path, extension: 'md' }))
  const saveSettings = jest.fn(async () => {
    if (fails) throw new Error('write failed')
  })
  const plugin = {
    app: { vault: { getAbstractFileByPath: () => ({ children: files }) }, metadataCache: { getFileCache: () => ({}) } },
    settings: { goalFeatureEnabled: false, pinnedProjects: [pin] },
    pathManager: { getProjectFolderPath: () => 'Projects' },
    saveSettings,
  } as unknown as TaskChutePluginLike
  const done = jest.fn()
  jest.mocked(Notice).mockClear()
  openCreateProject(plugin, done)
  const [dialog] = jest.mocked(ProjectEditModal).mock.calls.at(-1)!
  await dialog.onSubmit({
    title: 'Zoo', instructions: null, goalPath: undefined, renamedTasks: [], removedTaskPaths: [], addedTaskPaths: [], newTaskNames: [],
  })
  expect(done).toHaveBeenCalledTimes(1)
  expect(done).toHaveBeenCalledWith({ path: created })
  if (fails) expect(Notice).toHaveBeenCalledWith('プロジェクトは作成しましたが、並び順を保存できませんでした')
  else expect(Notice).not.toHaveBeenCalled()
  expect(saveSettings).toHaveBeenCalledTimes(1)
  expect(paths.sort(projectComparator(plugin.settings))).toEqual([pin, created, 'Projects/A.md'])
})
