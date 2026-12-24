/**
 * Reproduction only (branch ci/lev-repro-428map, not for a release): what the
 * project's Edit dialog does to a linked AGENTS.md that something else changed
 * while it was open, or that could not be read when it opened.
 *
 * Tests named "control" are what already works. The others say what a person
 * would expect, so a red one is a reproduction. Runs on 3.1.13 as it is.
 */
import { Notice } from 'obsidian'
import { openProjectInstructionsEditor } from '@/features/project/instructions/openProjectInstructionsEditor'
import { laggingVault } from './laggingVault'

jest.mock('obsidian', () => ({ ...jest.requireActual('obsidian'), FileSystemAdapter: class {} }))
jest.mock('@/features/goal/createWithAi', () => ({
  ...jest.requireActual('@/features/goal/createWithAi'),
  offersCreateWithAi: () => false,
}))

const ROOT = 'TaskChute/AI/Projects'
const PROJECT = 'Projects/Site.md'
const AGENTS = `${ROOT}/Site/AGENTS.md`
const LINKED = `---\nstatus: todo\nai_instructions: "[[${ROOT}/Site/AGENTS]]"\n---\nBody\n`
const NOT_LINKED = '---\nstatus: todo\n---\nBody\n'
const FIRST = 'Rule one.\n'
const OUTSIDE = 'Rule one.\nRule two, written elsewhere.\n'

function setup(initial: Record<string, string> = { [PROJECT]: LINKED, [AGENTS]: FIRST }) {
  const vault = laggingVault(initial)
  const plugin = {
    app: vault.app,
    settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['claude'] },
    manifest: { id: 'taskchute-plus' },
    pathManager: {
      getAiProjectsPath: () => ROOT,
      getTaskFolderPath: () => 'Tasks',
      getProjectFolderPath: () => 'Projects',
      getAiLogsPath: () => '',
      getAiLogsMonthPath: () => '',
    },
    licenseManager: { isActive: () => true },
    aiTaskManager: {},
  }
  return { vault, open: () => openProjectInstructionsEditor(plugin as never, vault.file(PROJECT)) }
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}
const instructions = () => document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
const rename = (name: string) => {
  document.querySelector<HTMLInputElement>('.project-edit-title')!.value = name
}
const save = async () => {
  document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
  await flush()
}
const isOpen = () => document.querySelector('.project-edit-modal') !== null
const notices = () => (Notice as unknown as jest.Mock).mock.calls.map((call) => String(call[0]))

beforeEach(() => {
  document.body.replaceChildren()
  ;(Notice as unknown as jest.Mock).mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  document.body.replaceChildren()
  jest.restoreAllMocks()
})

describe('1a. AGENTS.md is changed elsewhere while the dialog is open', () => {
  test('control: with no change elsewhere, what is written is saved', async () => {
    const { vault, open } = setup()
    await open()
    instructions().value = 'Rule three.'
    await save()
    expect(vault.text(AGENTS)).toBe('Rule three.\n')
  })

  test('control: a change from before the dialog opened is in the field, and stays', async () => {
    const { vault, open } = setup()
    vault.write(AGENTS, OUTSIDE)
    vault.index()
    await open()
    expect(instructions().value).toBe(OUTSIDE.trim())
    await save()
    expect(vault.text(AGENTS)).toBe(OUTSIDE)
  })

  test('control: a folder that is not linked yet is protected, and the dialog says so', async () => {
    const { vault, open } = setup({ [PROJECT]: NOT_LINKED, [AGENTS]: FIRST })
    await open()
    expect(instructions().value).toBe(FIRST.trim())
    vault.write(AGENTS, OUTSIDE)
    vault.index()
    instructions().value = 'Rule three.'
    await save()
    expect(vault.text(AGENTS)).toBe(OUTSIDE)
    expect(isOpen()).toBe(true)
    expect(notices().join()).toContain('AGENTS.md was changed outside this dialog')
  })

  test('Save after writing in the instructions keeps the change from elsewhere, and says so', async () => {
    const { vault, open } = setup()
    await open()
    vault.write(AGENTS, OUTSIDE)
    vault.index()
    instructions().value = 'Rule one, clearer.'
    await save()
    expect({ text: vault.text(AGENTS), notices: notices() }).toEqual({
      text: OUTSIDE,
      notices: [expect.stringContaining('changed outside')],
    })
  })

  test.each([
    ['nothing was changed in the dialog', undefined, 'Site'],
    ['only the name was changed', 'Shop', 'Shop'],
  ])('Save when %s keeps the change from elsewhere', async (_what, name, folder) => {
    const { vault, open } = setup()
    await open()
    vault.write(AGENTS, OUTSIDE)
    vault.index()
    if (name) rename(name)
    await save()
    expect(isOpen()).toBe(false)
    expect({ text: vault.text(`${ROOT}/${folder}/AGENTS.md`), notices: notices() }).toEqual({
      text: OUTSIDE,
      notices: ['Saved.'],
    })
  })
})

describe('1b. AGENTS.md could not be read when the dialog opened', () => {
  const failRead = (vault: ReturnType<typeof setup>['vault']) =>
    jest.spyOn(vault.app.vault, 'cachedRead').mockRejectedValueOnce(new Error('EACCES: permission denied'))

  test('the dialog does not look as if there were no instructions', async () => {
    const { vault, open } = setup()
    failRead(vault)
    await open()
    expect({ value: instructions()?.value ?? null, notices: notices() }).not.toEqual({ value: '', notices: [] })
  })

  test('Save when only the name was changed keeps AGENTS.md', async () => {
    const { vault, open } = setup()
    failRead(vault)
    await open()
    rename('Shop')
    await save()
    expect(vault.text(`${ROOT}/Shop/AGENTS.md`)).toBe(FIRST)
  })

  test('control: a file that still cannot be read when saving is not emptied', async () => {
    const { vault, open } = setup()
    failRead(vault)
    await open()
    vault.hooks.before = (operation) => {
      if (operation === 'process') throw new Error('EACCES: permission denied')
    }
    await save()
    expect(vault.text(AGENTS)).toBe(FIRST)
    expect(notices()).toEqual(['Could not save the AI instructions.'])
  })

  // Another device linked the project and wrote its instructions: a sync brings both.
  test.each([
    ['arrived but was not indexed yet when the dialog opened', true],
    ['arrives while the dialog is open', false],
  ])('instructions of another device that %s are kept when only the name was changed', async (_what, isThere) => {
    const { vault, open } = setup({ [PROJECT]: NOT_LINKED })
    const arrive = () => {
      vault.write(AGENTS, FIRST)
      vault.write(PROJECT, LINKED)
      vault.sync()
    }
    if (isThere) arrive()
    await open()
    expect(instructions().value).toBe('')
    if (!isThere) arrive()
    vault.index()
    rename('Shop')
    await save()
    expect(vault.text(`${ROOT}/Shop/AGENTS.md`)).toBe(FIRST)
  })
})
