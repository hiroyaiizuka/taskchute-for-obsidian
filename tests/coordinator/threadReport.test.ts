import { TFile, TFolder, type TAbstractFile } from 'obsidian'
import { readThreadReport } from '@/features/coordinator/threadReport'

const folder = () => '仕事/TaskChute/AI/Logs'
const run = { runId: 'ai-run-1798700000000-1-001bcdef', taskId: 'task-1' }
const path = `${folder()}/${run.runId}.report.json`
const report = {
  schemaVersion: 1,
  ...run,
  outcome: 'succeeded',
  summary: '  完了\r\n\t次の手順\u2028を確認  ',
  reportedAt: '2024-02-29T03:04:05.000Z',
}

function vaultWith(data: unknown = report) {
  const file = Object.assign(new TFile(), { path })
  return {
    getAbstractFileByPath: jest.fn((name: string): TAbstractFile | null => name === path ? file : null),
    readBinary: jest.fn(async () => new TextEncoder().encode(JSON.stringify(data)).buffer),
  }
}

test('reads the summary as one line without requiring artifacts', async () => {
  expect(await readThreadReport(vaultWith(), folder, run)).toBe('完了 次の手順 を確認')
})

test('reads failed runs too and never follows artifact paths or URLs', async () => {
  const vault = vaultWith({ ...report, outcome: 'failed', artifacts: ['Private.md', 'https://example.invalid/'] })
  expect(await readThreadReport(vault, folder, run)).toBe('完了 次の手順 を確認')
  expect(vault.getAbstractFileByPath.mock.calls).toEqual([[path]])
  expect(vault.readBinary).toHaveBeenCalledTimes(1)
})

test.each([{ taskId: 'task-2' }, { runId: 'ai-run-other' }])(
  'hides a report at the right path with a different identity %j',
  async (other) => {
    expect(await readThreadReport(vaultWith({ ...report, ...other }), folder, run)).toBeNull()
  },
)

test.each([
  { runId: 'ai-run-' },
  { runId: 'ai-run-UPPER' },
  { runId: 'ai-run-../other' },
  { runId: 'ai-run-\\other' },
  { runId: 'ai-run-' + 'a'.repeat(122) },
  { taskId: '' },
  { taskId: '  ' },
  { taskId: ' task-1' },
])('does not look up an unsafe or unconfirmed identity %j', async (input) => {
  const vault = vaultWith()
  expect(await readThreadReport(vault, folder, { ...run, ...input })).toBeNull()
  expect(vault.getAbstractFileByPath).not.toHaveBeenCalled()
})

test.each(['', '../Logs', 'AI/../Logs', '/Logs', 'C:\\Logs'])('rejects an unsafe folder %j', async (name) => {
  const vault = vaultWith()
  expect(await readThreadReport(vault, () => name, run)).toBeNull()
  expect(vault.getAbstractFileByPath).not.toHaveBeenCalled()
})

test('allows the TCO limits in code points, including a 128-character run id', async () => {
  const runId = 'ai-run-' + 'a'.repeat(121)
  const summary = '🔍'.repeat(2000)
  const artifacts = Array<string>(50).fill(summary)
  const vault = vaultWith({ ...report, runId, summary, artifacts })
  const location = `${folder()}/${runId}.report.json`
  vault.getAbstractFileByPath.mockReturnValue(Object.assign(new TFile(), { path: location }))
  expect(await readThreadReport(vault, folder, { ...run, runId })).toBe(summary)
})

test.each([
  ['schema version', { schemaVersion: '1' }],
  ['unknown outcome', { outcome: 'done' }],
  ['missing summary', { summary: undefined }],
  ['empty summary', { summary: ' \n' }],
  ['long summary', { summary: 'x'.repeat(2001) }],
  ['null artifacts', { artifacts: null }],
  ['non-string artifact', { artifacts: [1] }],
  ['empty artifact', { artifacts: ['a', ' '] }],
  ['long artifact', { artifacts: ['🔍'.repeat(2001)] }],
  ['too many artifacts', { artifacts: Array<string>(51).fill('x') }],
  ['missing time', { reportedAt: undefined }],
  ['invalid time', { reportedAt: 'x'.repeat(24) }],
  ['impossible date', { reportedAt: '2025-02-29T03:04:05.000Z' }],
  ['no milliseconds', { reportedAt: '2024-02-29T03:04:05Z' }],
  ['offset', { reportedAt: '2024-02-29T03:04:05.000+00:00' }],
] as const)('hides invalid report content (%s)', async (_, change) => {
  expect(await readThreadReport(vaultWith({ ...report, ...change }), folder, run)).toBeNull()
})

test('rejects malformed JSON and invalid UTF-8 even inside a quoted string', async () => {
  const vault = vaultWith()
  const bytes = new TextEncoder().encode(JSON.stringify({ ...report, summary: '!' }))
  bytes[bytes.indexOf(33)] = 255
  vault.readBinary.mockResolvedValueOnce(bytes.buffer).mockResolvedValueOnce(new TextEncoder().encode('{').buffer)
  expect(await readThreadReport(vault, folder, run)).toBeNull()
  expect(await readThreadReport(vault, folder, run)).toBeNull()
})

test('does not read a missing file, a folder or a file at a case variant of the path', async () => {
  const vault = vaultWith()
  for (const entry of [null, Object.assign(new TFolder(), { path }), Object.assign(new TFile(), { path: path.toLowerCase() })]) {
    vault.getAbstractFileByPath.mockReturnValueOnce(entry)
    expect(await readThreadReport(vault, folder, run)).toBeNull()
  }
  expect(vault.readBinary).not.toHaveBeenCalled()
})

test('hides the summary if the file moves while reading', async () => {
  const vault = vaultWith()
  const file = Object.assign(new TFile(), { path })
  vault.getAbstractFileByPath.mockReturnValue(file)
  const pending = readThreadReport(vault, folder, run)
  file.path = 'Archive/report.json'
  expect(await pending).toBeNull()
})

test('keeps failure details private and can read again after recovery', async () => {
  const vault = vaultWith()
  const fail = () => { throw new Error('private path') }
  expect(await readThreadReport(vault, fail, run)).toBeNull()
  vault.getAbstractFileByPath.mockImplementationOnce(fail)
  expect(await readThreadReport(vault, folder, run)).toBeNull()
  vault.readBinary.mockRejectedValueOnce(new Error('private content'))
  expect(await readThreadReport(vault, folder, run)).toBeNull()
  expect(await readThreadReport(vault, folder, run)).toBe('完了 次の手順 を確認')
})
