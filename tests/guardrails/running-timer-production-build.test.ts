import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { TFile } from 'obsidian'
import type { TaskChutePluginLike, TaskData, TaskInstance } from '@/types'

const ROOT = path.resolve(__dirname, '../..')
const SCRATCH = path.join(ROOT, 'node_modules', '.cache')
const SERVICE = path.join(ROOT, 'src/features/core/services/RunningTasksService')

type Service = typeof import('@/features/core/services/RunningTasksService')

// ts-jest compiles the other suites, so they cannot see what esbuild breaks.
// Build the service with the release config itself, in a scratch project.
function buildService(dir: string): Service {
  mkdirSync(path.join(dir, 'src'))
  writeFileSync(path.join(dir, 'src/main.ts'), `export { RunningTasksService } from ${JSON.stringify(SERVICE)}`)
  writeFileSync(path.join(dir, 'build-number.json'), '{"number":1}')
  execFileSync(process.execPath, [path.join(ROOT, 'esbuild.config.mjs'), 'production'], {
    cwd: dir,
    stdio: 'pipe',
  })
  return jest.requireActual(path.join(dir, 'main.js'))
}

const day = '2026-12-16'
const note = 'Tasks/Work.md'

function createPlugin(): TaskChutePluginLike {
  const files = new Map<string, { file: TFile; text: string }>()
  const put = async (p: string, text: string) => {
    const file = files.get(p)?.file ?? Object.assign(new TFile(), { path: p, basename: 'Work', extension: 'md' })
    files.set(p, { file, text })
  }
  void put(note, '')
  const logFolder = { path: 'Logs' }
  const read = async (p: string) => files.get(p)!.text
  return {
    app: {
      vault: {
        getAbstractFileByPath: (p: string) => (p === logFolder.path ? logFolder : files.get(p)?.file ?? null),
        read: (file: TFile) => read(file.path),
        adapter: { exists: async (p: string) => files.has(p), read, write: put },
      },
      metadataCache: { getFileCache: () => ({ frontmatter: { taskId: 'tc-work' } }) },
    },
    pathManager: { getLogDataPath: () => logFolder.path, peekGroupFolderPath: () => logFolder.path },
  } as unknown as TaskChutePluginLike
}

test('the production build restores a running timer when the list opens and reloads', async () => {
  mkdirSync(SCRATCH, { recursive: true })
  const dir = mkdtempSync(path.join(SCRATCH, 'taskchute-timer-'))
  try {
    const { RunningTasksService } = buildService(dir)
    const plugin = createPlugin()
    const task: TaskData = {
      file: plugin.app.vault.getAbstractFileByPath(note) as TFile,
      frontmatter: {},
      path: note,
      name: 'Work',
      isRoutine: false,
      taskId: 'tc-work',
    }
    const row = (): TaskInstance => ({ task: { ...task }, instanceId: 'work-1', state: 'idle', slotKey: 'none', date: day })
    const startTime = new Date(2026, 11, 16, 9)
    await new RunningTasksService(plugin).save([{ ...row(), state: 'running', startTime }], day, 'start')

    const reopened = new RunningTasksService(plugin)
    for (let load = 0; load < 2; load++) {
      const instances = [row()]
      const restored = await reopened.restoreForDate({
        dateString: day,
        instances,
        deletedPaths: [],
        hiddenRoutines: [],
        deletedInstances: [],
        findTaskByPath: () => task,
        generateInstanceId: () => 'generated',
      })
      expect(restored).toEqual(instances)
      expect(instances).toEqual([expect.objectContaining({ instanceId: 'work-1', state: 'running', startTime })])
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)
