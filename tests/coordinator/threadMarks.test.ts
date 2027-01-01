import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import { BotVault } from '@tests/features/bot/botVault'

const chats = 'Work/AI/Chats'
const folder = `${chats}/marks`
const id = 'ai-run-1798700000000-1-001bcdef'
const older = 'ai-run-1798700000000-1'
const path = `${folder}/${id}.json`
const pin = 1798700000100
const closed = 1798700000200
const sent = closed + 1

function store(vault: BotVault): ThreadMarkStore {
  return new ThreadMarkStore(vault.app.vault, () => chats, vault.paths.ensureFolderExists)
}

test('reading and unpinning a missing chat leave the vault untouched', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  expect(await marks.read(id)).toEqual({})
  await marks.setPinned(id, null)
  expect(vault.app.vault.getAbstractFileByPath(chats)).toBeNull()
  expect(vault.texts.size).toBe(0)
})

test('each device reads the latest marks, including unpinning, without changing the file', async () => {
  const vault = new BotVault()
  const first = store(vault)
  const other = store(vault)
  await first.setPinned(id, pin)
  expect(vault.only(chats)).toBe(path)
  expect(JSON.parse(vault.text(path))).toEqual({ version: 1, chatId: id, pinnedAt: pin })
  expect(await other.read(id)).toEqual({ pinnedAt: pin })
  await other.close(id, closed)
  const write = jest.spyOn(vault, 'write')
  expect(await first.read(id)).toEqual({ pinnedAt: pin, closedAt: closed })
  expect(write).not.toHaveBeenCalled()
  await first.setPinned(id, null)
  expect(await other.read(id)).toEqual({ closedAt: closed })
  await other.setPinned(id, pin + 1)
  expect(await first.read(id)).toEqual({ closedAt: closed, pinnedAt: pin + 1 })
})

test('concurrent first writes keep both marks and leave another chat separate', async () => {
  const vault = new BotVault()
  const first = store(vault)
  const second = store(vault)
  await Promise.all([first.setPinned(id, pin), second.close(id, closed), second.setPinned(older, pin + 1)])
  expect(await first.read(id)).toEqual({ pinnedAt: pin, closedAt: closed })
  expect(await first.read(older)).toEqual({ pinnedAt: pin + 1 })
  await Promise.all([first.close(id, closed + 1), second.setPinned(id, null)])
  expect(await second.read(id)).toEqual({ closedAt: closed + 1 })
})

test('a read in another store waits for pending creation and edits in the same vault', async () => {
  const vault = new BotVault()
  const writer = store(vault)
  const reader = store(vault)
  const creating = writer.setPinned(id, pin)
  const closing = writer.close(id, closed)
  const reading = reader.read(id)
  await Promise.all([creating, closing])
  expect(await reading).toEqual({ pinnedAt: pin, closedAt: closed })
})

test('a failed save rejects a waiting read, then the last saved marks are readable again', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  await marks.setPinned(id, pin)
  const failure = new Error('disk full')
  jest.spyOn(vault.app.vault, 'process').mockRejectedValueOnce(failure)
  const saving = marks.close(id, closed)
  const reading = store(vault).read(id)
  await expect(saving).rejects.toBe(failure)
  await expect(reading).rejects.toBe(failure)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin })
})

test('a first send leaves no mark and only a later send clears a non-task resolution', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  const send = (at: number) => marks.reopenAfterSend(id, at, { kind: 'chat' })
  await send(pin)
  expect(vault.app.vault.getAbstractFileByPath(chats)).toBeNull()
  await marks.setPinned(id, pin)
  await marks.close(id, closed)
  await send(closed)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin, closedAt: closed })
  await send(sent)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin })
  await marks.close(id, sent + 1)
  await marks.close(id, closed)
  await send(sent)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin, closedAt: sent + 1 })
})

test('a task send must follow both completion and explicit resolution and never move reopening back', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  const send = (at: number) => marks.reopenAfterSend(id, at, { kind: 'task', completedAt: closed })
  await send(closed - 1)
  await send(closed)
  expect(vault.texts.size).toBe(0)
  await send(sent)
  expect(JSON.parse(vault.text(path))).toEqual({ version: 1, chatId: id, reopenedAt: sent })
  await marks.setPinned(id, pin)
  await send(sent + 2)
  await send(sent + 1)
  expect(await store(vault).read(id)).toEqual({ pinnedAt: pin, reopenedAt: sent + 2 })
  const resolved = sent + 4
  await marks.close(id, resolved)
  await send(resolved - 1)
  await send(resolved)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin, reopenedAt: sent + 2, closedAt: resolved })
  await send(resolved + 1)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin, reopenedAt: resolved + 1, closedAt: resolved })
  expect(vault.only(chats)).toBe(path)
})

test('unpinning during creation does not leave the chat pinned', async () => {
  const marks = store(new BotVault())
  await Promise.all([marks.setPinned(id, pin), marks.setPinned(id, null)])
  expect(await marks.read(id)).toEqual({})
})

test('a file arriving while the folder is created keeps its marks', async () => {
  const vault = new BotVault()
  jest.spyOn(vault.paths, 'ensureFolderExists').mockImplementationOnce(async (dir) => {
    expect(dir).toBe(folder)
    vault.add(path, JSON.stringify({ version: 1, chatId: id, closedAt: closed }))
  })
  const marks = store(vault)
  await marks.setPinned(id, pin)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin, closedAt: closed })
})

test('an update preserves a change made just before the atomic write', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  await marks.setPinned(id, pin)
  const processFile = vault.app.vault.process
  jest.spyOn(vault.app.vault, 'process').mockImplementationOnce((file, update) => {
    vault.write(path, JSON.stringify({ version: 1, chatId: id, pinnedAt: pin + 1 }))
    return processFile(file, update)
  })
  await marks.close(id, closed)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin + 1, closedAt: closed })
})

test.each(['', '../chat', 'a/b', 'a_b', 'a\\b', `${id}/..`, id.toUpperCase(), `${id}\n`, 'CON'])(
  'rejects unsafe or ambiguous id %j without touching the vault',
  async (badId) => {
    const vault = new BotVault()
    const marks = store(vault)
    await expect(marks.read(badId)).rejects.toThrow()
    await expect(marks.setPinned(badId, pin)).rejects.toThrow()
    expect(vault.texts.size).toBe(0)
  },
)

test.each([
  '{',
  'null',
  JSON.stringify({ version: 2, chatId: id }),
  JSON.stringify({ version: 1, chatId: older }),
  JSON.stringify({ version: 1, chatId: id, pinnedAt: null }),
  JSON.stringify({ version: 1, chatId: id, closedAt: 'yesterday' }),
  JSON.stringify({ version: 1, chatId: id, reopenedAt: -1 }),
  JSON.stringify({ version: 1, chatId: id, body: 'unexpected' }),
])('rejects unreadable marks without replacing %s', async (text) => {
  const vault = new BotVault()
  vault.add(path, text)
  const marks = store(vault)
  await expect(marks.read(id)).rejects.toThrow()
  await expect(marks.close(id, closed)).rejects.toThrow()
  expect(vault.text(path)).toBe(text)
})

test('invalid timestamps are never saved', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  for (const at of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    await expect(marks.setPinned(id, at)).rejects.toThrow()
    await expect(marks.close(id, at)).rejects.toThrow()
    await expect(marks.reopenAfterSend(id, at, { kind: 'chat' })).rejects.toThrow()
    await expect(marks.reopenAfterSend(id, sent, { kind: 'task', completedAt: at })).rejects.toThrow()
  }
  expect(vault.texts.size).toBe(0)
})

test('failed reads never look like a missing file', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  await marks.setPinned(id, pin)
  const failure = new Error('read failed')
  jest.spyOn(vault.app.vault, 'read').mockRejectedValueOnce(failure)
  await expect(marks.read(id)).rejects.toBe(failure)
  expect(await marks.read(id)).toEqual({ pinnedAt: pin })
})

test('create and update failures reach the caller and do not poison later operations', async () => {
  const vault = new BotVault()
  const marks = store(vault)
  const failure = new Error('disk full')
  jest.spyOn(vault.app.vault, 'create').mockRejectedValueOnce(failure)
  const failedPin = marks.setPinned(id, pin)
  const queuedClose = marks.close(id, closed)
  await expect(failedPin).rejects.toBe(failure)
  await queuedClose
  expect(await marks.read(id)).toEqual({ closedAt: closed })
  jest.spyOn(vault.app.vault, 'process').mockRejectedValueOnce(failure)
  await expect(marks.setPinned(id, pin)).rejects.toBe(failure)
  expect(await marks.read(id)).toEqual({ closedAt: closed })
  await marks.setPinned(id, pin)
  expect(await marks.read(id)).toEqual({ closedAt: closed, pinnedAt: pin })
})

describe('watch', () => {
  const nextTurn = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0))
  const pinned = JSON.stringify({ version: 1, chatId: id, pinnedAt: pin })
  const resolved = JSON.stringify({ version: 1, chatId: id, closedAt: closed })

  test('follows external creation, edits, moves in either direction and deletion for this chat only', async () => {
    const vault = new BotVault()
    const changed = jest.fn()
    const failed = jest.fn()
    const stop = store(vault).watch(id, changed, failed)
    await nextTurn()
    await store(vault).setPinned(older, pin)
    await nextTurn()
    const file = vault.add(path, pinned)
    await nextTurn()
    vault.write(path, resolved)
    await nextTurn()
    vault.rename(path, 'away.json')
    await nextTurn()
    vault.rename('away.json', path)
    await nextTurn()
    vault.rename(folder, 'elsewhere')
    await nextTurn()
    vault.rename('elsewhere', folder)
    await nextTurn()
    await vault.app.fileManager.trashFile(file)
    await nextTurn()
    stop()
    vault.add(path, pinned)
    await nextTurn()
    expect(changed.mock.calls).toEqual([
      [{}],
      [{ pinnedAt: pin }],
      [{ closedAt: closed }],
      [{}],
      [{ closedAt: closed }],
      [{}],
      [{ closedAt: closed }],
      [{}],
    ])
    expect(failed).not.toHaveBeenCalled()
  })

  test('reports a read failure without clearing marks and recovers on the next change', async () => {
    const vault = new BotVault()
    vault.add(path, pinned)
    const changed = jest.fn()
    const failed = jest.fn()
    const stop = store(vault).watch(id, changed, failed)
    await nextTurn()
    vault.write(path, '{')
    await nextTurn()
    expect(failed).toHaveBeenCalledWith(expect.any(SyntaxError))
    vault.write(path, resolved)
    await nextTurn()
    await store(vault).reopenAfterSend(id, sent, { kind: 'chat' })
    await nextTurn()
    stop()
    expect(changed.mock.calls).toEqual([[{ pinnedAt: pin }], [{ closedAt: closed }], [{}]])
  })

  test('discards late reads and failures after a newer event or unsubscribe', async () => {
    const vault = new BotVault()
    vault.add(path, pinned)
    const changed = jest.fn()
    const failed = jest.fn()
    let release!: (text: string) => void
    let reject!: (error: Error) => void
    const slow = new Promise<string>((resolve) => { release = resolve })
    const broken = new Promise<string>((_, fail) => { reject = fail })
    jest.spyOn(vault.app.vault, 'read').mockReturnValueOnce(slow).mockReturnValueOnce(broken)
    const stop = store(vault).watch(id, changed, failed)
    vault.write(path, pinned)
    vault.write(path, resolved)
    await nextTurn()
    release(pinned)
    reject(new Error('late failure'))
    await nextTurn()
    vault.write(path, pinned)
    stop()
    await nextTurn()
    expect(changed.mock.calls).toEqual([[{ closedAt: closed }]])
    expect(failed).not.toHaveBeenCalled()
  })
})
