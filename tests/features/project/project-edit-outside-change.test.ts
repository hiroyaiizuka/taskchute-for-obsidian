/**
 * LEV-734: a sync, an AI or another app changes a project's AGENTS.md while its
 * "Edit" dialog is open. "Save" keeps that change and what was typed: it leaves
 * the file alone when the instructions were not edited, and saves nothing at
 * all when both sides changed them. A link that Obsidian rewrites after one of
 * the dialog's own renames is not someone's change (LEV-523).
 */
import { Notice } from 'obsidian'
import { openProjectInstructionsEditor } from '@/features/project/instructions/openProjectInstructionsEditor'
import { saveProjectGoal } from '@/features/project/instructions/projectGoalField'
import { startProjectSession } from '@/features/goal/goalSession'
import { aiRow } from '@tests/support/obsidianMenu'
import { laggingVault } from './instructions/laggingVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
  Menu: jest.requireActual('@tests/support/obsidianMenu').FakeMenu,
}))
jest.mock('@/features/ai-task/services/detectAgentCli', () => ({
  createAgentCliDetector: () => ({ detect: async () => true }),
}))
jest.mock('@/features/goal/goalSession', () => ({
  ...jest.requireActual('@/features/goal/goalSession'),
  startProjectSession: jest.fn(async () => 'run-1'),
}))
jest.mock('@/features/project/instructions/projectGoalField', () => {
  const actual = jest.requireActual('@/features/project/instructions/projectGoalField')
  return { ...actual, saveProjectGoal: jest.fn(actual.saveProjectGoal) }
})
jest.mock('@/features/goal/createWithAi', () => ({
  ...jest.requireActual('@/features/goal/createWithAi'),
  offersCreateWithAi: () => true,
  projectSessionUnavailableReason: () => null,
}))

const ROOT = 'TaskChute/AI/Projects'
const PROJECT = 'Projects/Site.md'
const TASK = 'Tasks/Draft.md'
const AGENTS = `${ROOT}/Site/AGENTS.md`
const OTHER_AGENTS = `${ROOT}/Other/AGENTS.md`
const OLD_NOTE = 'Projects/Site AI instructions.md'
const linkedTo = (path: string) => `---\nstatus: todo\nai_instructions: "[[${path.replace(/\.md$/, '')}]]"\n---\nBody\n`
const NOT_LINKED = '---\nstatus: todo\n---\nBody\n'
const FIRST = 'Rule one.\n'
const OUTSIDE = 'Rule one.\nRule two, written elsewhere.\n'
const CHANGED = 'AGENTS.md was changed outside this dialog'

const flush = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}
const notices = () => (Notice as unknown as jest.Mock).mock.calls.map((call) => String(call[0]))

async function openEdit(initial: Record<string, string> = {}, prepare: (vault: ReturnType<typeof laggingVault>) => void = () => undefined) {
  const vault = laggingVault({
    [PROJECT]: linkedTo(AGENTS), [AGENTS]: FIRST, [TASK]: '---\nproject: "[[Site]]"\n---\nTask body\n', ...initial,
  })
  const plugin = {
    app: vault.app,
    settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['antigravity'] },
    manifest: { id: 'taskchute-plus' },
    pathManager: {
      getAiProjectsPath: () => ROOT,
      getTaskFolderPath: () => 'Tasks',
      getProjectFolderPath: () => 'Projects',
      getAiLogsPath: () => '',
      getAiLogsMonthPath: () => '',
    },
    licenseManager: { isActive: () => true },
    aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), startPickedAgentSession: jest.fn() },
  }
  prepare(vault)
  await openProjectInstructionsEditor(plugin as never, vault.file(PROJECT))
  const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(`.project-edit-modal ${selector}`)
  return {
    vault,
    instructions: () => find<HTMLTextAreaElement>('.project-instructions-input'),
    hint: () => find('.project-instructions-hint')?.textContent,
    write: (text: string) => { find<HTMLTextAreaElement>('.project-instructions-input')!.value = text },
    rename: (name: string) => { find<HTMLInputElement>('.project-edit-title')!.value = name },
    renameTask: (name: string) => { find<HTMLInputElement>('.project-edit-tasks__name')!.value = name },
    /** Another program writes the file, and Obsidian has read it again. */
    changeOutside: (path: string, text: string) => {
      vault.write(path, text)
      vault.index()
    },
    save: async () => {
      find<HTMLButtonElement>('.modal-button-container .create')!.click()
      await flush()
    },
    brainstorm: async () => {
      find<HTMLButtonElement>('.project-edit-ai')!.click()
      await flush()
      aiRow('antigravity').click()
      await flush()
    },
    isOpen: () => document.querySelector('.project-edit-modal') !== null,
  }
}

type Edit = Awaited<ReturnType<typeof openEdit>>

beforeEach(() => {
  document.body.replaceChildren()
  ;(Notice as unknown as jest.Mock).mockClear()
  ;(startProjectSession as jest.Mock).mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  document.body.replaceChildren()
  jest.restoreAllMocks()
})

describe('the instructions were edited in the dialog, and AGENTS.md changed since it opened', () => {
  test.each(['save', 'brainstorm'] as const)('%s saves nothing, says so, and keeps what was typed', async (how) => {
    const edit = await openEdit()
    edit.changeOutside(AGENTS, OUTSIDE)
    edit.write('Rule one, clearer.')
    edit.rename('Shop')
    edit.renameTask('Script')
    await edit[how]()

    expect(edit.vault.writes).toEqual([])
    expect(edit.vault.text(AGENTS)).toBe(OUTSIDE)
    expect(edit.vault.text(PROJECT)).toBe(linkedTo(AGENTS))
    expect(edit.vault.text(TASK)).not.toBeNull()
    expect(startProjectSession).not.toHaveBeenCalled()
    expect(edit.isOpen()).toBe(true)
    expect(edit.instructions()!.value).toBe('Rule one, clearer.')
    expect(notices()).toEqual([expect.stringContaining(CHANGED)])

    // Pressed again, it still does not write over the change.
    await edit.save()
    expect(edit.vault.text(AGENTS)).toBe(OUTSIDE)
    expect(edit.isOpen()).toBe(true)
  })

  test('a change that lands just before the write is kept', async () => {
    const edit = await openEdit()
    edit.write('Rule one, clearer.')
    edit.vault.hooks.before = (operation, path) => {
      if (operation === 'process' && path === AGENTS) edit.vault.write(AGENTS, OUTSIDE)
    }
    await edit.save()
    expect(edit.vault.text(AGENTS)).toBe(OUTSIDE)
    expect(edit.isOpen()).toBe(true)
  })

  test('the project now points at another AGENTS.md: neither file is written', async () => {
    const edit = await openEdit({ [OTHER_AGENTS]: 'Other rules.\n' })
    edit.changeOutside(PROJECT, linkedTo(OTHER_AGENTS))
    edit.write('Rule one, clearer.')
    await edit.save()
    expect([edit.vault.text(AGENTS), edit.vault.text(OTHER_AGENTS)]).toEqual([FIRST, 'Other rules.\n'])
    expect(edit.isOpen()).toBe(true)
    expect(notices()).toEqual([expect.stringContaining(CHANGED)])
  })

  test('AGENTS.md was deleted: no new one is made', async () => {
    const edit = await openEdit()
    edit.vault.remove(`${ROOT}/Site`)
    edit.changeOutside(PROJECT, NOT_LINKED)
    edit.write('Rule one, clearer.')
    await edit.save()
    expect(edit.vault.writes).toEqual([])
    expect(edit.isOpen()).toBe(true)
    expect(notices()).toEqual([expect.stringContaining(CHANGED)])
  })

  test.each([true, false])('instructions of another device arrive in a project that had none (indexed: %s)', async (indexed) => {
    const edit = await openEdit({ [PROJECT]: NOT_LINKED, [AGENTS]: '' })
    edit.vault.write(AGENTS, FIRST)
    edit.vault.write(PROJECT, linkedTo(AGENTS))
    edit.vault.sync()
    if (indexed) edit.vault.index()
    edit.write('Mine.')
    await edit.save()
    expect(edit.vault.text(AGENTS)).toBe(FIRST)
    expect(edit.isOpen()).toBe(true)
    expect(notices()).toEqual([expect.stringContaining(CHANGED)])
  })

  test('an old instructions note stays where it is, with its change', async () => {
    const old = (text: string) => `---\ntaskchute_kind: project-instructions\nproject: "[[Site]]"\n---\n\n${text}`
    const edit = await openEdit({ [PROJECT]: linkedTo(OLD_NOTE), [OLD_NOTE]: old(FIRST) })
    edit.changeOutside(OLD_NOTE, old(OUTSIDE))
    edit.write('Rule one, clearer.')
    await edit.save()
    expect(edit.vault.text(OLD_NOTE)).toBe(old(OUTSIDE))
    expect(edit.vault.writes).toEqual([])
    expect(edit.isOpen()).toBe(true)
    expect(notices()).toEqual([expect.stringContaining(CHANGED)])
  })
})

describe('the instructions were not edited', () => {
  test.each([
    ['nothing was changed', undefined, 'Site'],
    ['only the name was changed', 'Shop', 'Shop'],
  ])('Save when %s keeps the change from elsewhere', async (_what, name, folder) => {
    const edit = await openEdit()
    edit.changeOutside(AGENTS, OUTSIDE)
    if (name) edit.rename(name)
    await edit.save()
    expect(edit.isOpen()).toBe(false)
    expect(edit.vault.text(`${ROOT}/${folder}/AGENTS.md`)).toBe(OUTSIDE)
    expect(notices()).toEqual(['Saved.'])
  })

  test('AGENTS.md keeps its line endings and blank lines, byte for byte', async () => {
    const raw = 'Rule one.  \r\nRule two.\r\n\r\n'
    const edit = await openEdit({ [AGENTS]: raw })
    edit.renameTask('Script')
    await edit.save()
    expect(edit.vault.text(AGENTS)).toBe(raw)
    expect(edit.vault.text('Tasks/Script.md')).not.toBeNull()
  })

  test('the project now points at another AGENTS.md: neither file is written', async () => {
    const edit = await openEdit({ [OTHER_AGENTS]: 'Other rules.\n' })
    edit.changeOutside(PROJECT, linkedTo(OTHER_AGENTS))
    await edit.save()
    expect([edit.vault.text(AGENTS), edit.vault.text(OTHER_AGENTS)]).toEqual([FIRST, 'Other rules.\n'])
    expect(edit.isOpen()).toBe(false)
  })

  // Another device linked the project and wrote its instructions: a sync brings both.
  test.each([
    ['arrived but were not indexed yet when the dialog opened', true],
    ['arrive while the dialog is open', false],
  ])('instructions of another device that %s are kept', async (_what, isThere) => {
    const arrive = (vault: Edit['vault']) => {
      vault.write(AGENTS, FIRST)
      vault.write(PROJECT, linkedTo(AGENTS))
      vault.sync()
    }
    const edit = await openEdit({ [PROJECT]: NOT_LINKED, [AGENTS]: '' }, (vault) => { if (isThere) arrive(vault) })
    expect(edit.instructions()!.value).toBe('')
    if (!isThere) arrive(edit.vault)
    edit.vault.index()
    edit.rename('Shop')
    await edit.save()
    expect(edit.vault.text(`${ROOT}/Shop/AGENTS.md`)).toBe(FIRST)
  })

  test('an old instructions note still moves into the AI room, with its change', async () => {
    const old = (text: string) => `---\ntaskchute_kind: project-instructions\n---\n\n${text}`
    const edit = await openEdit({ [PROJECT]: linkedTo(OLD_NOTE), [OLD_NOTE]: old(FIRST), [AGENTS]: '' })
    edit.changeOutside(OLD_NOTE, old(OUTSIDE))
    await edit.save()
    expect(edit.vault.text(OLD_NOTE)).toBeNull()
    expect(edit.vault.text(AGENTS)).toBe(OUTSIDE)
  })
})

describe('what does not count as a change from elsewhere', () => {
  test.each([
    ['line endings', 'Rule one.\r\nRule two.\r\n', 'Rule three.\n'],
    ['blank lines at the end', 'Rule one.\nRule two.\n\n\n', 'Rule three.\n'],
    ['properties', '---\ntags: [ai]\n---\n\nRule one.\nRule two.\n', '---\ntags: [ai]\n---\n\nRule three.\n'],
  ])('only its %s differ: what was typed is saved', async (_what, now, saved) => {
    const edit = await openEdit({ [AGENTS]: 'Rule one.\nRule two.\n' })
    edit.changeOutside(AGENTS, now)
    edit.write('Rule three.')
    await edit.save()
    expect(edit.vault.text(AGENTS)).toBe(saved)
    expect(edit.isOpen()).toBe(false)
  })

  test('an old instructions note moves into the AI room with what was typed', async () => {
    const edit = await openEdit({
      [PROJECT]: linkedTo(OLD_NOTE), [AGENTS]: '',
      [OLD_NOTE]: '---\ntaskchute_kind: project-instructions\n---\n\nRule one.\r\nRule two.\r\n',
    })
    edit.write('Rule three.')
    await edit.save()
    expect(edit.vault.text(AGENTS)).toBe('Rule three.\n')
    expect(edit.vault.text(OLD_NOTE)).toBeNull()
    expect(edit.isOpen()).toBe(false)
  })

  test.each([
    ['what was typed is saved', 'Rule three.', 'Rule three.\n'],
    ['the instructions are emptied', '', ''],
  ])('the project was written a moment ago and Obsidian has not read it back: %s', async (_what, typed, saved) => {
    const edit = await openEdit()
    const { metadataCache } = edit.vault.app
    const read = metadataCache.getFileCache.bind(metadataCache)
    jest.spyOn(metadataCache, 'getFileCache').mockImplementation((file) => (file.path === PROJECT ? null : read(file)))
    edit.write(typed)
    await edit.save()
    expect(edit.vault.text(AGENTS)).toBe(saved)
    expect(edit.isOpen()).toBe(false)
  })
})

// Between two `---` lines at the top of a file is where its properties go, but the text can start like that too.
describe('the instructions start with a part between two --- lines', () => {
  const TEXT = '---\nIntro\n---\nRules'
  const TYPED = '---\nIntro\n---\nRules, clearer'
  const PROPERTIES = '---\ntags: [ai]\n---\n\n'
  const OLD_PROPERTIES = '---\ntaskchute_kind: project-instructions\n---\n\n'

  test.each([
    ['under properties', `${PROPERTIES}${TEXT}\n`, `${PROPERTIES}${TYPED}\n`],
    ['under a blank line, without properties', `\n${TEXT}\n`, `${TYPED}\n`],
  ])('%s: what was typed is saved', async (_where, now, saved) => {
    const edit = await openEdit({ [AGENTS]: now })
    expect(edit.instructions()!.value).toBe(TEXT)
    edit.write(TYPED)
    await edit.save()
    expect(edit.isOpen()).toBe(false)
    expect(edit.vault.text(AGENTS)).toBe(saved)
  })

  test('in an old instructions note: it moves into the AI room with what was typed', async () => {
    const edit = await openEdit({ [PROJECT]: linkedTo(OLD_NOTE), [OLD_NOTE]: `${OLD_PROPERTIES}${TEXT}\n`, [AGENTS]: '' })
    expect(edit.instructions()!.value).toBe(TEXT)
    edit.write(TYPED)
    await edit.save()
    expect(edit.isOpen()).toBe(false)
    expect(edit.vault.text(AGENTS)).toBe(`${TYPED}\n`)
    expect(edit.vault.text(OLD_NOTE)).toBeNull()
  })

  test.each([
    ['in AGENTS.md', AGENTS, PROPERTIES],
    ['in an old instructions note', OLD_NOTE, OLD_PROPERTIES],
  ])('only that part is taken out elsewhere, %s: Save stops', async (_where, path, properties) => {
    const edit = await openEdit({ [PROJECT]: linkedTo(path), [path]: `${properties}${TEXT}\n` })
    edit.changeOutside(path, `${properties}Rules\n`)
    edit.write(TYPED)
    await edit.save()
    expect(edit.isOpen()).toBe(true)
    expect(edit.vault.text(path)).toBe(`${properties}Rules\n`)
    expect(notices()).toEqual([expect.stringContaining(CHANGED)])
  })

  /** The instructions are saved, then renaming the project fails once. */
  async function halfSaved(properties: string) {
    const edit = await openEdit({ [AGENTS]: `${properties}Rule one.\n` })
    jest.spyOn(edit.vault.app.fileManager, 'renameFile').mockRejectedValueOnce(new Error('disk busy'))
    edit.write(TEXT)
    edit.rename('Shop')
    await edit.save()
    expect(edit.isOpen()).toBe(true)
    expect(edit.vault.text(AGENTS)).toBe(`${properties}${TEXT}\n`)
    return edit
  }

  test.each([
    ['with properties, with nothing more typed', PROPERTIES, TEXT],
    ['with properties, with more typed', PROPERTIES, TYPED],
    ['without properties, with nothing more typed', '', TEXT],
    ['without properties, with more typed', '', TYPED],
  ])('Save again after a save that stopped halfway, %s', async (_what, properties, typed) => {
    const edit = await halfSaved(properties)
    edit.write(typed)
    await edit.save()
    expect(edit.isOpen()).toBe(false)
    expect(edit.vault.text(`${ROOT}/Shop/AGENTS.md`)).toBe(`${properties}${typed}\n`)
  })

  test.each([['with properties', PROPERTIES], ['without properties', '']])(
    'Save again still stops when only that part was taken out in between, %s', async (_what, properties) => {
      const edit = await halfSaved(properties)
      edit.changeOutside(AGENTS, `${properties}Rules\n`)
      edit.write(TYPED)
      await edit.save()
      expect(edit.isOpen()).toBe(true)
      expect(edit.vault.text(AGENTS)).toBe(`${properties}Rules\n`)
    },
  )
})

describe('Save again after a save that stopped halfway', () => {
  const links: [what: string, was: string, now: string][] = [
    ['a wikilink', 'See [[Draft]] first.', 'See [[Script]] first.'],
    ['a wikilink with other text', '- [ ] [[Tasks/Draft|the draft]] (soon)', '- [ ] [[Tasks/Script|the draft]] (soon)'],
    ['a Markdown link', 'See [Draft](Tasks/Draft.md) (soon).', 'See [Script](<Tasks/Script (2).md>) (soon).'],
  ]
  const SHOP_AGENTS = `${ROOT}/Shop/AGENTS.md`

  /** The task is renamed and Obsidian follows the link to it, then renaming the project fails. */
  async function halfSaved(was: string, now: string) {
    const edit = await openEdit({ [AGENTS]: `${was}\nRule one.\n` })
    const { fileManager } = edit.vault.app
    const renameFile = fileManager.renameFile.bind(fileManager)
    let isBusy = true
    jest.spyOn(fileManager, 'renameFile').mockImplementation(async (file, target) => {
      if (file.path === PROJECT && isBusy) throw new Error('disk busy')
      await renameFile(file, target)
      if (target === 'Tasks/Script.md') edit.vault.write(AGENTS, edit.vault.text(AGENTS)!.replace(was, now))
    })
    edit.write(`${was}\nRule two.`)
    edit.renameTask('Script')
    edit.rename('Shop')
    await edit.save()
    expect(edit.isOpen()).toBe(true)
    expect(edit.vault.text(AGENTS)).toBe(`${now}\nRule two.\n`)
    expect(notices()).toEqual(['Could not rename the project.'])
    isBusy = false
    return edit
  }

  test.each(links)('with nothing more typed, the link Obsidian rewrote stays: %s', async (_what, was, now) => {
    const edit = await halfSaved(was, now)
    await edit.save()
    expect(edit.isOpen()).toBe(false)
    expect(edit.vault.text(SHOP_AGENTS)).toBe(`${now}\nRule two.\n`)
  })

  test.each(links)('with more typed, the link Obsidian rewrote does not stop it: %s', async (_what, was, now) => {
    const edit = await halfSaved(was, now)
    edit.write(`${now}\nRule three.`)
    await edit.save()
    expect(edit.isOpen()).toBe(false)
    expect(edit.vault.text(SHOP_AGENTS)).toBe(`${now}\nRule three.\n`)
  })

  test('stopped before anything was renamed, a link changed elsewhere still stops it', async () => {
    const edit = await openEdit({ [AGENTS]: 'See [[Draft]] first.\n' })
    ;(saveProjectGoal as jest.Mock).mockRejectedValueOnce(new Error('disk busy'))
    edit.write('See [[Draft]] first.\nRule two.')
    edit.renameTask('Script')
    await edit.save()
    expect(edit.isOpen()).toBe(true)
    expect(edit.vault.text(TASK)).not.toBeNull()
    const changed = 'See [[Other]] first.\nRule two.\n'
    edit.changeOutside(AGENTS, changed)
    edit.write('See [[Draft]] first.\nRule three.')
    await edit.save()
    expect(edit.isOpen()).toBe(true)
    expect(edit.vault.text(AGENTS)).toBe(changed)
    expect(notices().slice(-1)).toEqual([expect.stringContaining(CHANGED)])
  })

  test('with more typed, a change from elsewhere still stops it', async () => {
    const [, was, now] = links[0]
    const edit = await halfSaved(was, now)
    const changed = `${now}\nRule two.\nWritten elsewhere.\n`
    edit.changeOutside(AGENTS, changed)
    edit.write('Rule three.')
    await edit.save()
    expect(edit.isOpen()).toBe(true)
    expect(edit.vault.text(AGENTS)).toBe(changed)
    expect(notices().slice(-1)).toEqual([expect.stringContaining(CHANGED)])
  })
})

describe('the instructions could not be read when the dialog opened', () => {
  const failRead = (vault: Edit['vault']) => {
    jest.spyOn(vault.app.vault, 'cachedRead').mockRejectedValueOnce(new Error('EACCES: permission denied'))
  }

  test('the dialog says so and shows no field, unlike a project with no instructions yet', async () => {
    const edit = await openEdit({}, failRead)
    expect(edit.instructions()).toBeNull()
    expect(edit.hint()).toContain('Could not read the AI instructions')
    document.body.replaceChildren()
    const none = await openEdit({ [PROJECT]: NOT_LINKED, [AGENTS]: '' })
    expect(none.instructions()!.value).toBe('')
    expect(none.hint()).toBeUndefined()
  })

  test('Save renames the project and keeps AGENTS.md', async () => {
    const edit = await openEdit({}, failRead)
    edit.rename('Shop')
    await edit.save()
    expect(edit.isOpen()).toBe(false)
    expect(edit.vault.text(`${ROOT}/Shop/AGENTS.md`)).toBe(FIRST)
  })

  test('a folder with the same name that could not be read is neither linked nor written', async () => {
    const edit = await openEdit({ [PROJECT]: NOT_LINKED }, (vault) => {
      const { adapter } = vault.app.vault
      const read = adapter.read.bind(adapter)
      jest.spyOn(adapter, 'read').mockImplementation(async (path) => {
        if (path === AGENTS) throw new Error('EACCES: permission denied')
        return read(path)
      })
    })
    expect(edit.hint()).toContain('Could not read the AI instructions')
    await edit.save()
    expect(edit.vault.writes).toEqual([])
    expect(edit.vault.text(AGENTS)).toBe(FIRST)
  })
})
