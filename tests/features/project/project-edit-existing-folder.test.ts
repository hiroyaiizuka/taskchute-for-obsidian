/**
 * LEV-580 (Spec 3): when opening the project edit dialog for an unlinked
 * project, an unclaimed folder with the same name (or the folder of a broken
 * own link) that already holds non-empty AGENTS.md is shown with a 1-line hint,
 * linked on Save (without rewriting AGENTS.md if unchanged), ignored on Cancel,
 * protected against external edits while open, and untouched without Pro.
 */
import * as obsidian from 'obsidian'
import { Notice } from 'obsidian'
import { openProjectInstructionsEditor } from '@/features/project/instructions/openProjectInstructionsEditor'
import { startProjectSession } from '@/features/goal/goalSession'
import { initializeLocaleManager } from '@/i18n'
import { laggingVault } from './instructions/laggingVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
  Scope: class {
    register() {}
  },
}))
jest.mock('@/features/ai-task/services/detectAgentCli', () => ({
  createAgentCliDetector: () => ({ detect: async () => true }),
}))
jest.mock('@/features/goal/goalSession', () => ({
  ...jest.requireActual('@/features/goal/goalSession'),
  startProjectSession: jest.fn(async () => 'run-1'),
}))
jest.mock('@/features/goal/createWithAi', () => ({
  ...jest.requireActual('@/features/goal/createWithAi'),
  offersCreateWithAi: jest.fn(() => true),
  projectSessionUnavailableReason: jest.fn(() => null),
}))

const ROOT = 'TaskChute/AI/Projects'
const SITE = 'Projects/Site.md'
const NOTE = '---\nstatus: todo\n---\nBody\n'
const FOUR = ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md', 'sources']
const room = (name = 'Site') => `${ROOT}/${name}`
const all = (name = 'Site') => FOUR.map((item) => `${room(name)}/${item}`)
const notices = () => (Notice as unknown as jest.Mock).mock.calls.map((call) => String(call[0]))

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function setup(initial: Record<string, string>, options: { licensed?: boolean } = {}) {
  const vault = laggingVault({ [SITE]: NOTE, ...initial })
  const keymap = { pushScope: jest.fn(), popScope: jest.fn() }
  Object.assign(vault.app, { keymap })
  const plugin = {
    app: vault.app,
    settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['antigravity'], goalFeatureEnabled: true, goalsFolder: 'Goals' },
    manifest: { id: 'taskchute-plus' },
    pathManager: {
      getAiProjectsPath: () => ROOT,
      getTaskFolderPath: () => 'Tasks',
      getProjectFolderPath: () => 'Projects',
      getAiLogsPath: () => '',
      getAiLogsMonthPath: () => '',
    },
    licenseManager: { isActive: () => options.licensed ?? true },
    aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), startPickedAgentSession: jest.fn() },
  }
  const open = (path = SITE) => openProjectInstructionsEditor(plugin as never, vault.file(path))
  return { vault, plugin, open }
}

const useLocale = (locale: 'en' | 'ja') => {
  jest.spyOn(obsidian, 'getLanguage').mockReturnValue(locale)
  initializeLocaleManager()
}

beforeEach(() => {
  document.body.innerHTML = ''
  ;(Notice as unknown as jest.Mock).mockClear()
  ;(startProjectSession as jest.Mock).mockClear()
  useLocale('en')
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  document.body.innerHTML = ''
  useLocale('en')
  jest.restoreAllMocks()
})

describe('edit dialog: existing unlinked room AGENTS.md protection', () => {
  test.each([
    ['en', /folder with the same name/i],
    ['ja', /同じ名前のフォルダーにあった指示です/],
  ] as const)('shows the existing AGENTS.md and 1-line hint (%s)', async (locale, expectedHint) => {
    useLocale(locale)
    const { open } = setup({ [`${room()}/AGENTS.md`]: 'Keep replies short.\n' })
    await open()
    const input = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    const hint = document.querySelector<HTMLElement>('.project-instructions-hint')!
    expect(input.value).toBe('Keep replies short.')
    expect(hint).not.toBeNull()
    expect(hint.textContent).toMatch(expectedHint)
  })

  test('saving without editing links the folder, fills missing files, and leaves AGENTS.md untouched byte-for-byte', async () => {
    const raw = '---\ntags: [ai]\n---\n\nKeep replies short.  \r\n'
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: raw })
    await open()
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('Keep replies short.')
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe(raw)
    expect(vault.writes).not.toContain(`${room()}/AGENTS.md`)
    expect(vault.text(`${room()}/CLAUDE.md`)).toBe('@AGENTS.md\n')
    expect(vault.text(`${room()}/MEMORY.md`)).toBe('')
    expect(notices()).toContainEqual(expect.stringContaining(room()))
  })

  test('saving with edited text writes the new body (preserving frontmatter), fills missing files, and links', async () => {
    const raw = '---\ntags: [ai]\n---\n\nOld rule.\n'
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: raw })
    await open()
    const input = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    input.value = 'Updated rule.'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('---\ntags: [ai]\n---\n\nUpdated rule.\n')
  })

  test('emptying the found text and saving leaves AGENTS.md as it was and links nothing', async () => {
    const raw = 'Old rule.\n'
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: raw })
    await open()
    const input = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    input.value = ''
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.text(`${room()}/AGENTS.md`)).toBe(raw)
    expect(vault.writes).not.toContain(`${room()}/AGENTS.md`)
    expect(vault.link(SITE)).toBeUndefined()
    expect(vault.paths(room())).toEqual([`${room()}/AGENTS.md`])
  })

  test('Brainstorm with AI without editing adopts and links the folder without rewriting AGENTS.md', async () => {
    const raw = 'Keep replies short.  \n'
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: raw })
    await open()
    document.querySelector<HTMLButtonElement>('.project-edit-ai')!.click()
    await flush()
    document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe(raw)
    expect(vault.writes).not.toContain(`${room()}/AGENTS.md`)
    expect(startProjectSession).toHaveBeenCalledWith(
      expect.anything(),
      vault.file(SITE),
      expect.objectContaining({
        mode: 'brainstorm',
        instructionsNote: vault.file(`${room()}/AGENTS.md`),
      }),
    )
  })

  test('Brainstorm with AI from the dialog starts the session under the project brainstorm name', async () => {
    useLocale('ja')
    const { vault, plugin, open } = setup({})
    const actual = jest.requireActual<typeof import('@/features/goal/goalSession')>('@/features/goal/goalSession')
    ;(startProjectSession as jest.Mock).mockImplementationOnce(actual.startProjectSession)
    const names: string[] = []
    plugin.aiTaskManager.startPickedAgentSession.mockImplementation(async (options: { name: string }) => {
      names.push(options.name)
      return { id: 'run-1' }
    })
    Object.assign(vault.app, { workspace: { getLeavesOfType: () => [{ view: {} }] } })
    await open()
    document.querySelector<HTMLButtonElement>('.project-edit-ai')!.click()
    await flush()
    document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
    await flush()

    expect(names).toEqual(['プロジェクトの壁打ち：Site'])
  })

  test('Cancel makes no link and creates no files', async () => {
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: 'Keep replies short.\n' })
    await open()
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('Keep replies short.')
    document.querySelector<HTMLButtonElement>('.modal-button-container .cancel')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.writes).toEqual([])
    expect(vault.link(SITE)).toBeUndefined()
    expect(vault.paths(room())).toEqual([`${room()}/AGENTS.md`])
  })

  test.each(['unedited', 'edited'] as const)(
    'external edit to AGENTS.md while open stops Save (%s), notifies, keeps modal open, and does not overwrite',
    async (mode) => {
      const { vault, open } = setup({ [`${room()}/AGENTS.md`]: 'Original.\n' })
      await open()
      const input = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
      if (mode === 'edited') input.value = 'My draft.'

      // External edit happens before the user clicks Save.
      vault.write(`${room()}/AGENTS.md`, 'Changed outside.\n')
      vault.sync()

      document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
      await flush()

      expect(document.querySelector('.project-edit-modal')).not.toBeNull()
      expect(vault.text(`${room()}/AGENTS.md`)).toBe('Changed outside.\n')
      expect(vault.link(SITE)).toBeUndefined()
      expect(vault.writes).toEqual([])
      expect(notices()).toContainEqual(expect.stringMatching(/changed outside/i))
    },
  )

  test('another project claiming the folder while open stops Save without overwriting or stealing', async () => {
    const { vault, open } = setup({
      'Projects/Other.md': NOTE,
      [`${room()}/AGENTS.md`]: 'Original.\n',
    })
    await open()
    vault.write('Projects/Other.md', `---\nstatus: todo\nai_instructions: "[[${room()}/AGENTS]]"\n---\nBody\n`)
    vault.index()

    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).not.toBeNull()
    expect(vault.link(SITE)).toBeUndefined()
    expect(vault.writes).toEqual([])
    expect(notices()).toContainEqual(expect.stringMatching(/changed outside/i))
  })

  test('same-name folder claimed by another project is not shown and saving makes " 2"', async () => {
    const { vault, open } = setup({
      'Elsewhere/Other.md': `---\nai_instructions: "[[${room()}/AGENTS]]"\n---\n`,
      [`${room()}/AGENTS.md`]: 'Theirs.\n',
    })
    await open()
    const input = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    expect(input.value).toBe('')
    expect(document.querySelector('.project-instructions-hint')).toBeNull()

    input.value = 'Ours.'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(vault.link(SITE)).toBe(`[[${room('Site 2')}/AGENTS]]`)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('Theirs.\n')
    expect(vault.text(`${room('Site 2')}/AGENTS.md`)).toBe('Ours.\n')
  })

  test('broken own link pointing to a room folder whose AGENTS.md has text shows folder path hint and links it', async () => {
    const { vault, open } = setup({
      [SITE]: `---\nstatus: todo\nai_instructions: "[[${room('Custom')}/Deleted]]"\n---\nBody\n`,
      [`${room('Custom')}/AGENTS.md`]: 'Custom rules.\n',
    })
    await open()
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('Custom rules.')
    const hint = document.querySelector<HTMLElement>('.project-instructions-hint')!
    expect(hint).not.toBeNull()
    expect(hint.textContent).toContain(room('Custom'))
    expect(hint.textContent).not.toMatch(/same name/i)

    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(vault.link(SITE)).toBe(`[[${room('Custom')}/AGENTS]]`)
    expect(vault.paths(room('Custom'))).toEqual(all('Custom'))
    expect(vault.text(`${room('Custom')}/AGENTS.md`)).toBe('Custom rules.\n')
  })

  test('broken own link hint in Japanese names the folder path rather than same name', async () => {
    useLocale('ja')
    const { open } = setup({
      [SITE]: `---\nstatus: todo\nai_instructions: "[[${room('Custom')}/Deleted]]"\n---\nBody\n`,
      [`${room('Custom')}/AGENTS.md`]: 'Custom rules.\n',
    })
    await open()
    const hint = document.querySelector<HTMLElement>('.project-instructions-hint')!
    expect(hint.textContent).toContain(room('Custom'))
    expect(hint.textContent).not.toContain('同じ名前')
  })

  test('same-name folder with empty AGENTS.md shows no hint and does not link on empty Save', async () => {
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: '' })
    await open()
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('')
    expect(document.querySelector('.project-instructions-hint')).toBeNull()

    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(vault.link(SITE)).toBeUndefined()
    expect(vault.writes).toEqual([])
  })

  test('without Pro, existing AGENTS.md is neither read nor shown nor linked', async () => {
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: 'Secret rules.\n' }, { licensed: false })
    const readSpy = jest.spyOn(vault.app.vault.adapter, 'read')
    await open()
    expect(document.querySelector('.project-instructions-input')).toBeNull()
    expect(document.querySelector('.project-instructions-hint')).toBeNull()
    expect(readSpy).not.toHaveBeenCalled()

    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(vault.link(SITE)).toBeUndefined()
    expect(vault.writes).toEqual([])
  })

  test('first save of new instructions in Edit dialog creates all four items and notifies the folder path', async () => {
    const { vault, open } = setup({})
    await open()
    expect(document.querySelector('.project-instructions-hint')).toBeNull()
    document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value = 'Be concise.'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('Be concise.\n')
    expect(vault.text(`${room()}/CLAUDE.md`)).toBe('@AGENTS.md\n')
    expect(vault.text(`${room()}/MEMORY.md`)).toBe('')
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(notices()).toContainEqual(expect.stringContaining(room()))
  })

  test('saving multi-line CRLF AGENTS.md without editing preserves bytes and writes AGENTS.md zero times', async () => {
    const raw = '---\r\ntags: [ai]\r\n---\r\n\r\nRule 1.  \r\nRule 2.  \r\n'
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: raw })
    await open()
    const input = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    // HTML <textarea> normalizes CRLF to LF; saving unchanged must not treat this as an edit.
    expect(input.value).toBe('Rule 1.  \nRule 2.')
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.paths(room())).toEqual(all())
    expect(vault.text(`${room()}/AGENTS.md`)).toBe(raw)
    expect(vault.writes).not.toContain(`${room()}/AGENTS.md`)
  })

  test('Brainstorm with AI on multi-line CRLF AGENTS.md without editing preserves bytes without rewriting', async () => {
    const raw = '---\r\ntags: [ai]\r\n---\r\n\r\nLine A.\r\nLine B.\r\n'
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: raw })
    await open()
    document.querySelector<HTMLButtonElement>('.project-edit-ai')!.click()
    await flush()
    document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe(raw)
    expect(vault.writes).not.toContain(`${room()}/AGENTS.md`)
  })

  test('saving multi-line CRLF AGENTS.md without editing succeeds even before Obsidian lists the TFile', async () => {
    const raw = '---\r\ntags: [ai]\r\n---\r\n\r\nRule 1.  \r\nRule 2.  \r\n'
    const { vault, open } = setup({})
    // External sync wrote AGENTS.md to disk, but vault has not listed the TFile yet.
    vault.write(`${room()}/AGENTS.md`, raw)
    expect(vault.app.vault.getAbstractFileByPath(`${room()}/AGENTS.md`)).toBeNull()

    await open()
    expect(document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!.value).toBe('Rule 1.  \nRule 2.')
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe(raw)
    expect(vault.writes).not.toContain(`${room()}/AGENTS.md`)
    expect(notices()).not.toContainEqual(expect.stringMatching(/could not save/i))
  })

  test('re-saving in Edit dialog after adopting unlinked non-empty AGENTS.md and a failed rename succeeds while cache lags', async () => {
    const { vault, open } = setup({ [`${room()}/AGENTS.md`]: 'Existing rule.\n' })
    const origRename = vault.app.fileManager.renameFile
    let failRename = true
    vault.app.fileManager.renameFile = jest.fn(async (entry, to) => {
      if (failRename) throw new Error('disk busy')
      return origRename(entry, to)
    })

    await open()
    const titleInput = document.querySelector<HTMLInputElement>('.project-edit-title')!
    titleInput.value = 'Renamed Site'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    // First save adopted and linked the room, then failed on rename, leaving the modal open with lagging cache.
    expect(document.querySelector('.project-edit-modal')).not.toBeNull()
    expect(vault.link(SITE)).toBe(`[[${room()}/AGENTS]]`)
    expect(vault.app.metadataCache.getFileCache(vault.file(SITE))?.frontmatter?.ai_instructions).toBeUndefined()

    // User edits instructions and retries Save before metadataCache catches up.
    failRename = false
    const instructionsInput = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    instructionsInput.value = 'Refined rule.'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(document.querySelector('.project-edit-modal')).toBeNull()
    expect(vault.text(`${room('Renamed Site')}/AGENTS.md`)).toBe('Refined rule.\n')
    expect(notices()).not.toContainEqual(expect.stringMatching(/could not save/i))
  })

  test('subfolder projects: Edit dialog does not show TeamA room (bare-path link) for TeamB and saves into " 2"', async () => {
    const { vault, open } = setup({
      'Projects/TeamA/Site.md': `---\nai_instructions: ${room()}/AGENTS\n---\n`,
      'Projects/TeamB/Site.md': NOTE,
      [`${room()}/AGENTS.md`]: 'TeamA rules.\n',
    })
    await open('Projects/TeamB/Site.md')
    const input = document.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
    expect(input.value).toBe('')
    expect(document.querySelector('.project-instructions-hint')).toBeNull()

    input.value = 'TeamB rules.'
    document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    await flush()

    expect(vault.link('Projects/TeamB/Site.md')).toBe(`[[${room('Site 2')}/AGENTS]]`)
    expect(vault.text(`${room()}/AGENTS.md`)).toBe('TeamA rules.\n')
    expect(vault.text(`${room('Site 2')}/AGENTS.md`)).toBe('TeamB rules.\n')
  })
})
