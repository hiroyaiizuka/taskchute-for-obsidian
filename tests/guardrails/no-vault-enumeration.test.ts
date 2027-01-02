import fs from 'fs'
import path from 'path'
import { PathService } from '@/services/PathService'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { TFile, TFolder } from 'obsidian'

const SRC_ROOT = path.resolve(__dirname, '../../src')

function collectTsFiles(root: string): string[] {
  const entries = fs.readdirSync(root, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(fullPath))
      continue
    }
    if (entry.isFile() && fullPath.endsWith('.ts')) {
      files.push(fullPath)
    }
  }
  return files
}

describe('vault enumeration guardrail', () => {
  test('source code does not enumerate the entire vault', () => {
    const offenders: Array<{ file: string; line: number; text: string }> = []

    collectTsFiles(SRC_ROOT).forEach((filePath) => {
      const relative = path.relative(SRC_ROOT, filePath)
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/u)

      lines.forEach((line, index) => {
        if (/\.(getMarkdownFiles|getFiles|getAllLoadedFiles)(?:\?\.)?\s*\(/u.test(line)) {
          offenders.push({
            file: relative,
            line: index + 1,
            text: line.trim(),
          })
        }
      })
    })

    expect(offenders).toEqual([])
  })

  test('the task folder is a folder of its own, also when the settings put it at the top of the vault', () => {
    const at = <T extends TFile | TFolder>(made: T, path: string): T => Object.assign(made, { path })
    const task = Object.assign(at(new TFile(), 'TaskChute/Tasks/T.md'), { extension: 'md' })
    const tasks = Object.assign(at(new TFolder(), 'TaskChute/Tasks'), { children: [task] })
    const group = Object.assign(at(new TFolder(), 'TaskChute'), { children: [tasks] })
    const unread = jest.fn(() => [])
    const other = Object.defineProperty(at(new TFolder(), 'Notes'), 'children', { get: unread })
    const root = Object.assign(at(new TFolder(), '/'), { children: [group, other] })
    const all = new Map<string, unknown>([root, group, tasks, task, other].map((each) => [each.path, each]))
    const app = { vault: { getAbstractFileByPath: (from: string) => all.get(from) ?? null, getRoot: () => root } }
    const paths = new PathService({ app, settings: { locationMode: 'vaultRoot' } } as never)
    expect(paths.getTaskFolderPath()).toBe('TaskChute/Tasks')
    expect(listFilesInFolder(app, paths.getTaskFolderPath(), { markdownOnly: true })).toEqual([task])
    expect(unread).not.toHaveBeenCalled()
  })
})
