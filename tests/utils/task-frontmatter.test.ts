import { TFile } from 'obsidian'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'

function appReading(content: string | Error) {
  return {
    vault: {
      read: jest.fn(async () => {
        if (content instanceof Error) throw content
        return content
      }),
    },
    metadataCache: { getFileCache: jest.fn(() => null) },
  } as unknown as Parameters<typeof readTaskFrontmatter>[0]
}

describe('readTaskFrontmatter', () => {
  const file = new TFile()

  it('reads the YAML of a task note', async () => {
    await expect(readTaskFrontmatter(appReading('---\nproject: "[[Atlas]]"\n---\n#task\n'), file)).resolves.toEqual({
      project: '[[Atlas]]',
    })
  })

  it('gives empty metadata for a legacy #task note with no YAML left', async () => {
    await expect(readTaskFrontmatter(appReading('#task\nDraft the plan\n'), file)).resolves.toEqual({})
  })

  it('gives empty metadata for an empty YAML block', async () => {
    await expect(readTaskFrontmatter(appReading('---\n---\n#task\n'), file)).resolves.toEqual({})
  })

  it('keeps undefined for a block it cannot parse, so a broken note is not read as unlinked', async () => {
    await expect(readTaskFrontmatter(appReading('---\nproject: [unclosed\n---\n#task\n'), file)).resolves.toBeUndefined()
  })

  it('keeps undefined when the note cannot be read', async () => {
    await expect(readTaskFrontmatter(appReading(new Error('gone')), file)).resolves.toBeUndefined()
  })
})
