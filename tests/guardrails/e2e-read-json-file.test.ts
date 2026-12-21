import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readJsonFile } from '@tests/e2e/helpers/readJsonFile'

// Obsidian writes a vault file in place (truncate, then write), so an E2E spec
// reading it from outside can catch it empty or cut short (LEV-550).

const E2E_ROOT = path.resolve(__dirname, '../e2e')
const RAW_JSON_READ = /JSON\.parse\(\s*[\w.]*readFileSync\(/g

const ALLOWED_RAW_JSON_READS: Record<string, { reads: number; why: string }> = {
  'helpers/aiTask.ts': {
    reads: 1,
    why: 'the broker descriptor is read inside page.evaluate, where readJsonFile cannot run; it is written once, before a terminal runs on that broker',
  },
  'obsidian/launch.ts': {
    reads: 1,
    why: 'app.json is written by the launcher itself, before Obsidian starts',
  },
  'specs/ai-pane/control-by-uri.spec.ts': {
    reads: 1,
    why: 'the ai-requests answer is written to a .partial file and renamed, so it is never seen cut short',
  },
  'specs/ai-pane/open-terminal.spec.ts': {
    reads: 1,
    why: 'the broker descriptor is written once, by one writeFileSync outside Obsidian, and is read after a terminal runs on that broker',
  },
  'specs/ai-pane/restore-terminal-after-crash.spec.ts': {
    reads: 1,
    why: 'the run ledger is written to a .tmp file and renamed over the ledger, so it is never seen cut short; the read is polled',
  },
  'specs/upgrade/hand-over-terminals-on-update.spec.ts': {
    reads: 1,
    why: 'the broker descriptor is written once, by one writeFileSync outside Obsidian, and is read after a terminal runs on that broker',
  },
}

function rawJsonReads(source: string): number {
  return source.match(RAW_JSON_READ)?.length ?? 0
}

function collectTsFiles(root: string): string[] {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(root, entry.name)
    if (entry.isDirectory()) return collectTsFiles(fullPath)
    return entry.isFile() && fullPath.endsWith('.ts') ? [fullPath] : []
  })
}

describe('E2E specs read JSON files through readJsonFile', () => {
  test.each([
    ['const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"))', 1],
    ['const parsed: unknown = await readJsonFile(file)', 0],
    ['const d = JSON.parse(\n  fs.readFileSync(descriptorFile, "utf8"),\n) as { pid: number }', 1],
    ['const argv = (JSON.parse(readFileSync(argvFile, "utf8")) as string[]).slice(-1)', 1],
    ['const argv = JSON.parse(lines[0]) as string[]', 0],
  ])('%j counts as %i raw read', (source, reads) => {
    expect(rawJsonReads(source)).toBe(reads)
  })

  test('only the named files parse what readFileSync returns', () => {
    const found = Object.fromEntries(
      collectTsFiles(E2E_ROOT)
        .map((file) => [path.relative(E2E_ROOT, file).split(path.sep).join('/'), rawJsonReads(fs.readFileSync(file, 'utf8'))] as const)
        .filter(([, reads]) => reads > 0),
    )

    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED_RAW_JSON_READS).map(([file, { reads }]) => [file, reads])))
  })
})

describe('readJsonFile', () => {
  const WHOLE = JSON.stringify({ days: { '2026-12-18': { comments: [{ id: 'c1', text: 'Outline done' }] } } }, null, 2)

  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lev550-'))
    file = path.join(dir, '2026-12-state.json')
  })

  afterEach(() => {
    jest.useRealTimers()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('a file caught mid-write is read again once the write ends', async () => {
    fs.writeFileSync(file, WHOLE.slice(0, 40))
    setTimeout(() => fs.writeFileSync(file, WHOLE), 150)

    await expect(readJsonFile(file)).resolves.toEqual(JSON.parse(WHOLE))
  })

  test('a file caught empty is read again once the write ends', async () => {
    fs.writeFileSync(file, '')
    setTimeout(() => fs.writeFileSync(file, WHOLE), 150)

    await expect(readJsonFile(file)).resolves.toEqual(JSON.parse(WHOLE))
  })

  test('a file is read again every 25 ms', async () => {
    jest.useFakeTimers()
    fs.writeFileSync(file, '')
    setTimeout(() => fs.writeFileSync(file, WHOLE), 1)
    let read: unknown
    void readJsonFile(file).then((value) => (read = value))

    await jest.advanceTimersByTimeAsync(24)
    expect(read).toBeUndefined()
    await jest.advanceTimersByTimeAsync(1)
    expect(read).toEqual(JSON.parse(WHOLE))
  })

  test('a file that stays cut short fails after 2 s with its path, the parse error, and what it held', async () => {
    jest.useFakeTimers()
    fs.writeFileSync(file, '{"days": {"2026-12-18"')
    let failure: unknown
    void readJsonFile(file).catch((error: unknown) => (failure = error))

    await jest.advanceTimersByTimeAsync(1_975)
    expect(failure).toBeUndefined()
    await jest.advanceTimersByTimeAsync(25)
    expect(String(failure)).toBe(
      `Error: ${file} is not whole JSON after 2000 ms (SyntaxError: ${parseError('{"days": {"2026-12-18"')}). ${file} held:\n{"days": {"2026-12-18"`,
    )
  })
})

function parseError(raw: string): string {
  try {
    JSON.parse(raw)
  } catch (error) {
    return (error as Error).message
  }
  throw new Error(`${raw} parses`)
}
