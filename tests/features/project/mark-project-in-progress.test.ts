import { TFile } from 'obsidian'
import { markProjectInProgress } from '@/features/project/markProjectInProgress'

describe('markProjectInProgress', () => {
  function setup(status: unknown) {
    const file = Object.assign(new TFile(), { path: 'Projects/講座.md' })
    const frontmatter: Record<string, unknown> = status === undefined ? {} : { status }
    const app = {
      vault: { getAbstractFileByPath: jest.fn(() => file) },
      metadataCache: { getFileCache: jest.fn(() => ({ frontmatter })) },
      fileManager: {
        processFrontMatter: jest.fn(async (_file: TFile, fn: (fm: Record<string, unknown>) => void) => fn(frontmatter)),
      },
    }
    return { app, file, frontmatter }
  }

  test('a project not started yet becomes in progress', async () => {
    const { app, file, frontmatter } = setup('todo')
    await markProjectInProgress(app as never, file)
    expect(frontmatter.status).toBe('in-progress')
  })

  test('a project with another status keeps it', async () => {
    const { app, file, frontmatter } = setup('done')
    await markProjectInProgress(app as never, file)
    expect(frontmatter.status).toBe('done')
    expect(app.fileManager.processFrontMatter).not.toHaveBeenCalled()
  })

  test('a status written to the note but not yet in the cache is kept', async () => {
    const { app, file, frontmatter } = setup('todo')
    app.fileManager.processFrontMatter = jest.fn(async (_file: TFile, fn: (fm: Record<string, unknown>) => void) => {
      frontmatter.status = 'done'
      fn(frontmatter)
    })
    await markProjectInProgress(app as never, file)
    expect(frontmatter.status).toBe('done')
  })
})
