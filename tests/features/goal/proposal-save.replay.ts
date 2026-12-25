import { advance, choices, path, poll, proposalDisk, save, scan } from './proposalDisk'

// Saves one proposal again and again, each time disturbed one step later, until no step is left.
// Not part of `npm run test:unit`. See .claude/skills/proposal-inbox/SKILL.md.

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

type Disk = ReturnType<typeof proposalDisk>
type From = 'conversation' | 'list'
const proposal = { tasks: [{ name: 'Once' }, { name: 'Later' }], update: { content: 'Draft' } }
const revised = { ...proposal, tasks: [...proposal.tasks, { name: 'New' }] }

const tasks = (disk: Disk) => disk.made('Tasks').map(name => name.replace(/^Tasks\/|\.md$/g, '')).sort()
const key = (name: string) => `task:${name.toLowerCase()}`
const body = (disk: Disk) => disk.note().trim().split('\n').at(-1)
const editByHand = (disk: Disk) => disk.edit(disk.note().replace(/(Body|Draft)\n$/, 'Manual\n'))

async function propose(disk: Disk, from: From) {
  if (from === 'conversation') {
    disk.open()
    disk.send(proposal)
    await poll()
  } else {
    disk.send(proposal)
    await disk.watch()
    await disk.review()
  }
}

async function approve(from: From) {
  const kind = from === 'list' ? 'import' : 'live'
  const left = choices(kind) as string[] | null
  if (left?.length) await save(kind, ...left)
}

/** The person saves all that the list of leftover proposals still offers. */
async function saveLeftovers(disk: Disk) {
  await scan()
  for (let round = 0; round < 5; round++) if (await disk.review()) await approve('list')
}

async function resend(disk: Disk) {
  const session = disk.open(true)
  disk.send(proposal)
  await poll()
  await approve('conversation')
  await session.end()
}

async function clear(disk: Disk) {
  await disk.reload()
  document.body.replaceChildren()
}

// Holds the save just before each read or write in turn. `disturb` decides when it goes on.
// `noted` is all that was on record until then, even if the record is gone again.
async function atEveryStep<T>(
  from: From, disturb: (disk: Disk, goOn: () => Promise<void>, noted: Set<string>) => Promise<T>,
): Promise<T[]> {
  const results: T[] = []
  for (;;) {
    const disk = proposalDisk('project')
    let step = 0
    let release: (() => void) | undefined
    const noted = new Set<string>()
    disk.hook.on = () => {
      disk.recorded().forEach(item => noted.add(item))
      return step++ === results.length ? new Promise<void>(resolve => { release = resolve }) : undefined
    }
    await propose(disk, from)
    await approve(from)
    if (!release) break
    const held = release
    disk.hook.on = undefined
    results.push(await disturb(disk, async () => { held(); await advance() }, noted))
    await clear(disk)
  }
  expect(results.length).toBeGreaterThan(8)
  return results
}

const each = <T>(results: T[], expected: T) => expect(results).toEqual(results.map(() => expected))

describe.each(['conversation', 'list'] as const)('a proposal saved from the %s', from => {
  test.each([false, true])('is saved once when the plugin stops at any step (sent again: %s)', async again => {
    each(await atEveryStep(from, async (disk, goOn) => {
      await disk.reload()
      await disk.watch()
      await saveLeftovers(disk)
      await goOn()
      const noted = tasks(disk).every(name => disk.recorded().includes(key(name)))
      const edited = body(disk) === 'Draft'
      if (edited) editByHand(disk)
      if (again) await resend(disk)
      await saveLeftovers(disk)
      return { noted, tasks: tasks(disk), body: body(disk) === (edited ? 'Manual' : 'Draft') }
    }), { noted: true, tasks: ['Later', 'Once'], body: true })
  })

  test.each([false, true])('is not lost, nor repeated once on record, when Obsidian quits at any step (sent again: %s)', async again => {
    let repeated = 0
    each(await atEveryStep(from, async (disk, _goOn, noted) => {
      // SKILL.md, "Known gap": what was made and not yet noted may be made a second time.
      const gap = tasks(disk).filter(name => !noted.has(key(name))).map(name => name + ' 2')
      await disk.restart()
      if (again) await resend(disk)
      await disk.watch()
      await saveLeftovers(disk)
      repeated += tasks(disk).filter(name => gap.includes(name)).length
      return { tasks: tasks(disk).filter(name => !gap.includes(name)), body: body(disk) }
    }), { tasks: ['Later', 'Once'], body: 'Draft' })
    expect(repeated).toBeGreaterThan(0) // 0: the known gap is gone. Ask for each task once, and update SKILL.md.
  })

  test.each([false, true])('is saved once when Obsidian quits outside a save (saved before: %s)', async before => {
    const disk = proposalDisk('project')
    await propose(disk, from)
    if (before) await approve(from)
    await disk.restart()
    await resend(disk)
    await disk.watch()
    await saveLeftovers(disk)
    expect({ tasks: tasks(disk), body: body(disk) }).toEqual({ tasks: ['Later', 'Once'], body: 'Draft' })
  })

  test('leaves a revised one that arrives at any step to be saved as well', async () => {
    each(await atEveryStep(from, async (disk, goOn) => {
      disk.send(revised)
      await goOn()
      await approve(from)
      await poll()
      await approve('conversation')
      await disk.reload()
      await disk.watch()
      await saveLeftovers(disk)
      return { tasks: tasks(disk), body: body(disk) }
    }), { tasks: ['Later', 'New', 'Once'], body: 'Draft' })
  })

  test('never replaces what is edited by hand at any moment after the approval', async () => {
    const results: (string | undefined)[] = []
    for (let saved = false; !saved;) {
      const disk = proposalDisk('project')
      await propose(disk, from)
      const modal = document.querySelector('.taskchute-proposal-confirm')!
      modal.querySelectorAll('input').forEach(input => input.click())
      modal.querySelector<HTMLButtonElement>('button.mod-cta')!.click()
      for (let i = 0; i < results.length; i++) await Promise.resolve()
      saved = !disk.files.has(path)
      editByHand(disk)
      await advance()
      results.push(body(disk))
      await clear(disk)
      if (results.length > 500) throw new Error('The proposal is never taken away')
    }
    each(results, 'Manual')
  })
})
