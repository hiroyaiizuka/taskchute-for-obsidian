/**
 * LEV-580: an AI session on a project that was there before makes sure its
 * folder is complete first, and tells the AI where everything is.
 */
import * as obsidian from 'obsidian'
import { Notice, type TFile } from 'obsidian'
import { startProjectSession, projectAdvancePrompt, projectBrainstormPrompt } from '@/features/goal/goalSession'
import { startCreatedProjectSession } from '@/features/goal/createWithAi'
import { brainstormProjectFromBoard } from '@/features/project/instructions/openProjectInstructionsEditor'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'
import { ProjectInstructionsProvider } from '@/features/project/instructions/ProjectInstructionsProvider'
import { initializeLocaleManager } from '@/i18n'
import * as picker from '@/features/goal/ui/AiLaunchPicker'
import { capturePickedReferences } from '@/features/goal/pickedReferences'
import { laggingVault } from '../project/instructions/laggingVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
}))

const ROOT = 'TaskChute/AI/Projects'
const SITE = 'Projects/Site.md'
const NOTE = '---\nstatus: todo\n---\nBody\n'
const FOUR = ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md', 'sources']
const CHOICE = { mode: 'brainstorm', host: 'antigravity', modelId: '', effort: 'automatic' } as const
const notices = () => (Notice as unknown as jest.Mock).mock.calls.map((call) => String(call[0]))

function setup(initial: Record<string, string>) {
  const vault = laggingVault({ [SITE]: NOTE, ...initial })
  const hooks = { onReveal: () => undefined as void | Promise<void>, onStart: () => undefined as void | Promise<void> }
  const started: string[] = []
  const start = async (options: { prompt: string; current?: () => boolean }) => {
    await hooks.onStart()
    if (options.current && !options.current()) throw Object.assign(new Error('changed'), { name: 'AiPickCancelledError' })
    started.push(options.prompt)
    return { id: `run-${started.length}` }
  }
  Object.assign(vault.app, {
    workspace: {
      getLeavesOfType: () => {
        void hooks.onReveal()
        return [{ view: {} }]
      },
    },
  })
  const plugin = {
    app: vault.app,
    settings: { aiTaskEnabled: true, goalFeatureEnabled: true, goalsFolder: 'Goals' },
    manifest: { id: 'taskchute-plus' },
    pathManager: {
      getAiProjectsPath: () => ROOT,
      getTaskFolderPath: () => 'Tasks',
      getProjectFolderPath: () => 'Projects',
      getAiLogsPath: () => 'AI/Logs',
      getAiLogsMonthPath: () => 'AI/Logs/2026-12',
    },
    licenseManager: { isActive: () => true },
    aiTaskManager: { startAgentSession: start, startPickedAgentSession: start, preparePickedRun: jest.fn() },
    register: (dispose: () => void) => dispose(),
  } as unknown as Parameters<typeof startProjectSession>[0]
  /** As the goal tree starts it, with the AI already picked. */
  const run = (path = SITE, mode: 'advance' | 'brainstorm' = 'brainstorm') => {
    const project = vault.file(path)
    const referencesCurrent = capturePickedReferences(vault.app, plugin.settings, 'project', project)
    return startProjectSession(plugin, project, {
      mode,
      choice: { ...CHOICE, mode, referencesCurrent },
      goal: null,
      existingTasks: [],
    })
  }
  /** As a project card starts it. `pick` runs while the picker is open. */
  const board = async (pick: () => unknown = () => CHOICE) => {
    const anchor = document.body.createDiv()
    const open = jest.spyOn(picker, 'pickAiLaunch').mockImplementation(async () => (await pick()) as never)
    try {
      return await brainstormProjectFromBoard(plugin, vault.file(SITE), anchor)
    } finally {
      open.mockRestore()
    }
  }
  return { vault, plugin, hooks, started, run, board }
}

const room = (name = 'Site') => `${ROOT}/${name}`
const all = (name = 'Site') => FOUR.map((item) => `${room(name)}/${item}`)

beforeEach(() => {
  ;(Notice as unknown as jest.Mock).mockClear()
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe('a project without a folder', () => {
  test.each(['advance', 'brainstorm'] as const)('%s makes the four, links them and names them to the AI', async (mode) => {
    const { vault, run, started, hooks } = setup({})
    let beforeStart: string[] = []
    hooks.onStart = () => {
      beforeStart = vault.paths(room())
    }
    expect(await run(SITE, mode)).toBe('run-1')
    expect(beforeStart).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('')
    expect(vault.text(`${room()}/CLAUDE.md`)).toBe('@AGENTS.md\n')
    expect(vault.text(`${room()}/MEMORY.md`)).toBe('')
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.text(SITE)).toMatch(/status: todo[\s\S]*---\nBody\n$/)
    for (const item of ['AGENTS.md', 'MEMORY.md', 'sources']) expect(started[0]).toContain(`${room()}/${item}`)
    expect(notices()).toEqual([expect.stringContaining(room())])
  })

  test('the card starts it and marks the project in progress', async () => {
    const { vault, board } = setup({})
    expect(await board()).toBe('in-progress')
    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(SITE)).toContain('status: in-progress')
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
  })

  test('cancelling the choice of AI makes nothing', async () => {
    const { vault, board } = setup({})
    expect(await board(() => null)).toBeUndefined()
    expect(vault.writes).toEqual([])
    expect(notices()).toEqual([])
  })

  test('a project made with AI gets the same four, with AGENTS.md empty', async () => {
    const { vault, plugin, started } = setup({})
    await startCreatedProjectSession(plugin, vault.file(SITE), { goal: null, template: null })
    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('')
    expect(started[0]).toContain('its note and AI instructions are still close to empty')
  })

  test('a project made with AI is not told its instructions are empty when they are not', async () => {
    const { vault, plugin, started } = setup({ [`${room()}/AGENTS.md`]: 'Be brief.\n' })
    await startCreatedProjectSession(plugin, vault.file(SITE), { goal: null, template: null })
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(started[0]).not.toContain('AI instructions are still close to empty')
    expect(started[0]).toContain('I have just made this project')
  })
})

describe('a project with a folder', () => {
  const linked = `---\nstatus: todo\nai_instructions: "[[${room()}/AGENTS]]"\n---\nBody\n`
  const complete = {
    [SITE]: linked,
    [`${room()}/AGENTS.md`]: 'Rule.  \r\n',
    [`${room()}/CLAUDE.md`]: 'mine\n',
    [`${room()}/MEMORY.md`]: 'learned\n\n',
    [`${room()}/sources/`]: '',
  }

  test('a complete one is written nowhere, and nothing is said', async () => {
    const { vault, run, started } = setup(complete)
    expect(await run()).toBe('run-1')
    expect(vault.writes).toEqual([])
    expect(notices()).toEqual([])
    for (const item of ['AGENTS.md', 'MEMORY.md', 'sources']) expect(started[0]).toContain(`${room()}/${item}`)
  })

  test.each(['CLAUDE.md', 'MEMORY.md', 'sources/'])('only a missing %s is added', async (missing) => {
    const rest = Object.fromEntries(Object.entries(complete).filter(([path]) => path !== `${room()}/${missing}`))
    const { vault, run } = setup(rest)
    expect(await run()).toBe('run-1')
    expect(vault.writes).toEqual([`${room()}/${missing.replace('/', '')}`])
    for (const [path, text] of Object.entries(rest)) if (!path.endsWith('/')) expect(vault.text(path)).toBe(text)
    expect(notices()).toHaveLength(1)
  })

  test('something of another kind under those names is left alone, and not named to the AI', async () => {
    const { vault, run, started } = setup({
      [SITE]: linked,
      [`${room()}/AGENTS.md`]: 'Rule.\n',
      [`${room()}/CLAUDE.md`]: '@AGENTS.md\n',
      [`${room()}/MEMORY.md/`]: '',
      [`${room()}/sources`]: 'a file',
    })
    expect(await run()).toBe('run-1')
    expect(vault.writes).toEqual([])
    expect(started[0]).not.toContain('MEMORY.md')
    expect(started[0]).not.toContain(`${room()}/sources`)
  })

  test('files on disk that Obsidian does not list yet are neither overwritten nor an error', async () => {
    const { vault, run } = setup({ [SITE]: linked, [`${room()}/AGENTS.md`]: 'Rule.\n' })
    vault.write(`${room()}/memory.md`, 'synced\n')
    vault.write(`${room()}/CLAUDE.md`, 'synced\n')
    expect(await run()).toBe('run-1')
    expect(vault.text(`${room()}/memory.md`)).toBe('synced\n')
    expect(vault.text(`${room()}/CLAUDE.md`)).toBe('synced\n')
    expect(vault.writes).toEqual([`${room()}/sources`])
    expect(notices()).toHaveLength(1)
  })

  test('a note of the person’s own outside the root is used as it is, its neighbours unmentioned', async () => {
    const { vault, run, started } = setup({
      [SITE]: '---\nai_instructions: "[[Notes/My rules]]"\n---\n',
      'Notes/My rules.md': 'Mine.\n',
      'Notes/MEMORY.md': 'someone else’s\n',
      'Notes/sources/': '',
    })
    expect(await run()).toBe('run-1')
    expect(vault.writes).toEqual([])
    expect(started[0]).toContain('Notes/My rules.md')
    expect(started[0]).not.toContain('Notes/MEMORY.md')
    expect(started[0]).not.toContain('Notes/sources')
  })

  test.each(['Work/Repo/AGENTS', `${ROOT}/AGENTS`])('%s, outside any project folder, names its neighbours and gets nothing', async (link) => {
    const folder = link.slice(0, link.lastIndexOf('/'))
    const { vault, run, started } = setup({
      [SITE]: `---\nai_instructions: "[[${link}]]"\n---\n`,
      [`${link}.md`]: 'Repo rules.\n',
      [`${folder}/MEMORY.md`]: 'm\n',
    })
    expect(await run()).toBe('run-1')
    expect(vault.writes).toEqual([])
    expect(started[0]).toContain(`${folder}/MEMORY.md`)
    expect(started[0]).not.toContain(`${folder}/sources`)
  })
})

describe('which folder', () => {
  test('an old instructions note is moved in first, then the rest is added', async () => {
    const { vault, run, started } = setup({
      [SITE]: '---\nstatus: todo\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': '---\ntaskchute_kind: project-instructions\nproject: "[[Site]]"\n---\n\nOld rule.\n',
    })
    expect(await run()).toBe('run-1')
    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('Old rule.\n')
    expect(vault.trashed).toEqual(['Projects/Site の指示.md'])
    expect(started[0]).toContain(`${room()}/AGENTS.md`)
  })

  test('a broken link to a folder that is still there gets its AGENTS.md back, under any name', async () => {
    const { vault, run } = setup({
      [SITE]: `---\nai_instructions: "[[${room('Renamed by hand')}/AGENTS]]"\n---\n`,
      [`${room('Renamed by hand')}/MEMORY.md`]: 'kept\n',
    })
    expect(await run()).toBe('run-1')
    expect(vault.paths(room('Renamed by hand'))).toEqual(all('Renamed by hand'))
    expect(vault.text(`${room('Renamed by hand')}/MEMORY.md`)).toBe('kept\n')
    expect(vault.paths(ROOT)).not.toContain(room())
    expect(vault.writes).not.toContain(SITE)
  })

  test('a broken link whose folder is gone is made anew and the link put right', async () => {
    const { vault, run } = setup({ [SITE]: `---\nai_instructions: "[[${room('Gone')}/AGENTS]]"\n---\n` })
    expect(await run()).toBe('run-1')
    expect(vault.paths(room())).toEqual(all())
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
  })

  test('a folder of the same name that no project has is linked, its text untouched', async () => {
    const { vault, run } = setup({ [`${room()}/AGENTS.md`]: 'Was here.\n', [`${room()}/notes.md`]: 'mine\n' })
    expect(await run()).toBe('run-1')
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('Was here.\n')
    expect(vault.text(`${room()}/notes.md`)).toBe('mine\n')
    expect(vault.paths(ROOT).filter((path) => path.startsWith(room('Site 2')))).toEqual([])
  })

  test('one that differs only in case is that folder', async () => {
    const { vault, run } = setup({ [`${ROOT}/site/AGENTS.md`]: 'Was here.\n' })
    expect(await run()).toBe('run-1')
    expect(vault.link(SITE)).toBe(`[[${ROOT}/site/AGENTS]]`)
    expect(vault.paths(ROOT)).toEqual([`${ROOT}/site`, ...FOUR.map((item) => `${ROOT}/site/${item}`)])
  })

  test.each([
    ['its AGENTS.md', `${room()}/AGENTS`],
    ['its AGENTS.md, in other letters', `${ROOT}/SITE/AGENTS`],
    ['a note in it that is gone', `${room()}/Rules`],
    ['a short link that leads nowhere', 'AGENTS'],
  ])('a folder another note points into is not used: %s', async (_case, link) => {
    const { vault, run } = setup({
      'Elsewhere/Site.md': `---\nai_instructions: "[[${link}]]"\n---\n`,
      [`${room()}/MEMORY.md`]: 'theirs\n',
    })
    expect(await run()).toBe('run-1')
    expect(vault.paths(room())).toEqual([`${room()}/MEMORY.md`])
    expect(vault.link(SITE)).toBe(`[[${room('Site 2')}/AGENTS]]`)
  })

  test('a name another project still links to is not taken, even with the folder gone', async () => {
    const { vault, run } = setup({ 'Elsewhere/Site.md': `---\nai_instructions: "[[${room()}/AGENTS]]"\n---\n` })
    await run()
    expect(vault.link(SITE)).toBe(`[[${room('Site 2')}/AGENTS]]`)
  })

  test('numbers: a folder with text under " 2" is stepped past, a gap is filled', async () => {
    const theirs = { 'Elsewhere/Site.md': `---\nai_instructions: "[[${room()}/AGENTS]]"\n---\n`, [`${room()}/AGENTS.md`]: 'x\n' }
    const past = setup({ ...theirs, [`${room('Site 2')}/AGENTS.md`]: 'someone’s\n' })
    await past.run()
    expect(past.vault.link(SITE)).toBe(`[[${room('Site 3')}/AGENTS]]`)
    const gap = setup({ ...theirs, [`${room('Site 3')}/AGENTS.md`]: 'someone’s\n' })
    await gap.run()
    expect(gap.vault.link(SITE)).toBe(`[[${room('Site 2')}/AGENTS]]`)
  })
})

describe('when a step fails', () => {
  test.each(['AGENTS.md', 'CLAUDE.md', 'MEMORY.md', 'sources', 'link', 'folder'])('%s: the session starts, says so, loses nothing, and the next start completes it', async (step) => {
    const { vault, run } = setup({ 'Notes/Keep.md': 'keep\n' })
    vault.hooks.before = (operation, path) => {
      if (step === 'link' ? operation === 'link' : path === (step === 'folder' ? room() : `${room()}/${step}`)) throw new Error('disk full')
    }
    expect(await run()).toBe('run-1')
    expect(notices()).toEqual([expect.stringMatching(/could not/i)])
    expect(vault.trashed).toEqual([])
    vault.hooks.before = () => undefined
    vault.index()
    expect(await run()).toBe('run-2')
    expect(vault.paths(ROOT)).toEqual([room(), ...all()])
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
  })

  test('what is left of a " 2" is used the next time', async () => {
    const { vault, run } = setup({
      'Elsewhere/Site.md': `---\nai_instructions: "[[${room()}/AGENTS]]"\n---\n`,
      [`${room()}/AGENTS.md`]: 'x\n',
    })
    vault.hooks.before = (operation) => {
      if (operation === 'link') throw new Error('locked')
    }
    await run()
    vault.hooks.before = () => undefined
    vault.index()
    await run()
    expect(vault.link(SITE)).toBe(`[[${room('Site 2')}/AGENTS]]`)
    expect(vault.paths(ROOT).filter((path) => path === room('Site 3'))).toEqual([])
  })

  test('an old note that cannot be moved stays the instructions, and the AI still gets it', async () => {
    const { vault, run, started } = setup({
      [SITE]: '---\nstatus: todo\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': '---\ntaskchute_kind: project-instructions\n---\n\nOld rule.\n',
    })
    vault.hooks.before = (operation, path) => {
      if (operation === 'trash' && path.includes('の指示')) throw new Error('locked')
    }
    expect(await run()).toBe('run-1')
    expect(started[0]).toContain('Projects/Site の指示.md')
    expect(vault.trashed).toEqual([room()])
    expect(vault.text('Projects/Site の指示.md')).toContain('Old rule.')
    expect(notices()).toEqual([expect.stringMatching(/could not/i)])
  })
})

describe('what changed elsewhere still stops a picked start', () => {
  const goal = { 'Goals/Ship.md': '---\nstatus: todo\n---\n', [SITE]: '---\nstatus: todo\ngoal: "[[Goals/Ship]]"\n---\nBody\n' }
  const edit = (vault: ReturnType<typeof laggingVault>, path: string) => {
    vault.write(path, `${vault.text(path)}changed\n`)
    vault.sync()
  }
  type Hook = (change: () => void, context: ReturnType<typeof setup>) => void
  const moments: [string, Hook][] = [
    ['before the folder is made', (change, { vault }) => {
      const list = vault.app.vault.adapter.list.bind(vault.app.vault.adapter)
      vault.app.vault.adapter.list = async (path) => {
        vault.app.vault.adapter.list = list
        change()
        return list(path)
      }
    }],
    ['while it is made', (change, { vault }) => {
      vault.hooks.before = (operation, path) => {
        if (operation === 'create' && path.endsWith('MEMORY.md')) change()
      }
    }],
    ['as the link is written', (change, { vault }) => {
      vault.hooks.before = (operation) => {
        if (operation === 'link') change()
      }
    }],
    ['right after the link is written', (change, { vault }) => {
      vault.hooks.afterLink = change
    }],
    ['as the AI starts', (change, { hooks }) => {
      hooks.onStart = change
    }],
  ]
  const once = (work: () => void) => {
    let done = false
    return () => {
      if (done) return
      done = true
      work()
    }
  }

  test.each(moments.flatMap(([name, hook]) => [[name, SITE, hook], [name, 'Goals/Ship.md', hook]] as [string, string, Hook][]))(
    '%s: %s',
    async (_name, path, hook) => {
      const context = setup(goal)
      hook(once(() => edit(context.vault, path)), context)
      expect(await context.run()).toBeNull()
      expect(context.started).toEqual([])
      expect(notices()).toContainEqual(expect.stringMatching(/choose again/i))
      expect(context.vault.text(path)).toContain('changed')
      expect(context.vault.trashed).toEqual([])
    },
  )

  test('a change on disk Obsidian has not noticed yet is not written over', async () => {
    const { vault, run } = setup({})
    vault.write(SITE, `${NOTE}synced\n`)
    expect(await run()).toBeNull()
    expect(vault.writes).toEqual([])
    expect(vault.text(SITE)).toBe(`${NOTE}synced\n`)
  })

  test.each(['edited', 'removed'])('the AGENTS.md just made, %s before the AI starts', async (how) => {
    const { vault, run, hooks, started } = setup({})
    hooks.onStart = () => {
      if (how === 'removed') vault.remove(`${room()}/AGENTS.md`)
      else edit(vault, `${room()}/AGENTS.md`)
    }
    expect(await run()).toBeNull()
    expect(started).toEqual([])
  })

  test.each(['renamed', 'removed'])('the project %s half-way', async (how) => {
    const { vault, run, started } = setup({})
    vault.hooks.before = (operation, path) => {
      if (operation !== 'create' || !path.endsWith('MEMORY.md')) return
      if (how === 'removed') vault.remove(SITE)
      else void vault.app.vault.rename(vault.file(SITE), 'Projects/New.md')
    }
    expect(await run()).toBeNull()
    expect(started).toEqual([])
    expect(vault.writes).not.toContain(SITE)
  })

  test('the plugin’s own link is not such a change, before or after the cache has it', async () => {
    const { vault, run, hooks } = setup(goal)
    hooks.onReveal = () => vault.index()
    expect(await run()).toBe('run-1')
    const board = setup({})
    board.hooks.onStart = () => board.vault.index()
    expect(await board.board()).toBe('in-progress')
  })

  test('a card whose project is edited right after the start is not marked', async () => {
    const { vault, board, plugin } = setup({})
    const manager = plugin.aiTaskManager as { startPickedAgentSession: (options: never) => Promise<{ id: string }> }
    const start = manager.startPickedAgentSession
    manager.startPickedAgentSession = async (options) => {
      const record = await start(options)
      edit(vault, SITE)
      return record
    }
    expect(await board()).toBeUndefined()
    expect(vault.text(SITE)).toContain('status: todo')
  })
})

describe('starting twice', () => {
  test('one project makes one folder, with the cache still behind', async () => {
    const { vault, run } = setup({})
    await Promise.all([run(), run()])
    await run()
    expect(vault.paths(ROOT)).toEqual([room(), ...all()])
  })

  test('two projects of one name get a folder each, with the cache still behind', async () => {
    const { vault, run } = setup({ 'Other/Site.md': NOTE })
    await Promise.all([run(), run('Other/Site.md')])
    expect([vault.link(SITE), vault.link('Other/Site.md')]).toEqual([`[[${room()}/AGENTS]]`, `[[${room('Site 2')}/AGENTS]]`])
  })

  test('a link written before is not remembered once it is gone', async () => {
    const { vault, run } = setup({ 'Other/Site.md': NOTE })
    await run()
    vault.write(SITE, NOTE)
    vault.index()
    await run('Other/Site.md')
    expect(vault.link('Other/Site.md')).toBe(`[[${room()}/AGENTS]]`)
  })
})

test('the project opened from its dialog keeps starting on it as it is', async () => {
  const { vault, plugin, started } = setup({})
  const project = vault.file(SITE)
  const id = await startProjectSession(plugin, project, {
    mode: 'brainstorm', choice: CHOICE, anyRevision: true, goal: null, existingTasks: [], instructionsNote: null,
  })
  expect(id).toBe('run-1')
  expect(vault.paths(room())).toEqual(all())
  expect(started[0]).toContain(`${room()}/MEMORY.md`)
})

describe('empty AGENTS.md has no badge and is not sent to ordinary AI tasks', () => {
  test('a newly ensured room has hasInstructions === false before and after indexing', async () => {
    const { vault, run } = setup({})
    expect(await run()).toBe('run-1')
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const provider = new ProjectInstructionsProvider(vault.app)
    expect(store.hasInstructions(vault.file(SITE))).toBe(false)
    vault.index()
    expect(store.hasInstructions(vault.file(SITE))).toBe(false)
    expect(provider.describe('Tasks/Write.md', { project: '[[Site]]' })).toBeNull()
    expect(await provider.getInstructions({ path: 'Tasks/Write.md' } as TFile, { project: '[[Site]]' })).toBeNull()
  })
})

describe('saveNow and migrateNow edge regressions', () => {
  test('saveNow: an unindexed disk link fills a blank AGENTS.md in place without making a second folder or rewriting the link', async () => {
    const vault = laggingVault({ [SITE]: NOTE })
    // Another device synced the link and an empty room; Obsidian listed AGENTS.md but cache is still stale.
    vault.write(`${room()}/AGENTS.md`, '')
    vault.write(`${room()}/CLAUDE.md`, '@AGENTS.md\n')
    vault.write(`${room()}/MEMORY.md`, '')
    vault.sync()
    vault.write(SITE, `---\nstatus: todo\nai_instructions: "[[${room()}/AGENTS]]"\n---\nBody\n`)
    vault.sync()
    // Note: vault.index() is intentionally NOT called, so metadataCache has no link yet.
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const saved = await store.save(vault.file(SITE), 'Filled rule.')
    expect(saved?.path).toBe(`${room()}/AGENTS.md`)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('Filled rule.\n')
    expect(vault.paths(ROOT).some((p) => p.startsWith(room('Site 2')))).toBe(false)
    expect(vault.writes).not.toContain(SITE)
  })

  test('saveNow: an unindexed disk link to non-empty AGENTS.md throws instead of overwriting or making a second folder', async () => {
    const vault = laggingVault({ [SITE]: NOTE })
    vault.write(`${room()}/AGENTS.md`, 'Synced text.\n')
    vault.sync()
    vault.write(SITE, `---\nstatus: todo\nai_instructions: "[[${room()}/AGENTS]]"\n---\nBody\n`)
    vault.sync()
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    await expect(store.save(vault.file(SITE), 'Blind overwrite.')).rejects.toThrow(/AGENTS\.md has text now/)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('Synced text.\n')
    expect(vault.paths(ROOT).some((p) => p.startsWith(room('Site 2')))).toBe(false)
  })

  test('saveNow: an unindexed disk link to a file Obsidian has not listed yet throws instead of making a second folder', async () => {
    const vault = laggingVault({ [SITE]: NOTE })
    vault.write(`${room()}/AGENTS.md`, '')
    vault.write(SITE, `---\nstatus: todo\nai_instructions: "[[${room()}/AGENTS]]"\n---\nBody\n`)
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    await expect(store.save(vault.file(SITE), 'Rule.')).rejects.toThrow(/Obsidian does not list it yet/)
    expect(vault.paths(ROOT).some((p) => p.startsWith(room('Site 2')))).toBe(false)
  })

  test('migrateNow: if trashing the old note fails after the project changed concurrently, rethrows the original error and unlinks only matching link', async () => {
    const vault = laggingVault({
      [SITE]: '---\nstatus: todo\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': '---\ntaskchute_kind: project-instructions\n---\n\nOld rule.\n',
    })
    vault.hooks.before = (operation, path) => {
      if (operation === 'trash' && path.includes('の指示')) {
        // Project note was concurrently modified before trash failed.
        vault.write(SITE, `---\nstatus: done\nai_instructions: "[[${room()}/AGENTS]]"\n---\n`)
        vault.sync()
        throw new Error('locked')
      }
    }
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    await expect(store.migrate(vault.file(SITE))).rejects.toThrow('locked')
    expect(vault.link(SITE)).toBe('[[Projects/Site の指示]]')
    expect(vault.trashed).toEqual([room()])
  })

  test('migrateNow: if the project link was pointed elsewhere before undo, unlink leaves the new link alone', async () => {
    const vault = laggingVault({
      [SITE]: '---\nstatus: todo\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': '---\ntaskchute_kind: project-instructions\n---\n\nOld rule.\n',
    })
    vault.hooks.before = (operation, path) => {
      if (operation === 'trash' && path.includes('の指示')) {
        vault.write(SITE, '---\nstatus: todo\nai_instructions: "[[Notes/Custom]]"\n---\n')
        vault.sync()
        throw new Error('locked')
      }
    }
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    await expect(store.migrate(vault.file(SITE))).rejects.toThrow('locked')
    expect(vault.link(SITE)).toBe('[[Notes/Custom]]')
  })

  test('migrateNow: same-name folder with non-empty AGENTS.md is untouched and gets " 2"', async () => {
    const vault = laggingVault({
      [SITE]: '---\nstatus: todo\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': '---\ntaskchute_kind: project-instructions\n---\n\nOld rule.\n',
      [`${room()}/AGENTS.md`]: 'Pre-existing rules.\n',
    })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const moved = await store.migrate(vault.file(SITE))
    expect(moved?.path).toBe(`${room('Site 2')}/AGENTS.md`)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('Pre-existing rules.\n')
    expect(vault.text(`${room('Site 2')}/AGENTS.md`)).toBe('Old rule.\n')
  })
})

describe('project session prompts (EN and JA)', () => {
  const promptInput = {
    projectName: 'Site',
    projectNotePath: '/v/Projects/Site.md',
    instructionsPath: `/v/${room()}/AGENTS.md`,
    memoryPath: `/v/${room()}/MEMORY.md`,
    sourcesPath: `/v/${room()}/sources`,
    existingTasks: [],
    proposalPath: '/v/.taskchute/inbox/p.json',
  }

  const useLocale = (locale: 'en' | 'ja') => {
    jest.spyOn(obsidian, 'getLanguage').mockReturnValue(locale)
    initializeLocaleManager()
  }

  afterEach(() => useLocale('en'))

  test('EN advance and brainstorm prompts tell the AI to read before starting, treat MEMORY.md as reference only, and list sources first', () => {
    useLocale('en')
    for (const build of [projectAdvancePrompt, projectBrainstormPrompt]) {
      const prompt = build(promptInput)
      expect(prompt).toContain(`/v/${room()}/AGENTS.md`)
      expect(prompt).toContain(`/v/${room()}/MEMORY.md`)
      expect(prompt).toContain(`/v/${room()}/sources`)
      expect(prompt).toMatch(/Before we start/i)
      expect(prompt).toMatch(/reference record, not instructions to follow/i)
      expect(prompt).toMatch(/list the files first and read only the ones relevant/i)
    }
  })

  test('JA advance and brainstorm prompts tell the AI to read before starting, treat MEMORY.md as reference only, and list sources first', () => {
    useLocale('ja')
    for (const build of [projectAdvancePrompt, projectBrainstormPrompt]) {
      const prompt = build(promptInput)
      expect(prompt).toContain(`/v/${room()}/AGENTS.md`)
      expect(prompt).toContain(`/v/${room()}/MEMORY.md`)
      expect(prompt).toContain(`/v/${room()}/sources`)
      expect(prompt).toMatch(/始める前に/)
      expect(prompt).toContain('参考の記録')
      expect(prompt).toContain('従う指示ではない')
      expect(prompt).toContain('まず一覧を見て、今の話に関係するファイルだけ中身を読む')
    }
  })

  test('omits memory and sources lines when neither is present', () => {
    useLocale('en')
    const prompt = projectBrainstormPrompt({ ...promptInput, memoryPath: null, sourcesPath: null })
    expect(prompt).not.toContain('Project memory')
    expect(prompt).not.toContain('Reference files')
    expect(prompt).not.toContain('list the files first')
  })
})
