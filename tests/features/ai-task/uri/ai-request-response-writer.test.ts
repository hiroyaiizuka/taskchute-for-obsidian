import {
  AI_REQUEST_RESPONSE_MAX_AGE_MS,
  AiRequestResponseWriter,
} from '@/features/ai-task/uri/AiRequestResponseWriter'
import type { AiRequestResponse } from '@/features/ai-task/uri/aiRequestProtocol'

const NOW = Date.parse('2026-12-09T10:00:00.000Z')

/** An in-memory vault adapter that records the order of its writes. */
class MemoryAdapter {
  files = new Map<string, { data: string; mtime: number }>()
  log: string[] = []
  clock = NOW

  async write(path: string, data: string): Promise<void> {
    this.log.push(`write ${path}`)
    this.files.set(path, { data, mtime: this.clock })
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path)
  }

  async remove(path: string): Promise<void> {
    this.log.push(`remove ${path}`)
    this.files.delete(path)
  }

  async rename(from: string, to: string): Promise<void> {
    const file = this.files.get(from)
    if (!file) throw new Error(`missing ${from}`)
    if (this.files.has(to)) throw new Error('Destination file already exists!')
    this.log.push(`rename ${from} -> ${to}`)
    this.files.delete(from)
    this.files.set(to, file)
  }

  async list(folder: string): Promise<{ files: string[]; folders: string[] }> {
    const files = [...this.files.keys()].filter((path) => path.startsWith(`${folder}/`))
    return { files, folders: [] }
  }

  async stat(path: string): Promise<{ mtime: number } | null> {
    const file = this.files.get(path)
    return file ? { mtime: file.mtime } : null
  }
}

function setUp(logDataPath: string) {
  const adapter = new MemoryAdapter()
  const folders: string[] = []
  let now = NOW
  const writer = new AiRequestResponseWriter(
    {
      app: { vault: { adapter } } as never,
      pathManager: {
        getLogDataPath: () => logDataPath,
        ensureFolderExists: async (path: string) => {
          folders.push(path)
        },
      },
    },
    () => now,
  )
  return {
    adapter,
    folders,
    writer,
    advance: (ms: number) => {
      now += ms
      adapter.clock = now
    },
  }
}

function response(requestId: string, ok = true): AiRequestResponse {
  return {
    schemaVersion: 1,
    requestId,
    op: 'ai-status',
    ok,
    handledAt: '2026-12-09T10:00:00.000Z',
    runs: [],
  }
}

describe('AiRequestResponseWriter', () => {
  test.each([
    ['a vault with the singular folder', 'TaskChute/Log'],
    ['a vault with the plural folder', 'TaskChute/Logs'],
  ])('writes the answer under the log folder of %s', async (_label, logDataPath) => {
    const { adapter, folders, writer } = setUp(logDataPath)

    const path = await writer.write(response('req-1'))

    expect(path).toBe(`${logDataPath}/ai-requests/req-1.json`)
    expect(folders).toEqual([logDataPath, `${logDataPath}/ai-requests`])
    expect(JSON.parse(adapter.files.get(path)?.data ?? '')).toEqual(response('req-1'))
  })

  test('the answer appears whole: written beside its name, then renamed', async () => {
    const { adapter, writer } = setUp('TaskChute/Logs')
    await writer.write(response('req-1'))
    expect(adapter.log).toEqual([
      'write TaskChute/Logs/ai-requests/req-1.json.partial',
      'rename TaskChute/Logs/ai-requests/req-1.json.partial -> TaskChute/Logs/ai-requests/req-1.json',
    ])
    expect([...adapter.files.keys()]).toEqual(['TaskChute/Logs/ai-requests/req-1.json'])
  })

  test('a requestId answered twice keeps the later answer', async () => {
    const { adapter, writer } = setUp('TaskChute/Logs')
    await writer.write(response('req-1', true))
    await writer.write(response('req-1', false))
    const saved = JSON.parse(adapter.files.get('TaskChute/Logs/ai-requests/req-1.json')?.data ?? '') as {
      ok: boolean
    }
    expect(saved.ok).toBe(false)
  })

  test('answers left for more than a day are removed, newer ones kept', async () => {
    const { adapter, writer, advance } = setUp('TaskChute/Logs')
    await writer.write(response('old'))
    advance(AI_REQUEST_RESPONSE_MAX_AGE_MS / 2)
    await writer.write(response('recent'))
    advance(AI_REQUEST_RESPONSE_MAX_AGE_MS / 2 + 60 * 60 * 1000)

    await writer.write(response('new'))

    expect([...adapter.files.keys()].sort()).toEqual([
      'TaskChute/Logs/ai-requests/new.json',
      'TaskChute/Logs/ai-requests/recent.json',
    ])
  })

  test('looks for old answers at most once an hour', async () => {
    const minute = 60 * 1000
    const { adapter, writer, advance } = setUp('TaskChute/Logs')
    const old = 'TaskChute/Logs/ai-requests/old.json'
    await writer.write(response('old'))
    advance(AI_REQUEST_RESPONSE_MAX_AGE_MS - 30 * minute)
    await writer.write(response('b'))
    expect(adapter.files.has(old)).toBe(true)

    advance(31 * minute)
    await writer.write(response('c'))
    expect(adapter.files.has(old)).toBe(true)

    advance(30 * minute)
    await writer.write(response('d'))
    expect(adapter.files.has(old)).toBe(false)
  })
})
