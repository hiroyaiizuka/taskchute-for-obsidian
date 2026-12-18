import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readJsonFile } from '@tests/e2e/helpers/readJsonFile'

// Obsidian writes a vault file in place (truncate, then write), so an E2E spec
// reading it from outside can catch it empty or cut short (LEV-550).

const WHOLE = JSON.stringify({ days: { '2026-12-18': { comments: [{ id: 'c1', text: 'Outline done' }] } } }, null, 2)

let dir: string
let file: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lev550-'))
  file = path.join(dir, '2026-12-state.json')
})

afterEach(() => {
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

test('a file that stays cut short fails with its path and what it held', async () => {
  fs.writeFileSync(file, '{"days": {"2026-12-18"')

  await expect(readJsonFile(file)).rejects.toThrow(`${file} held:\n{"days": {"2026-12-18"`)
})
