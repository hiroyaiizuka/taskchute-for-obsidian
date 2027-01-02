import { Component, MarkdownRenderer, Notice, TFile, TFolder } from 'obsidian'
import type { PermissionOption } from '@agentclientprotocol/sdk'
import { ChatList, type ActiveChat } from '@/features/ai-task/ui/chat/ChatList'
import { FoldedProjects } from '@/features/ai-task/ui/chat/foldedProjects'
import { projectMenuActions } from '@/features/project/projectMenuActions'
import * as confirmations from '@/ui/modals/ConfirmModal'
import { projectConversation } from '@/features/coordinator/projectConversation'
import { moveConversation } from '@/features/coordinator/projectLinks'
import type { ChatDraft, ChatPhase } from '@/features/ai-task/chat/ChatConversation'
import type { ConversationRecord } from '@/features/ai-task/chat/ConversationRecord'
import { ConversationStore } from '@/features/ai-task/chat/ConversationStore'
import { Device, flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import { AcpAuthRequiredError, AcpExitError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { fakeConversation, FakeAcpClient, startingModeOf } from '@tests/features/ai-task/chat/fakeAcpClient'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { ChatThreadStore, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { BotView } from '@/features/bot/ui/BotView'
import * as deleteProjectModule from '@/features/project/deleteProject'
import * as instructionsEditorModule from '@/features/project/instructions/openProjectInstructionsEditor'
import {
  isProjectPinned,
  listOpenProjects,
  pruneMissingPinnedProjects,
  removePinnedProject,
  renamePinnedProject,
  sortProjectsWithPinnedFirst,
  syncPinnedProjectsOnDelete,
  syncPinnedProjectsOnRename,
  togglePinnedProject,
  watchPinnedProjects,
} from '@/features/project/openProjects'
import { ProjectView } from '@/features/project/ui/ProjectView'
import * as goalCommandsModule from '@/features/goal/registerGoalCommands'
import type { TaskChutePluginLike } from '@/types'
import { setObsidianLanguage } from '@tests/utils/locale'

jest.mock('obsidian', () => {
  const actual = jest.requireActual<typeof import('obsidian')>('obsidian')
  class FakeItemView {
    app: unknown
    leaf: unknown
    containerEl: HTMLElement
    contentEl: HTMLElement
    constructor(leaf?: { app?: unknown }) {
      this.leaf = leaf
      this.app = leaf?.app
      this.containerEl = document.createElement('div')
      this.contentEl = this.containerEl.createDiv()
    }
    load(): void {}
    unload(): void {}
    register(): void {}
    registerEvent(): void {}
    registerDomEvent(el: EventTarget, type: string, cb: EventListener): void {
      el.addEventListener(type, cb)
    }
    registerInterval(): number {
      return 0
    }
    getState(): Record<string, unknown> {
      return {}
    }
    async setState(): Promise<void> {}
    async onOpen(): Promise<void> {}
    async onClose(): Promise<void> {}
  }
  return {
    ...actual,
    ItemView: FakeItemView,
    SearchComponent: class {
      setPlaceholder(): this { return this }
      onChange(): this { return this }
      getValue(): string { return '' }
    },
    Menu: jest.requireActual('@tests/support/obsidianMenu').FakeMenu,
    MarkdownRenderer: {
      render: jest.fn(async (_app: unknown, markdown: string, el: HTMLElement) => {
        el.textContent = markdown
      }),
    },
  }
})

interface SeedNote {
  body?: string
  frontmatter?: Record<string, unknown>
}

beforeAll(() => {
  const proto = HTMLElement.prototype as HTMLElement & {
    toggle?: (show: boolean) => void
    hide?: () => void
    show?: () => void
  }
  if (!proto.toggle) {
    proto.toggle = function toggle(show: boolean) {
      this.style.display = show ? '' : 'none'
    }
  }
  if (!proto.hide) {
    proto.hide = function hide() {
      this.style.display = 'none'
    }
  }
  if (!proto.show) {
    proto.show = function show() {
      this.style.display = ''
    }
  }
  const elProto = Element.prototype as Element & {
    removeClasses?: (classes: string[]) => void
    addClasses?: (classes: string[]) => void
  }
  if (!elProto.removeClasses) {
    elProto.removeClasses = function removeClasses(classes: string[]) {
      this.classList.remove(...classes)
    }
  }
  if (!elProto.addClasses) {
    elProto.addClasses = function addClasses(classes: string[]) {
      this.classList.add(...classes)
    }
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
})

afterEach(() => {
  setObsidianLanguage('en')
  document.body.innerHTML = ''
  jest.restoreAllMocks()
})

function buildTestVault(initialNotes: Record<string, SeedNote>, options: { licensed?: boolean; goalsEnabled?: boolean } = {}) {
  const root = Object.assign(new TFolder(), { path: '/', name: '', children: [] as Array<TFile | TFolder> })
  const folders = new Map<string, TFolder>([['/', root]])
  const files = new Map<string, TFile>()
  const contents = new Map<string, string>()
  const frontmatters = new Map<string, Record<string, unknown> | undefined>()
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()

  const ensureFolder = (folderPath: string): TFolder => {
    const clean = folderPath || '/'
    const existing = folders.get(clean)
    if (existing) return existing
    const parentPath = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : '/'
    const parent = ensureFolder(parentPath)
    const folder = Object.assign(new TFolder(), {
      path: clean,
      name: clean.split('/').pop() ?? clean,
      parent,
      children: [] as Array<TFile | TFolder>,
    })
    folders.set(clean, folder)
    parent.children.push(folder)
    return folder
  }

  const putFile = (filePath: string, note: SeedNote): TFile => {
    const name = filePath.split('/').pop() ?? filePath
    const dot = name.lastIndexOf('.')
    const extension = dot >= 0 ? name.slice(dot + 1) : ''
    const basename = dot >= 0 ? name.slice(0, dot) : name
    const parentPath = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '/'
    const parent = ensureFolder(parentPath)
    const file = Object.assign(new TFile(), {
      path: filePath,
      name,
      basename,
      extension,
      parent,
      stat: { mtime: Date.now(), ctime: Date.now(), size: (note.body ?? '').length },
    })
    parent.children = parent.children.filter((child) => child.path !== filePath)
    parent.children.push(file)
    files.set(filePath, file)
    contents.set(filePath, note.body ?? '')
    frontmatters.set(filePath, note.frontmatter)
    return file
  }

  for (const [filePath, note] of Object.entries(initialNotes)) {
    putFile(filePath, note)
  }

  const onVault = (event: string, cb: (...args: unknown[]) => void) => {
    const bucket = listeners.get(event) ?? new Set()
    bucket.add(cb)
    listeners.set(event, bucket)
    return { event, cb }
  }
  const emitVault = (event: string, ...args: unknown[]) => {
    for (const cb of listeners.get(event) ?? []) cb(...args)
  }

  const resolveLink = (rawLink: string): TFile | null => {
    const clean = rawLink.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0].split('#')[0].trim()
    const direct = files.get(clean) ?? files.get(`${clean}.md`)
    if (direct) return direct
    for (const candidate of files.values()) {
      if (candidate.basename === clean) return candidate
    }
    return null
  }

  let licensed = options.licensed ?? true
  const createSpy = jest.fn(async (filePath: string, body: string) => putFile(filePath, { body }))
  const createFolderSpy = jest.fn(async (folderPath: string) => ensureFolder(folderPath))
  const openFileSpy = jest.fn(async () => undefined)
  const openLinkTextSpy = jest.fn(async () => undefined)

  const localStorageData = new Map<string, string>()

  const app = {
    loadLocalStorage: jest.fn((storageKey: string): unknown => {
      const raw = localStorageData.get(storageKey)
      return raw === undefined ? null : (JSON.parse(raw) as unknown)
    }),
    saveLocalStorage: jest.fn((storageKey: string, data: unknown): void => {
      if (data === null || data === undefined) {
        localStorageData.delete(storageKey)
      } else {
        localStorageData.set(storageKey, JSON.stringify(data))
      }
    }),
    vault: {
      getAbstractFileByPath: (target: string) => files.get(target) ?? folders.get(target) ?? null,
      getFileByPath: (target: string) => files.get(target) ?? null,
      cachedRead: jest.fn(async (file: TFile) => contents.get(file.path) ?? ''),
      read: jest.fn(async (file: TFile) => contents.get(file.path) ?? ''),
      create: createSpy,
      createFolder: createFolderSpy,
      on: jest.fn(onVault),
      adapter: {
        stat: jest.fn(async (target: string) => (files.has(target) || folders.has(target) ? { type: files.has(target) ? 'file' : 'folder', ctime: 1, mtime: 1, size: 1 } : null)),
        list: jest.fn(async (folderPath: string) => {
          const folder = folders.get(folderPath)
          return {
            files: (folder?.children ?? []).filter((c): c is TFile => c instanceof TFile).map((c) => c.path),
            folders: (folder?.children ?? []).filter((c): c is TFolder => c instanceof TFolder).map((c) => c.path),
          }
        }),
      },
    },
    metadataCache: {
      getFileCache: (file: TFile) => {
        const fm = frontmatters.get(file.path)
        const body = contents.get(file.path) ?? ''
        return {
          frontmatter: fm,
          sections: body.trim() ? [{ type: 'paragraph' }] : [],
          links: [],
          embeds: [],
          frontmatterLinks: [],
        }
      },
      getFirstLinkpathDest: (linkpath: string) => resolveLink(linkpath),
      resolvedLinks: {},
      on: jest.fn((event: string, cb: (file: TFile) => void) => ({ event, cb })),
      offref: jest.fn(),
    },
    fileManager: {
      processFrontMatter: jest.fn(async (file: TFile, updater: (fm: Record<string, unknown>) => void) => {
        const fm = { ...(frontmatters.get(file.path) ?? {}) }
        updater(fm)
        frontmatters.set(file.path, fm)
      }),
      trashFile: jest.fn(async (file: TFile) => {
        files.delete(file.path)
        if (file.parent) {
          file.parent.children = file.parent.children.filter((c) => c !== file)
        }
        emitVault('delete', file)
      }),
    },
    workspace: {
      layoutReady: true,
      onLayoutReady: (cb: () => void) => cb(),
      on: jest.fn(() => ({})),
      requestSaveLayout: jest.fn(),
      openLinkText: openLinkTextSpy,
      getLeavesOfType: jest.fn(() => []),
      getLeaf: jest.fn(() => ({
        openFile: openFileSpy,
        view: { getViewType: () => 'markdown' },
        detach: jest.fn(),
      })),
    },
  }

  const saveSettings = jest.fn(async (): Promise<void> => undefined)
  const plugin = Object.assign(new Component(), {
    app,
    manifest: { id: 'taskchute-plus', version: '3.2.0' },
    settings: {
      projectsFolder: 'Projects',
      projectTitlePrefix: 'Project - ',
      pinnedProjects: [] as string[],
      goalFeatureEnabled: options.goalsEnabled ?? true,
      goalsFolder: 'Goals',
      aiTaskEnabled: true,
    },
    saveSettings,
    dayStateService: { loadDay: async () => ({ duplicatedInstances: [] }) },
    licenseManager: {
      isActive: () => licensed,
    },
    pathManager: {
      getTaskFolderPath: () => 'Tasks',
      getProjectFolderPath: () => 'Projects',
      getLogDataPath: () => 'Logs',
      getReviewDataPath: () => 'Reviews',
      getAiProjectsPath: () => 'TaskChute/AI/Projects',
      getAiPath: () => 'TaskChute/AI',
      ensureFolderExists: jest.fn(async () => undefined),
      getLogYearPath: (year: number) => `Logs/${year}`,
      ensureYearFolder: jest.fn(async () => undefined),
      validatePath: () => ({ valid: true }),
    },
  }) as unknown as TaskChutePluginLike & Component

  const renameFileInVault = (oldPath: string, newPath: string) => {
    const file = files.get(oldPath)
    if (!file) throw new Error(`Missing ${oldPath}`)
    const body = contents.get(oldPath) ?? ''
    const fm = frontmatters.get(oldPath)
    files.delete(oldPath)
    contents.delete(oldPath)
    frontmatters.delete(oldPath)
    if (file.parent) file.parent.children = file.parent.children.filter((c) => c !== file)
    const name = newPath.split('/').pop() ?? newPath
    const dot = name.lastIndexOf('.')
    const extension = dot >= 0 ? name.slice(dot + 1) : ''
    const basename = dot >= 0 ? name.slice(0, dot) : name
    const parentPath = newPath.includes('/') ? newPath.slice(0, newPath.lastIndexOf('/')) : '/'
    const parent = ensureFolder(parentPath)
    Object.assign(file, { path: newPath, name, basename, extension, parent })
    parent.children = parent.children.filter((child) => child.path !== newPath)
    parent.children.push(file)
    files.set(newPath, file)
    contents.set(newPath, body)
    frontmatters.set(newPath, fm)
    emitVault('rename', file, oldPath)
    return file
  }

  return {
    app,
    plugin,
    files,
    saveSettings,
    createSpy,
    createFolderSpy,
    openFileSpy,
    openLinkTextSpy,
    renameFileInVault,
    emitVault,
    setLicensed: (next: boolean) => {
      licensed = next
    },
  }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

function mountProjectView(plugin: TaskChutePluginLike): { view: ProjectView; root: HTMLElement } {
  const leaf = {
    app: plugin.app,
    detach: jest.fn(),
    getViewState: () => ({ type: 'taskchute-project', state: {} }),
  }
  const view = new ProjectView(leaf as never, plugin)
  document.body.appendChild(view.containerEl)
  return { view, root: view.containerEl }
}

function mountBotView(plugin: TaskChutePluginLike, prepare?: ConstructorParameters<typeof BotView>[4]) {
  const leaf = {
    app: plugin.app,
    detach: jest.fn(),
    getViewState: () => ({ type: 'taskchute-bots', state: {} }),
  }
  const service = {
    store: {
      loaded: true,
      bots: [],
      waiting: () => 0,
      onChange: () => () => undefined,
    },
    runner: { host: 'none', runHere: jest.fn(), waitingCount: () => 0 },
    chats: { canOpen: false },
  }
  const view = new BotView(leaf as never, plugin, service as never, () => {
    throw new Error('chat should not open')
  }, prepare)
  document.body.appendChild(view.containerEl)
  return { view, root: view.contentEl, chats: service.chats }
}

describe('pinned project helpers and ordering', () => {
  test('pins, unpins, sorts pinned projects to the top, and keeps consistency across rename and delete', () => {
    const { app, plugin, saveSettings } = buildTestVault({
      'Projects/Zeta.md': { frontmatter: { status: 'todo' } },
      'Projects/Alpha.md': { frontmatter: { status: 'todo' } },
      'Projects/Middle.md': { frontmatter: { status: 'in-progress' } },
      'Projects/Done.md': { frontmatter: { status: 'done' } },
    })

    let pinned = togglePinnedProject(undefined, 'Projects/Zeta.md')
    expect(pinned).toEqual(['Projects/Zeta.md'])
    expect(isProjectPinned(pinned, 'Projects/Zeta.md')).toBe(true)
    expect(isProjectPinned(pinned, 'Projects/Alpha.md')).toBe(false)

    expect(listOpenProjects(app as never, plugin.pathManager, pinned).map((f) => f.path)).toEqual([
      'Projects/Zeta.md',
      'Projects/Alpha.md',
      'Projects/Middle.md',
    ])

    // Multiple pinned projects stay sorted among themselves ahead of unpinned ones.
    pinned = togglePinnedProject(pinned, 'Projects/Middle.md')
    expect(
      sortProjectsWithPinnedFirst(
        [{ path: 'Projects/Zeta.md' }, { path: 'Projects/Alpha.md' }, { path: 'Projects/Middle.md' }],
        pinned,
      ).map((f) => f.path),
    ).toEqual(['Projects/Middle.md', 'Projects/Zeta.md', 'Projects/Alpha.md'])

    // Rename updates pinned path and deduplicates; unrelated rename returns null.
    expect(renamePinnedProject(pinned, 'Notes/Other.md', 'Notes/Moved.md')).toBeNull()
    expect(renamePinnedProject(pinned, 'Projects/Zeta.md', 'Projects/Beta.md')).toEqual([
      'Projects/Beta.md',
      'Projects/Middle.md',
    ])
    expect(renamePinnedProject(['Projects/Sub/One.md'], 'Projects/Sub', 'Archive/Sub')).toEqual([
      'Archive/Sub/One.md',
    ])

    // Delete removes pinned path; missing files prune cleanly without ghost entries.
    expect(removePinnedProject(pinned, 'Projects/Alpha.md')).toBeNull()
    expect(removePinnedProject(pinned, 'Projects/Zeta.md')).toEqual(['Projects/Middle.md'])
    expect(pruneMissingPinnedProjects(app as never, ['Projects/Ghost.md', 'Projects/Alpha.md'])).toEqual([
      'Projects/Alpha.md',
    ])

    // Plugin sync helpers mutate settings synchronously and avoid redundant saves.
    plugin.settings.pinnedProjects = ['Projects/Zeta.md']
    expect(syncPinnedProjectsOnRename(plugin, 'Projects/Zeta.md', 'Projects/Renamed.md')).toBe(true)
    expect(syncPinnedProjectsOnRename(plugin, 'Projects/Zeta.md', 'Projects/Renamed.md')).toBe(false)
    expect(plugin.settings.pinnedProjects).toEqual(['Projects/Renamed.md'])
    expect(syncPinnedProjectsOnDelete(plugin, 'Projects/Renamed.md')).toBe(true)
    expect(syncPinnedProjectsOnDelete(plugin, 'Projects/Renamed.md')).toBe(false)
    expect(plugin.settings.pinnedProjects).toEqual([])
    expect(saveSettings).toHaveBeenCalledTimes(2)

    // Unpinning returns an empty list.
    expect(togglePinnedProject(['Projects/Alpha.md'], 'Projects/Alpha.md')).toEqual([])
  })
})

describe('ProjectView 4-tab view, Pro gating, read-only rules/memory, and goal tab', () => {
  test('shows 4 tabs on Pro, reads existing AGENTS.md and MEMORY.md in place, and renders linked goal purpose and success line', async () => {
    const openGoalSpy = jest.spyOn(goalCommandsModule, 'openGoalScreen').mockResolvedValue(undefined)
    const editSpy = jest.spyOn(instructionsEditorModule, 'openProjectInstructionsEditor').mockResolvedValue(undefined)
    const { plugin, createSpy, createFolderSpy, openFileSpy } = buildTestVault({
      'Goals/Open school.md': {
        frontmatter: { status: 'in-progress' },
        body: '---\nstatus: in-progress\n---\n## Purpose\nTeach practical skills\n\n## Success line\nLaunch 10 lessons\n',
      },
      'Projects/Course site.md': {
        frontmatter: {
          status: 'todo',
          goal: '[[Goals/Open school]]',
          ai_instructions: '[[TaskChute/AI/Projects/Course site/AGENTS]]',
        },
      },
      'TaskChute/AI/Projects/Course site/AGENTS.md': {
        body: 'Write concise Japanese copy.',
      },
      'TaskChute/AI/Projects/Course site/MEMORY.md': {
        body: '## Added by AI\n- Readers prefer concrete examples.',
      },
    })

    const { view, root } = mountProjectView(plugin)
    await view.onOpen()
    await view.show('Projects/Course site.md')
    await flushAsync()

    const tabLabels = () =>
      Array.from(root.querySelectorAll<HTMLElement>('.project-screen__tabs [data-tab]')).map((el) => [
        el.dataset.tab,
        el.textContent,
      ])
    expect(tabLabels()).toEqual([
      ['tasks', 'Tasks'],
      ['materials', 'Outputs'],
      ['rules-memory', 'Rules & memory'],
      ['goal', 'Goal'],
    ])

    root.querySelector<HTMLElement>('[data-tab="materials"]')!.click()
    expect(root.querySelector<HTMLElement>('.project-materials')?.style.display).toBe('')

    // Switch to Rules & memory: shows AGENTS.md and MEMORY.md in place without creating anything.
    root.querySelector<HTMLElement>('[data-tab="rules-memory"]')?.click()
    await flushAsync()
    expect(root.querySelector<HTMLElement>('.project-screen__board')?.style.display).toBe('none')
    expect(root.querySelector<HTMLElement>('.tc-project-rules-memory')?.style.display).toBe('')
    expect(root.querySelector('[data-section="rules"]')?.textContent).toContain('Write concise Japanese copy.')
    expect(root.querySelector('[data-section="memory"]')?.textContent).toContain('Readers prefer concrete examples.')
    expect(createSpy).not.toHaveBeenCalled()
    expect(createFolderSpy).not.toHaveBeenCalled()

    // Edit rules and open note buttons invoke existing entry points.
    root.querySelector<HTMLElement>('[data-action="edit-rules"]')?.click()
    expect(editSpy).toHaveBeenCalledTimes(1)
    root.querySelector<HTMLElement>('[data-action="open-memory-note"]')?.click()
    expect(openFileSpy).toHaveBeenCalledWith(expect.objectContaining({ path: 'TaskChute/AI/Projects/Course site/MEMORY.md' }))

    // Switch to Goal tab: renders linked goal name, purpose, success line, and opens goal screen.
    root.querySelector<HTMLElement>('[data-tab="goal"]')?.click()
    await flushAsync()
    expect(root.querySelector<HTMLElement>('.project-screen__goal')?.style.display).toBe('none')
    const goalPanel = root.querySelector<HTMLElement>('.tc-project-goal')!
    expect(goalPanel.style.display).toBe('')
    expect(goalPanel.textContent).toContain('Open school')
    expect(goalPanel.querySelector('[data-goal-part="purpose"]')?.textContent).toContain('Teach practical skills')
    expect(goalPanel.querySelector('[data-goal-part="success-line"]')?.textContent).toContain('Launch 10 lessons')
    goalPanel.querySelector<HTMLElement>('[data-action="open-goal-screen"]')?.click()
    expect(openGoalSpy).toHaveBeenCalledWith(plugin, 'Goals/Open school.md')
    await view.onClose()
  })

  test('viewing Rules & memory on an uninitialized project never creates AGENTS.md, MEMORY.md, or a room folder, and Goal tab shows a calm empty state', async () => {
    setObsidianLanguage('ja')
    const { plugin, app, createSpy, createFolderSpy } = buildTestVault({
      'Projects/Fresh.md': { frontmatter: { status: 'todo' } },
    })

    const { view, root } = mountProjectView(plugin)
    await view.onOpen()
    await view.show('Projects/Fresh.md', { tab: 'rules-memory', section: 'memory' })
    await flushAsync()

    expect(Array.from(root.querySelectorAll<HTMLElement>('.project-screen__tabs [data-tab]')).map((b) => b.textContent)).toEqual([
      'タスク',
      '成果物',
      'ルールと記憶',
      'ゴール',
    ])
    const rulesSection = root.querySelector<HTMLElement>('[data-section="rules"]')!
    const memorySection = root.querySelector<HTMLElement>('[data-section="memory"]')!
    expect(rulesSection.textContent).toContain('まだルールは書かれていません。')
    expect(memorySection.textContent).toContain('まだ記憶はありません。')
    expect(memorySection.classList.contains('is-targeted')).toBe(true)

    // Crucial invariant: viewing never writes files, creates room folders, or touches project frontmatter.
    expect(createSpy).not.toHaveBeenCalled()
    expect(createFolderSpy).not.toHaveBeenCalled()
    expect(app.fileManager.processFrontMatter).not.toHaveBeenCalled()
    expect(app.vault.getAbstractFileByPath('TaskChute/AI/Projects/Fresh')).toBeNull()

    // Goal tab without linked goal renders calm Japanese empty state.
    root.querySelector<HTMLElement>('[data-tab="goal"]')?.click()
    await flushAsync()
    expect(root.querySelector('.tc-project-goal')?.textContent).toContain('このプロジェクトにはまだゴールが設定されていません。')
    await view.onClose()
  })

  test('hides Rules & memory tab without Pro and falls back to Tasks if rules-memory is requested or license turns off', async () => {
    const { plugin, setLicensed } = buildTestVault(
      {
        'Projects/Standard.md': { frontmatter: { status: 'todo' } },
      },
      { licensed: false },
    )

    const { view, root } = mountProjectView(plugin)
    await view.onOpen()
    await view.show('Projects/Standard.md', { tab: 'rules-memory', section: 'rules' })
    await flushAsync()

    expect(Array.from(root.querySelectorAll<HTMLElement>('.project-screen__tabs [data-tab]')).map((b) => b.dataset.tab)).toEqual([
      'tasks',
      'materials',
      'goal',
    ])
    expect(root.querySelector('[data-tab="tasks"]')?.classList.contains('is-active')).toBe(true)
    expect(root.querySelector<HTMLElement>('.project-screen__board')?.style.display).toBe('')
    expect(root.querySelector<HTMLElement>('.tc-project-rules-memory')?.style.display).toBe('none')

    // Turn Pro on, switch to rules-memory, then turn Pro off -> safely falls back to tasks.
    setLicensed(true)
    await view.show('Projects/Standard.md', { tab: 'rules-memory', section: 'rules' })
    await flushAsync()
    expect(root.querySelector('[data-tab="rules-memory"]')?.classList.contains('is-active')).toBe(true)

    setLicensed(false)
    await view.show('Projects/Standard.md')
    await flushAsync()
    expect(Array.from(root.querySelectorAll<HTMLElement>('.project-screen__tabs [data-tab]')).map((b) => b.dataset.tab)).toEqual([
      'tasks',
      'materials',
      'goal',
    ])
    expect(root.querySelector('[data-tab="tasks"]')?.classList.contains('is-active')).toBe(true)
    await view.onClose()
  })
})

describe('BotView left project list menu, pinning, Pro items, and deletion', () => {
  test('offers 2-click project menu actions, filters Pro items by license, pins to top across rename, and clears selection on delete', async () => {
    setObsidianLanguage('ja')
    const deleteSpy = jest.spyOn(deleteProjectModule, 'confirmAndDeleteProject')
    const { plugin, files, saveSettings, createSpy, createFolderSpy, renameFileInVault, setLicensed } = buildTestVault({
      'Projects/Alpha.md': { frontmatter: { status: 'todo' } },
      'Projects/Zeta.md': { frontmatter: { status: 'todo' } },
    })

    watchPinnedProjects(plugin)
    let saved = ''
    saveSettings.mockImplementation(async () => {
      saved = JSON.stringify(plugin.settings)
    })
    const { view, root } = mountBotView(plugin)
    await view.onOpen()
    await flushAsync()

    const projectRows = () => Array.from(root.querySelectorAll<HTMLElement>('.bot-view__row[data-project]'))
    expect(projectRows().map((r) => r.dataset.project)).toEqual(['Projects/Alpha.md', 'Projects/Zeta.md'])

    const openMenuFor = (projectPath: string): string[] => {
      document.querySelectorAll('.menu').forEach((m) => m.remove())
      const row = root.querySelector<HTMLElement>(`.bot-view__row[data-project="${projectPath}"]`)!
      row.querySelector<HTMLElement>('.bot-view__more')!.click()
      return Array.from(document.querySelectorAll<HTMLElement>('.menu .menu-item-title')).map((el) => el.textContent ?? '')
    }
    const clickMenuItem = (label: string) => {
      const item = Array.from(document.querySelectorAll<HTMLElement>('.menu .menu-item')).find(
        (el) => el.querySelector('.menu-item-title')?.textContent === label,
      )
      if (!item) throw new Error(`Menu item "${label}" not found`)
      item.click()
    }

    // Pro menu has all 5 items.
    expect(openMenuFor('Projects/Zeta.md')).toEqual([
      '詳細を見る',
      'ルールを開く',
      '記憶を開く',
      'ピン留め',
      '一覧から外す',
      '削除',
    ])

    // Click 2: Pin Zeta -> moves to top and saves settings.
    clickMenuItem('ピン留め')
    expect(plugin.settings.pinnedProjects).toEqual(['Projects/Zeta.md'])
    expect(saveSettings).toHaveBeenCalled()
    plugin.settings = JSON.parse(saved) as TaskChutePluginLike['settings']
    view.onAiTaskSettingsChanged()
    expect(projectRows().map((r) => r.dataset.project)).toEqual(['Projects/Zeta.md', 'Projects/Alpha.md'])
    expect(projectRows()[0].dataset.pinned).toBe('true')
    expect(openMenuFor('Projects/Zeta.md')).toContain('ピン留めを外す')
    document.querySelectorAll('.menu').forEach((m) => m.remove())

    // Click 2: Open memory from menu -> opens center ProjectView on rules-memory tab targeting memory, creating zero files.
    openMenuFor('Projects/Zeta.md')
    clickMenuItem('記憶を開く')
    await flushAsync()
    expect(root.querySelector('[data-tab="rules-memory"]')?.classList.contains('is-active')).toBe(true)
    expect(root.querySelector('[data-section="memory"]')?.classList.contains('is-targeted')).toBe(true)
    expect(createSpy).not.toHaveBeenCalled()
    expect(createFolderSpy).not.toHaveBeenCalled()

    // Click 2 on already-open project: View details switches back to Tasks tab.
    openMenuFor('Projects/Zeta.md')
    clickMenuItem('詳細を見る')
    await flushAsync()
    expect(root.querySelector('[data-tab="tasks"]')?.classList.contains('is-active')).toBe(true)

    // Renaming a pinned project keeps it pinned under the new path and redraws after settle.
    renameFileInVault('Projects/Zeta.md', 'Projects/Zeta Renamed.md')
    expect(plugin.settings.pinnedProjects).toEqual(['Projects/Zeta Renamed.md'])
    await new Promise((resolve) => window.setTimeout(resolve, 350))

    // Without Pro, Open rules and Open memory are omitted from the menu.
    setLicensed(false)
    expect(openMenuFor('Projects/Alpha.md')).toEqual(['詳細を見る', 'ピン留め', '一覧から外す', '削除'])
    document.querySelectorAll('.menu').forEach((m) => m.remove())

    // Deleting the currently shown project unpins it, clears selection, and removes it from the list.
    setLicensed(true)
    deleteSpy.mockImplementationOnce(async (_app, _pm, file) => {
      files.delete(file.path)
      if (file.parent) file.parent.children = file.parent.children.filter((c) => c !== file)
      return true
    })
    openMenuFor('Projects/Zeta Renamed.md')
    clickMenuItem('削除')
    await flushAsync()
    expect(plugin.settings.pinnedProjects).toEqual([])
    expect(projectRows().map((r) => r.dataset.project)).toEqual(['Projects/Alpha.md'])
    expect(root.querySelector('.bot-view__main.is-project')).toBeNull()
    await view.onClose()
  })

  test('rejects transferring a pin when a rename event carries a different TFile reference', async () => {
    const { plugin, files, saveSettings, emitVault } = buildTestVault({
      'Projects/Alpha.md': { frontmatter: { status: 'todo' } },
      'Projects/Zeta.md': { frontmatter: { status: 'todo' } },
    })
    plugin.settings.pinnedProjects = ['Projects/Zeta.md']
    watchPinnedProjects(plugin)

    const { view, root } = mountBotView(plugin)
    await view.onOpen()
    await flushAsync()

    const projectRows = () => Array.from(root.querySelectorAll<HTMLElement>('.bot-view__row[data-project]'))
    expect(projectRows()[0].dataset.project).toBe('Projects/Zeta.md')
    expect(projectRows()[0].dataset.pinned).toBe('true')

    const originalZeta = files.get('Projects/Zeta.md')!
    const imposter = Object.assign(new TFile(), {
      path: 'Projects/Zeta Hijacked.md',
      name: 'Zeta Hijacked.md',
      basename: 'Zeta Hijacked',
      extension: 'md',
      parent: originalZeta.parent,
      stat: { mtime: Date.now(), ctime: Date.now(), size: 0 },
    })
    expect(imposter).not.toBe(originalZeta)
    files.delete('Projects/Zeta.md')
    if (originalZeta.parent) {
      originalZeta.parent.children = originalZeta.parent.children.filter((c) => c !== originalZeta)
      originalZeta.parent.children.push(imposter)
    }
    files.set(imposter.path, imposter)
    emitVault('rename', imposter, 'Projects/Zeta.md')
    await new Promise((resolve) => window.setTimeout(resolve, 350))

    expect(plugin.settings.pinnedProjects).toEqual(['Projects/Zeta.md'])
    expect(saveSettings).not.toHaveBeenCalled()
    expect(projectRows().map((r) => [r.dataset.project, r.dataset.pinned])).toEqual([
      ['Projects/Alpha.md', undefined],
      ['Projects/Zeta Hijacked.md', undefined],
    ])
    await view.onClose()
  })
})

const alpha = 'Projects/Alpha.md'
const zeta = 'Projects/Zeta.md'
const goal = 'Goals/Goal.md'

describe('Command center project selection', () => {
  const other = 'Projects/Another/Alpha.md'

  function detailsItem(root: HTMLElement) {
    root.querySelector<HTMLElement>(`[data-project="${alpha}"] .bot-view__more`)!.click()
    return menuItem('taskchute-view-projects')
  }

  async function openCenter(wait?: Promise<void>, withConversation = true) {
    const vault = buildTestVault({ [alpha]: {}, [other]: {} })
    Object.assign(vault.plugin, { aiTaskManager: {} })
    Object.assign(vault.plugin.pathManager, { getAiLogsPath: () => 'AI/Logs', getAiLogsMonthPath: () => 'AI/Logs/month' })
    const prepared: { file: TFile; signal: AbortSignal; dispose: jest.Mock }[] = []
    const { view, root, chats } = mountBotView(vault.plugin, withConversation ? async ({ path, file, signal }) => {
      const containerEl = document.createElement('article')
      containerEl.textContent = path
      const dispose = jest.fn()
      prepared.push({ file, signal, dispose })
      if (prepared.length === 1) await wait
      return { containerEl, dispose }
    } : undefined)
    chats.canOpen = true
    await view.onOpen()
    const select = (path = alpha) => root.querySelector<HTMLElement>(`[data-project="${path}"] .bot-view__open`)!.click()
    const conversations = () => Array.from(root.querySelectorAll('.bot-view__main article'), el => el.textContent)
    return { ...vault, view, root, chats, select, conversations, prepared }
  }

  test.each([['ja', 'プロジェクトの詳細', '詳細を見る'], ['en', 'Project details', 'View details']] as const)(
    'names the board in the command center conversation menu only (%s)', async (locale, details, original) => {
      setObsidianLanguage(locale)
      const { view, root, plugin, select, prepared } = await openCenter()
      const item = detailsItem(root)
      expect(item.textContent).toBe(details)
      item.click()
      await flushAsync()
      expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
      expect(prepared).toHaveLength(0)
      select()
      await flushAsync()
      detailsItem(root).click()
      await flushAsync()
      expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
      expect(prepared[0].dispose).toHaveBeenCalledTimes(1)
      rightList(plugin, other).menu()
      expect(menuItem('taskchute-view-projects').textContent).toBe(original)
      await view.onClose()
    },
  )

  test('keeps the project board and its tabs without a conversation provider', async () => {
    const { view, root, select } = await openCenter(undefined, false)
    expect(detailsItem(root).textContent).toBe('View details')
    select()
    await flushAsync()
    expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
    root.querySelector<HTMLElement>('[data-tab="materials"]')!.click()
    select()
    await flushAsync()
    expect(root.querySelector('[data-tab="materials"].is-active')).not.toBeNull()
    await view.onClose()
  })

  test('returns to the board on failure and retries only on another row click', async () => {
    let fail!: () => void
    const { view, root, select, prepared, conversations } = await openCenter(new Promise((_, reject) => {
      fail = () => reject(new Error('Unavailable'))
    }))
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    select()
    fail()
    await flushAsync()
    expect(error).toHaveBeenCalled()
    expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
    view.onAiTaskSettingsChanged()
    expect(prepared).toHaveLength(1)
    select()
    await flushAsync()
    expect(conversations()).toEqual([alpha])
    await view.onClose()
  })

  test('switches between one conversation, details and memory on the same row', async () => {
    const { view, root, select, conversations, prepared, createSpy } = await openCenter()
    select()
    await flushAsync()
    expect(conversations()).toEqual([alpha])
    expect(root.querySelector('.project-screen, .bot-view__side')).toBeNull()
    select()
    view.onAiTaskSettingsChanged()
    expect(prepared).toHaveLength(1)
    view.showProject(alpha, { tab: 'tasks' })
    await flushAsync()
    expect(conversations()).toEqual([])
    expect(prepared[0].dispose).toHaveBeenCalledTimes(1)
    expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
    view.showProject(alpha, { tab: 'rules-memory', section: 'memory' })
    await flushAsync()
    expect(root.querySelector('[data-section="memory"].is-targeted')).not.toBeNull()
    select()
    await flushAsync()
    expect(conversations()).toEqual([alpha])
    expect(createSpy).not.toHaveBeenCalled()
    await view.onClose()
    expect(prepared[1].dispose).toHaveBeenCalledTimes(1)
  })

  test.each(['license', 'setting', 'unavailable', 'unsupported host'])('shows the board while blocked by %s', async reason => {
    const { view, root, select, chats, setLicensed, plugin, prepared, conversations } = await openCenter()
    select()
    await flushAsync()
    expect(conversations()).toEqual([alpha])
    if (reason === 'license') setLicensed(false)
    if (reason === 'setting') plugin.settings.aiTaskEnabled = false
    if (reason === 'unavailable') chats.canOpen = false
    if (reason === 'unsupported host') plugin.settings.aiTaskEnabledHosts = ['cursor']
    view.onAiTaskSettingsChanged()
    await flushAsync()
    expect(detailsItem(root).textContent).toBe('View details')
    expect(prepared[0].dispose).toHaveBeenCalledTimes(1)
    expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
    select()
    expect(prepared).toHaveLength(1)
    setLicensed(true)
    plugin.settings.aiTaskEnabled = true
    plugin.settings.aiTaskEnabledHosts = ['codex']
    chats.canOpen = true
    view.onAiTaskSettingsChanged()
    await flushAsync()
    expect(conversations()).toEqual([alpha])
    await view.onClose()
  })

  test('discards a late result after switching to a namesake and back', async () => {
    let finish!: () => void
    const { view, select, prepared, conversations, files } = await openCenter(new Promise(resolve => { finish = resolve }))
    select()
    select(other)
    await flushAsync()
    expect(conversations()).toEqual([other])
    expect(prepared[1].file).toBe(files.get(other))
    expect(prepared[0].signal.aborted).toBe(true)
    select()
    finish()
    await flushAsync()
    expect(conversations()).toEqual([alpha])
    expect(prepared[0].dispose).toHaveBeenCalledTimes(1)
    expect(prepared[1].dispose).toHaveBeenCalledTimes(1)
    expect(prepared[2].dispose).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('follows the selected file on rename and drops it on deletion even if its path is reused', async () => {
    const { view, select, prepared, conversations, renameFileInVault, app } = await openCenter()
    select()
    await flushAsync()
    const renamed = renameFileInVault(alpha, zeta)
    view.onAiTaskSettingsChanged()
    await flushAsync()
    expect(conversations()).toEqual([zeta])
    expect(prepared[0].dispose).toHaveBeenCalledTimes(1)
    expect(prepared[1].file).toBe(renamed)
    await app.fileManager.trashFile(renamed)
    await app.vault.create(zeta, '')
    view.onAiTaskSettingsChanged()
    await flushAsync()
    expect(conversations()).toEqual([])
    expect(view.getState().project).toBeUndefined()
    expect(prepared[1].dispose).toHaveBeenCalledTimes(1)
    await view.onClose()
  })

  test.each(['replace', 'close', 'revoke'])('checks a pending selection again after %s', async reason => {
    let finish!: () => void
    const { view, select, prepared, conversations, app, setLicensed } = await openCenter(new Promise(resolve => { finish = resolve }))
    select()
    if (reason === 'replace') await app.vault.create(alpha, '')
    if (reason === 'close') await view.onClose()
    if (reason === 'revoke') setLicensed(false)
    finish()
    await flushAsync()
    expect(conversations()).toEqual([])
    expect(prepared[0].dispose).toHaveBeenCalledTimes(1)
    if (reason !== 'close') {
      view.onAiTaskSettingsChanged()
      expect(prepared).toHaveLength(1)
      await view.onClose()
    }
  })
})

function rightList(plugin: TaskChutePluginLike, project = zeta) {
  const createIn = jest.fn()
  const createForGoal = jest.fn()
  const chat = (startedAt: number, place: { project?: string; goal?: string }): ActiveChat => ({
    ...place, runId: String(startedAt), title: String(startedAt), state: 'idle', host: 'codex', startedAt, snippet: '',
  })
  const list = new ChatList(document.body.createDiv(), {
    active: () => [chat(1, { project }), chat(2, { project: alpha }), chat(3, { goal })],
    folded: new FoldedProjects(plugin.app),
    projectMenu: projectMenuActions(plugin),
    projectName: (path) => path, goalName: (path) => path,
    history: () => undefined, known: () => new Map(), elsewhere: () => [], selected: () => ({}),
    openActive: jest.fn(), openPast: jest.fn(), openElsewhere: jest.fn(), close: jest.fn(),
    createIn, createForGoal, chooseProject: jest.fn(),
  })
  list.render()
  const row = (path: string) => {
    const kind = path === goal ? 'goals' : 'projects'
    list.el.querySelector<HTMLButtonElement>(`.ai-chat__kinds [data-kind="${kind}"][aria-pressed="false"]`)?.click()
    return list.el.querySelector<HTMLElement>(`[data-note="${path}"] .ai-chat__group-head`)!
  }
  const notes = () => Array.from(list.el.querySelectorAll<HTMLElement>('[data-note]'), el => el.dataset.note)
  const menu = () => row(project).querySelector('button')!.click()
  return { row, notes, list, menu, createIn, createForGoal }
}

function menuItem(icon: string): HTMLElement {
  return document.querySelector<HTMLElement>(`.menu-item[data-icon="${icon}"]`)!
}

async function projectLists() {
  const vault = buildTestVault({ [alpha]: {}, [zeta]: {}, 'Projects/Quiet.md': {} })
  const right = rightList(vault.plugin)
  const { view, root } = mountBotView(vault.plugin)
  await view.onOpen()
  const leaf = { view, getContainer: () => ({ doc: document }) }
  const revealLeaf = jest.fn(async () => undefined)
  Object.assign(vault.app.workspace, { getLeavesOfType: () => [leaf], revealLeaf })
  const left = () => Array.from(root.querySelectorAll<HTMLElement>('[data-project]'), el => el.dataset.project)
  const menu = () => root.querySelector<HTMLElement>(`[data-project="${zeta}"] .bot-view__more`)!.click()
  return { ...vault, right, view, root, left, menu, revealLeaf }
}

describe('project menus beside the chats and in the command center', () => {
  test.each([false, true])('the right menu offers only navigation (pinned: %s)', (pinned) => {
    const { plugin, saveSettings } = buildTestVault({ [alpha]: {}, [zeta]: {} })
    plugin.settings.pinnedProjects = pinned ? [zeta] : []
    const right = rightList(plugin)
    right.menu()
    expect(Array.from(document.querySelectorAll('.menu-item-title'), el => el.textContent))
      .toEqual(['View details', 'Open rules', 'Open memory'])
    expect(document.querySelector('.menu-separator')).toBeNull()
    expect(right.notes()).toEqual(pinned ? [goal, zeta, alpha] : [goal, alpha, zeta])
    expect(saveSettings).not.toHaveBeenCalled()
  })

  test.each([['left', 'pin'], ['left', 'brain'], ['right', 'brain']])('a %s menu survives a redraw for %s', async (side, icon) => {
    const { menu, right, root, view, left, saveSettings } = await projectLists()
    const row = () => side === 'left' ? root.querySelector(`[data-project="${zeta}"]`)! : right.row(zeta)
    const open = side === 'left' ? menu : right.menu
    const previous = row()
    open()
    if (side === 'left') view.onAiTaskSettingsChanged()
    else {
      await right.list.refresh()
      right.list.render()
    }
    expect(previous.isConnected).toBe(false)
    expect(row().isConnected).toBe(true)
    menuItem(icon).click()
    await flushAsync()
    if (icon === 'pin') {
      expect(left()[0]).toBe(zeta)
      expect(right.notes()).toEqual([goal, zeta, alpha])
      expect(saveSettings).toHaveBeenCalledTimes(1)
    } else {
      expect(view.getState().project).toBe(zeta)
      expect(root.querySelector('[data-section="memory"].is-targeted')).not.toBeNull()
      expect(saveSettings).not.toHaveBeenCalled()
    }
    await view.onClose()
  })

  test('delete survives a left redraw but cannot act after the project is completed', async () => {
    const { menu, view, app, files } = await projectLists()
    const remove = jest.spyOn(deleteProjectModule, 'confirmAndDeleteProject').mockResolvedValue(false)
    menu()
    view.onAiTaskSettingsChanged()
    menuItem('trash-2').click()
    expect(remove).toHaveBeenCalledTimes(1)
    menu()
    await app.fileManager.processFrontMatter(files.get(zeta)!, fm => { fm.status = 'done' })
    view.onAiTaskSettingsChanged()
    menuItem('trash-2').click()
    expect(remove).toHaveBeenCalledTimes(1)
    await view.onClose()
  })

  test.each(['left', 'right'])('the previous %s menu expires when the list is closed and reopened', async (side) => {
    const { menu, view, right, plugin, saveSettings, revealLeaf } = await projectLists()
    if (side === 'left') {
      menu()
      await view.onClose()
      await view.onOpen()
    } else {
      right.menu()
      right.list.destroy()
      rightList(plugin)
    }
    menuItem(side === 'left' ? 'pin' : 'brain').click()
    expect(revealLeaf).not.toHaveBeenCalled()
    expect(saveSettings).not.toHaveBeenCalled()
    expect(plugin.settings.pinnedProjects).toEqual([])
    await view.onClose()
  })

  test.each([
    [zeta, { status: 'done' }],
    [zeta, { status: ' Completed ' }],
    [zeta, { taskchute_kind: 'project-instructions' }],
    ['Outside/Other.md', {}],
  ] as const)('an unavailable project keeps only the plus button (%s, %j)', (path, frontmatter) => {
    const { plugin } = buildTestVault({ [path]: { frontmatter }, [alpha]: {} })
    const { row, createIn, notes } = rightList(plugin, path)
    expect(notes()).toEqual([goal, alpha, path])
    expect(row(path).querySelectorAll('button')).toHaveLength(1)
    row(path).querySelector('button')!.click()
    expect(createIn).toHaveBeenCalledWith(path)
    expect(row(alpha).querySelectorAll('button')).toHaveLength(2)
  })

  test('the existing heading loses and regains its menu as project status changes', async () => {
    const { right, app, files, view, saveSettings, revealLeaf } = await projectLists()
    right.menu()
    await app.fileManager.processFrontMatter(files.get(zeta)!, fm => { fm.status = 'done' })
    right.list.render()
    menuItem('brain').click()
    expect(revealLeaf).not.toHaveBeenCalled()
    expect(right.row(zeta).querySelectorAll('button')).toHaveLength(1)
    await app.fileManager.processFrontMatter(files.get(zeta)!, fm => { fm.status = 'todo' })
    right.list.render()
    right.menu()
    menuItem('brain').click()
    await flushAsync()
    expect(view.getState().project).toBe(zeta)
    expect(saveSettings).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('metadata changes update just the project button until the chat list closes', async () => {
    const { app, files, plugin } = buildTestVault({ [zeta]: {}, [alpha]: {} })
    const listeners = new Set<(file: TFile) => void>()
    Object.assign(app.metadataCache, {
      on(event: string, listener: (file: TFile) => void) {
        if (event === 'changed') listeners.add(listener)
        return listener
      },
      offref: (listener: (file: TFile) => void) => listeners.delete(listener),
    })
    const { list, row } = rightList(plugin)
    const plus = row(zeta).lastElementChild
    const file = files.get(zeta)!
    await app.fileManager.processFrontMatter(file, fm => { fm.status = 'done' })
    listeners.forEach(listener => listener(file))
    expect(row(zeta).querySelectorAll('button')).toHaveLength(1)
    expect(row(zeta).lastElementChild).toBe(plus)
    expect(row(alpha).querySelectorAll('button')).toHaveLength(2)
    list.destroy()
    expect(listeners.size).toBe(0)
  })

  test('a failed pin save reports the save failure while the pin remains visible', async () => {
    const { menu, right, left, view, saveSettings } = await projectLists()
    jest.mocked(Notice).mockClear()
    saveSettings.mockRejectedValueOnce(new Error('save failed'))
    menu()
    menuItem('pin').click()
    await flushAsync()
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(left()[0]).toBe(zeta)
    expect(right.notes()).toEqual([goal, zeta, alpha])
    expect(Notice).toHaveBeenCalledWith('Could not save it.')
    await view.onClose()
  })

  test('only project headings have a menu before the new chat button', () => {
    const { plugin } = buildTestVault({ [alpha]: {}, [zeta]: {} })
    const { row, createIn, createForGoal } = rightList(plugin)
    expect(row(goal).querySelectorAll('button')).toHaveLength(1)
    row(goal).querySelector('button')!.click()
    expect(createForGoal).toHaveBeenCalledWith(goal, expect.anything())
    expect(row(zeta).querySelectorAll('button')).toHaveLength(2)
    row(zeta).querySelector('button')!.click()
    expect(row(zeta).getAttribute('aria-expanded')).toBe('true')
    expect(createIn).not.toHaveBeenCalled()
    expect(Array.from(document.querySelectorAll('.menu-item-title'), el => el.textContent))
      .toEqual(['View details', 'Open rules', 'Open memory'])
    row(zeta).querySelector<HTMLButtonElement>('button:last-child')!.click()
    expect(createIn.mock.calls).toEqual([[zeta]])
  })

  test.each(['left', 'right'])('opens details, rules and memory from the %s without creating notes or a chat', async (side) => {
    const { view, root, right, menu, app, createSpy, createFolderSpy, saveSettings } = await projectLists()
    const open = side === 'left' ? menu : right.menu
    for (const section of ['rules', 'memory']) {
      open()
      menuItem(section === 'rules' ? 'scroll-text' : 'brain').click()
      await flushAsync()
      expect(view.getState().project).toBe(zeta)
      expect(root.querySelector('[data-section].is-targeted')?.getAttribute('data-section')).toBe(section)
    }
    open()
    menuItem('taskchute-view-projects').click()
    await flushAsync()
    expect(view.getState().project).toBe(zeta)
    expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
    expect(createSpy).not.toHaveBeenCalled()
    expect(createFolderSpy).not.toHaveBeenCalled()
    expect(app.fileManager.processFrontMatter).not.toHaveBeenCalled()
    expect(saveSettings).not.toHaveBeenCalled()
    expect(right.createIn).not.toHaveBeenCalled()
    await view.onClose()
  })

  test.each([false, true])('opens a new command center here (open in another window: %s)', async (elsewhere) => {
    const { app, plugin } = buildTestVault({ [zeta]: {}, [alpha]: {} })
    const right = rightList(plugin)
    const other = document.implementation.createHTMLDocument()
    const { view, root } = mountBotView(plugin)
    const setViewState = jest.fn(() => view.onOpen())
    const leaf = { view, getContainer: () => ({ doc: document }), setViewState }
    const getLeaf = jest.fn(() => leaf)
    const revealLeaf = jest.fn()
    const getLeavesOfType = () => elsewhere ? [{ getContainer: () => ({ doc: other }) }] : []
    Object.assign(app.workspace, { getLeavesOfType, getLeaf, revealLeaf })
    right.menu()
    menuItem('brain').click()
    await new Promise(resolve => window.setTimeout(resolve, 0))
    expect(getLeaf).toHaveBeenCalledWith('tab')
    expect(setViewState).toHaveBeenCalledWith({ type: view.getViewType(), active: true })
    expect(revealLeaf).toHaveBeenCalledWith(leaf)
    expect(view.getState().project).toBe(zeta)
    expect(root.querySelector('[data-section="memory"].is-targeted')).not.toBeNull()
    await view.onClose()
  })

  test.each(['left', 'right'])('rechecks Pro when a %s menu is already open', async (side) => {
    const { right, menu, setLicensed, revealLeaf, view } = await projectLists()
    const open = side === 'left' ? menu : right.menu
    open()
    setLicensed(false)
    menuItem('brain').click()
    await flushAsync()
    expect(view.getState().project).toBeUndefined()
    expect(revealLeaf).not.toHaveBeenCalled()
    open()
    expect(Array.from(document.querySelectorAll('.menu-item-title'), el => el.textContent))
      .toEqual(side === 'left' ? ['View details', 'Pin', 'Hide from the list', 'Delete'] : ['View details'])
    menuItem('taskchute-view-projects').click()
    await flushAsync()
    expect(view.getState().project).toBe(zeta)
    await view.onClose()
  })

  test('pinning on the left updates both lists and keeps projects without chats off the right', async () => {
    const { right, view, plugin, left, menu, saveSettings } = await projectLists()
    const other = rightList(plugin)
    const second = mountBotView(plugin)
    await second.view.onOpen()
    const quiet = 'Projects/Quiet.md'
    let saved = ''
    saveSettings.mockImplementation(async () => { saved = JSON.stringify(plugin.settings) })
    expect(right.notes()).toEqual([goal, alpha, zeta])
    expect(left()).toEqual([alpha, quiet, zeta])
    menu()
    const oldPin = menuItem('pin')
    plugin.settings = { ...plugin.settings, defaultReminderMinutes: 26 }
    oldPin.click()
    expect(left()).toEqual([zeta, alpha, quiet])
    expect(second.root.querySelector<HTMLElement>('[data-project]')?.dataset.project).toBe(zeta)
    expect(right.notes()).toEqual([goal, zeta, alpha])
    expect(other.notes()).toEqual(right.notes())
    oldPin.click()
    expect(saveSettings).toHaveBeenCalledTimes(1)
    plugin.settings = JSON.parse(saved) as TaskChutePluginLike['settings']
    expect(plugin.settings.defaultReminderMinutes).toBe(26)
    expect(rightList(plugin).notes()).toEqual([goal, zeta, alpha])
    menu()
    menuItem('pin-off').click()
    expect(right.notes()).toEqual([goal, alpha, zeta])
    expect(other.notes()).toEqual(right.notes())
    expect(left()).toEqual([alpha, quiet, zeta])
    expect(JSON.parse(saved)).toMatchObject({ pinnedProjects: [], defaultReminderMinutes: 26 })
    expect(saveSettings).toHaveBeenCalledTimes(2)
    await second.view.onClose()
    await view.onClose()
  })

  test('reopened lists get one update, closed lists and other vaults get none', async () => {
    const { right, view, plugin, menu, root } = await projectLists()
    const closed = jest.spyOn(right.list, 'render')
    right.list.destroy()
    await view.onClose()
    await view.onOpen()
    const reopened = rightList(plugin)
    const redraw = jest.spyOn(reopened.list, 'render')
    const unrelated = rightList(buildTestVault({ [zeta]: {}, [alpha]: {} }).plugin)
    const outside = jest.spyOn(unrelated.list, 'render')
    const observer = new MutationObserver(() => undefined)
    observer.observe(root.querySelector('.bot-view__rows')!, { childList: true })
    menu()
    menuItem('pin').click()
    const added = observer.takeRecords().flatMap(record => Array.from(record.addedNodes))
    observer.disconnect()
    expect(added.filter(node => node instanceof HTMLElement && node.dataset.project === zeta)).toHaveLength(1)
    expect(redraw).toHaveBeenCalledTimes(1)
    expect(closed).not.toHaveBeenCalled()
    expect(outside).not.toHaveBeenCalled()
    expect(reopened.notes()).toEqual([goal, zeta, alpha])
    expect(unrelated.notes()).toEqual([goal, alpha, zeta])
    await view.onClose()
  })

  test('a moved heading opens in its new window and rejects the old menu', async () => {
    const { right, app, view, revealLeaf, saveSettings } = await projectLists()
    const other = document.implementation.createHTMLDocument()
    const showProject = jest.fn()
    const destination = { getContainer: () => ({ doc: other }), view: { app, containerEl: other.body, showProject } }
    const source = { getContainer: () => ({ doc: document }), view }
    Object.assign(app.workspace, { getLeavesOfType: () => [source, destination] })
    const heading = right.row(zeta)
    right.menu()
    other.body.appendChild(right.list.el)
    menuItem('brain').click()
    expect(revealLeaf).not.toHaveBeenCalled()
    expect(right.row(zeta)).toBe(heading)
    right.menu()
    expect(menuItem('brain')).not.toBeNull()
    menuItem('brain').click()
    await flushAsync()
    expect(revealLeaf).toHaveBeenCalledWith(destination)
    expect(showProject).toHaveBeenCalledWith(zeta, { tab: 'rules-memory', section: 'memory' })
    expect(view.getState().project).toBeUndefined()
    expect(saveSettings).not.toHaveBeenCalled()
    await view.onClose()
  })

  test.each(['render', 'metadata'])('only a fresh heading opens a same-path replacement after %s', async (update) => {
    const { right, app, files, view, revealLeaf, saveSettings } = await projectLists()
    const previous = right.row(zeta)
    const oldButton = previous.querySelector('button')!
    const other = right.row(alpha)
    const rows = previous.nextElementSibling
    right.menu()
    const old = files.get(zeta)!
    await app.fileManager.trashFile(old)
    const replacement = await app.vault.create(zeta, '')
    expect(replacement).not.toBe(old)
    if (update === 'render') right.list.render()
    else {
      for (const [event, changed] of app.metadataCache.on.mock.calls) {
        if (event === 'changed') changed(replacement)
      }
    }
    menuItem('brain').click()
    oldButton.click()
    expect(document.querySelector('.menu')).toBeNull()
    expect(revealLeaf).not.toHaveBeenCalled()
    expect(previous.isConnected).toBe(false)
    expect(right.row(zeta).isConnected).toBe(true)
    expect(right.row(zeta).nextElementSibling).toBe(rows)
    expect(right.row(alpha)).toBe(other)
    expect(right.row(zeta).querySelectorAll('button')).toHaveLength(2)
    right.menu()
    menuItem('brain').click()
    await flushAsync()
    expect(view.getState().project).toBe(zeta)
    expect(revealLeaf).toHaveBeenCalledTimes(1)
    right.row(zeta).querySelector<HTMLButtonElement>('button:last-child')!.click()
    expect(right.createIn.mock.calls).toEqual([[zeta]])
    expect(saveSettings).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('a replacement needs the same file in the vault lookup and the open project list', async () => {
    const { right, files, app, view, revealLeaf } = await projectLists()
    const stale = right.row(zeta).querySelector('button')!
    await app.fileManager.trashFile(files.get(zeta)!)
    const replacement = await app.vault.create(zeta, '')
    files.set(zeta, Object.assign(new TFile(), { path: zeta, extension: 'md' }))
    right.list.render()
    expect(right.row(zeta).querySelectorAll('button')).toHaveLength(1)
    files.set(zeta, replacement)
    right.list.render()
    expect(right.row(zeta).querySelectorAll('button')).toHaveLength(2)
    stale.click()
    expect(document.querySelector('.menu')).toBeNull()
    right.menu()
    menuItem('brain').click()
    await flushAsync()
    expect(revealLeaf).toHaveBeenCalledTimes(1)
    await view.onClose()
  })

  test.each(['taskchute-view-projects', 'scroll-text', 'brain'])('an old right menu and heading cannot target a replacement via %s', async (icon) => {
    const { right, files, app, saveSettings, view, revealLeaf } = await projectLists()
    right.menu()
    const old = files.get(zeta)!
    await app.fileManager.trashFile(old)
    expect(await app.vault.create(zeta, '')).not.toBe(old)
    menuItem(icon).click()
    right.menu()
    expect(document.querySelector('.menu')).toBeNull()
    expect(revealLeaf).not.toHaveBeenCalled()
    expect(saveSettings).not.toHaveBeenCalled()
    await view.onClose()
  })

  test.each(['replace', 'closed', 'license', 'done'])('rechecks the target after revealing the center (%s)', async (reason) => {
    const { right, files, app, setLicensed, view, revealLeaf } = await projectLists()
    right.menu()
    menuItem('brain').click()
    expect(revealLeaf).toHaveBeenCalledTimes(1)
    if (reason === 'replace') files.set(zeta, Object.assign(new TFile(), { path: zeta }))
    if (reason === 'closed') right.list.el.remove()
    if (reason === 'license') setLicensed(false)
    if (reason === 'done') await app.fileManager.processFrontMatter(files.get(zeta)!, fm => { fm.status = 'done' })
    await flushAsync()
    expect(view.getState().project).toBeUndefined()
    await view.onClose()
  })

  test('does not adopt a replacement while the project screen is opening', async () => {
    const { menu, files, view, root } = await projectLists()
    menu()
    menuItem('brain').click()
    files.set(zeta, Object.assign(new TFile(), { path: zeta }))
    await flushAsync()
    expect(view.getState().project).toBeUndefined()
    expect(root.querySelector('[data-section="memory"].is-targeted')).toBeNull()
    await view.onClose()
  })

  test('a stale left menu cannot open a different file created at the same path', async () => {
    const { app, plugin, files } = buildTestVault({ [zeta]: {} })
    const { view, root } = mountBotView(plugin)
    await view.onOpen()
    root.querySelector<HTMLElement>('[data-project] .bot-view__more')!.click()
    const old = files.get(zeta)!
    await app.fileManager.trashFile(old)
    expect(await app.vault.create(zeta, '')).not.toBe(old)
    document.querySelector<HTMLElement>('.menu-item[data-icon="brain"]')!.click()
    await flushAsync()
    expect(view.getState().project).toBeUndefined()
    expect(root.querySelector('[data-section="memory"].is-targeted')).toBeNull()
    await view.onClose()
  })
})

async function center(host: 'claude' | 'codex') {
  const vault = buildTestVault({ [alpha]: {} })
  const { plugin } = vault
  plugin.app.vault.on('rename', (file, from) => moveConversation(plugin.app, from, file.path))
  plugin.app.vault.on('delete', file => moveConversation(plugin.app, file.path, undefined, plugin.aiTaskManager))
  plugin.settings.aiTaskEnabledHosts = [host]
  Object.assign(plugin.pathManager, { getAiLogsPath: () => 'AI/Logs', getAiLogsMonthPath: () => 'AI/Logs/month' })
  const listeners = new Set<() => void>()
  const threads: ChatThread[] = []
  const receipts: (() => void)[] = []
  const items: ChatItem[] = []
  const chat = {
    host, items, sessionId: 'session',
    options: [],
    commandList: () => ({ source: 'live', commands: [] }),
    coordinatorSettings: () => 'ready',
    get canStop() { return chat.phase.kind === 'working' || chat.phase.kind === 'opening' },
    phase: { kind: 'idle' } as ChatPhase,
    onChange: (cb: () => void) => { listeners.add(cb); return () => listeners.delete(cb) },
    sendCoordinator: jest.fn(({ text, attachments }: ChatDraft, received: () => void) => {
      receipts.push(received)
      items.push({ id: items.length, kind: 'user', text, attachments })
      const { project, id } = open.mock.calls[0][0]
      if (!threads.length) threads.push({ role: 'coordinator', id, project, name: 'Alpha', host, sessionId: chat.sessionId })
      phase({ kind: 'working' })
      return true
    }),
    stopReply: jest.fn(() => phase({ kind: 'idle' })),
  }
  function phase(next: ChatPhase) {
    chat.phase = next
    listeners.forEach(fn => fn())
  }
  const open = jest.fn<typeof chat | undefined, [{ project: string; id: string; host: string; sessionId?: string }]>(() => chat)
  const manager = {
    openCoordinator: open, getChatThreads: () => ({ list: () => threads }),
    getRun: () => undefined, getConversation: () => open.mock.calls.length ? chat : undefined,
    getSessionHistory: () => undefined,
  }
  Object.assign(plugin, { aiTaskManager: manager })
  async function mount(project?: string) {
    const { view, root, chats } = mountBotView(plugin, selection => projectConversation(plugin, selection, jest.fn()))
    chats.canOpen = true
    await view.onOpen()
    const select = async () => {
      const row = project ? `[data-project="${project}"]` : '[data-project]'
      root.querySelector<HTMLElement>(row + ' .bot-view__open')!.click()
      await flushAsync()
    }
    await select()
    const input = () => root.querySelector<HTMLTextAreaElement>('.project-conversation textarea')!
    function write(text: string) {
      input().value = text
      input().dispatchEvent(new Event('input'))
    }
    function submit(text: string) {
      write(text)
      root.querySelector<HTMLButtonElement>('.project-conversation .ai-chat__send')!.click()
    }
    const click = (label: string, index = 0) => Array.from(root.querySelectorAll<HTMLButtonElement>('.project-conversation button'))
      .filter(b => !b.hidden && (b.textContent === label || b.getAttribute('aria-label') === label ||
        (label === 'Send' && b.classList.contains('ai-chat__send') && b.getAttribute('aria-label') === 'Add to waiting messages')))[index].click()
    return { root, view, input, write, submit, select, click }
  }
  return { ...vault, ...await mount(), open, mount, manager, chat, phase, receipts, threads, items }
}

test.each(['claude', 'codex'] as const)('project conversation with %s opens, talks and continues', async host => {
  const { root, view, input, write, submit, select, open, chat, receipts, phase, items } = await center(host)
  expect(root.querySelectorAll('.project-conversation')).toHaveLength(1)
  expect(root.querySelector('.ai-chat__list')).toBeNull()
  write('次の準備を相談したい')
  expect(open).not.toHaveBeenCalled()
  submit('最初に何を決めよう？')
  expect(open).toHaveBeenCalledTimes(1)
  const { id } = open.mock.calls[0][0]
  expect(open.mock.calls[0][0]).toEqual({ host, project: alpha, id })
  expect(id).toMatch(/^ai-run-/)
  items.push({ kind: 'reply', id: 1, text: 'まず日程を決めましょう。' })
  receipts[0]()
  phase({ kind: 'idle' })
  expect(input().value).toBe('')
  expect(root.querySelector('[role=alert]')?.textContent).toBe('')
  view.showProject(alpha, { tab: 'tasks' })
  await flushAsync()
  expect(root.querySelector('[data-tab="tasks"].is-active')).not.toBeNull()
  await select()
  expect(root.querySelector('[role=log]')?.textContent).toContain('まず日程を決めましょう。')
  expect(open).toHaveBeenCalledTimes(1)
  submit('来週の金曜日はどうかな？')
  expect(open.mock.calls[1][0]).toEqual({ id, host, project: alpha, sessionId: 'session' })
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['最初に何を決めよう？', '来週の金曜日はどうかな？'])
  await view.onClose()
})

describe('coordinator delivery and recovery', () => {
  test.each(['signIn', 'interrupted', 'unavailable', 'throw'] as const)('holds the first request after %s', async reason => {
    const { phase, chat, submit, open, view, mount } = await center('claude')
    if (reason === 'signIn') phase({ kind: 'signIn', state: 'choosing', methods: [] })
    if (reason === 'interrupted') phase({ kind: 'interrupted' })
    if (reason === 'unavailable') open.mockReturnValueOnce(undefined)
    if (reason === 'throw') open.mockImplementationOnce(() => { throw new Error('offline') })
    submit('first draft')
    phase({ kind: 'idle' })
    await view.onClose()
    const again = await mount()
    expect(again.root.textContent).toContain('first draft')
    expect(chat.sendCoordinator).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledTimes(1)
    await again.view.onClose()
  })

  test.each(['stop', 'close', 'disable', 'replace', 'crash'] as const)('without a receipt, %s keeps incomplete output, the unconfirmed row and draft', async action => {
    const { view, chat, plugin, phase, mount, items, submit, write, click } = await center('codex')
    submit('before receipt')
    items.push({ id: 1, kind: 'reply', text: 'partial reply' })
    phase({ kind: 'working' })
    write('still composing')
    if (action === 'stop') click('Stop')
    if (action === 'disable') {
      plugin.settings.aiTaskEnabled = false
      view.onAiTaskSettingsChanged()
      plugin.settings.aiTaskEnabled = true
    }
    if (action === 'replace' || action === 'crash') Object.assign(plugin, { aiTaskLifecycleGeneration: 2 })
    if (action !== 'crash') await view.onClose()
    phase({ kind: 'idle' })
    const again = await mount()
    expect(again.input().value).toBe('still composing')
    expect(again.root.querySelector('[role=log]')?.textContent).toContain('partial reply')
    expect(again.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('before receipt')
    expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
    await again.view.onClose()
    if (action === 'crash') await view.onClose()
  })

  test('discard A during opening does not send B when ready', async () => {
    const { submit, click, phase, chat, root, view } = await center('claude')
    jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValue(true)
    phase({ kind: 'opening' })
    submit('A')
    submit('B')
    click('Discard')
    await flushAsync()
    phase({ kind: 'idle' })
    expect(chat.sendCoordinator).not.toHaveBeenCalled()
    expect(root.querySelectorAll('.ai-chat__end .ai-chat__item')).toHaveLength(1)
    click('Send now')
    expect(chat.sendCoordinator.mock.calls.map(([d]) => d.text)).toEqual(['B'])
    await view.onClose()
  })

  test('the old window cannot send after takeover, even while waiting for the initial connection', async () => {
    const { submit, write, mount, chat, phase, view } = await center('codex')
    phase({ kind: 'opening' })
    submit('A')
    write('B')
    const other = await mount()
    expect(other.input().readOnly).toBe(true)
    expect(other.input().value).toBe('B')
    other.click('Take over here')
    other.write('B edited')
    phase({ kind: 'idle' })
    submit('old')
    expect(chat.sendCoordinator).not.toHaveBeenCalled()
    other.click('Send now')
    expect(chat.sendCoordinator.mock.calls.map(([d]) => d.text)).toEqual(['A'])
    expect(other.input().value).toBe('B edited')
    await view.onClose()
    await other.view.onClose()
  })

  test('only the active row is sending until the reply ends without a receipt', async () => {
    const { submit, phase, root, view, chat } = await center('claude')
    const rows = () => root.querySelectorAll('.ai-chat__end .ai-chat__item')
    submit('first')
    submit('second')
    expect(Array.from(root.querySelectorAll('.ai-chat__user-text'), el => el.textContent)).toEqual(['first'])
    expect(rows()).toHaveLength(1)
    expect(rows()[0].textContent).toContain('second')
    expect(rows()[0].textContent).toContain('Not sent')
    expect(rows()[0].textContent).toContain('Discard')
    phase({ kind: 'idle' })
    expect(rows()[0].textContent).toContain('Delivery unconfirmed')
    expect(rows()[0].textContent).toContain('Resend')
    expect(rows()[0].textContent).toContain('Discard')
    expect(rows()[1].textContent).toContain('Not sent')
    expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
    await view.onClose()
  })

  test('resending needs fresh duplicate consent and a late receipt cannot clear another attempt', async () => {
    const { submit, phase, chat, receipts, click, root, view } = await center('claude')
    submit('pending')
    phase({ kind: 'idle' })
    const confirm = jest.spyOn(confirmations, 'showConfirmModal').mockImplementation(async (_app, opts) => !opts.title.includes('duplicate'))
    click('Resend')
    await flushAsync()
    expect(confirm.mock.calls.at(-1)?.[1].title).toContain('duplicate')
    expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
    confirm.mockResolvedValue(true)
    click('Resend')
    await flushAsync()
    expect(chat.sendCoordinator).toHaveBeenCalledTimes(2)
    phase({ kind: 'idle' })
    receipts[0]()
    expect(root.textContent).toContain('Delivery unconfirmed')
    receipts[1]()
    expect(root.textContent).not.toContain('Delivery unconfirmed')
    await view.onClose()
  })

  test('failed save preserves the input on screen and blocks submission', async () => {
    const { app, submit, input, root, open, view } = await center('claude')
    app.saveLocalStorage.mockImplementationOnce(() => { throw new Error('full') })
    submit('cannot lose this')
    expect(input().value).toBe('cannot lose this')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Not saved')
    expect(open).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('a deleted project needs an explicit choice to continue even when timestamps match', async () => {
    const { app, write, mount, view, renameFileInVault, open } = await center('codex')
    write('original')
    await view.onClose()
    const file = renameFileInVault(alpha, zeta)
    const renamed = await mount()
    expect(renamed.input().value).toBe('original')
    expect(renamed.input().readOnly).toBe(false)
    renamed.write('after rename')
    await renamed.view.onClose()
    await app.fileManager.trashFile(file)
    const replacement = await app.vault.create(zeta, '')
    replacement.stat.ctime = file.stat.ctime
    const observer = await mount()
    const other = await mount()
    expect(other.input().readOnly).toBe(true)
    other.click('Send')
    expect(open).not.toHaveBeenCalled()
    expect(other.root.textContent).toContain('Continue the previous conversation')
    other.click('Continue the previous conversation')
    await flushAsync()
    expect(other.input().value).toBe('after rename')
    expect(other.input().readOnly).toBe(false)
    expect(observer.input().readOnly).toBe(true)
    expect(observer.input().value).toBe('after rename')
    expect(open).not.toHaveBeenCalled()
    await observer.view.onClose()
    await other.view.onClose()
    const continued = await mount()
    expect(continued.input().value).toBe('after rename')
    expect(continued.root.textContent).not.toContain('Continue the previous conversation')
    await continued.view.onClose()
  })

  test.each(['role', 'host', 'id', 'two'] as const)('conflicting %s prevents sending the saved draft', async conflict => {
    const { submit, write, receipts, phase, mount, threads, view, open } = await center('claude')
    submit('first')
    receipts[0]()
    phase({ kind: 'idle' })
    write('preserved')
    await view.onClose()
    if (conflict === 'role') threads[0].role = 'asked'
    if (conflict === 'host') threads[0].host = 'codex'
    if (conflict === 'id') threads[0].id = 'different'
    if (conflict === 'two') threads.push({ ...threads[0], sessionId: 'another' })
    const again = await mount()
    expect(again.input().value).toBe('preserved')
    expect(again.input().readOnly).toBe(true)
    again.click('Send')
    expect(open).toHaveBeenCalledTimes(1)
    await again.view.onClose()
  })
})

async function attachImage(root: HTMLElement, name: string, row?: number) {
  const field = row === undefined ? '.ai-chat__composer' : '.ai-chat__end .ai-chat__item'
  const picker = root.querySelectorAll(field)[row ?? 0].querySelector<HTMLInputElement>('input[type=file]')!
  const file = new File([name], name, { type: 'image/png' })
  Object.defineProperty(file, 'arrayBuffer', { value: async () => Uint8Array.from(name, ch => ch.charCodeAt(0)).buffer })
  Object.defineProperty(picker, 'files', { value: [file], configurable: true })
  const done = new Promise<void>(resolve => {
    const observer = new MutationObserver(() => {
      if (root.textContent?.includes(name) || root.querySelector('img')?.alt === name) { observer.disconnect(); resolve() }
    })
    observer.observe(root, { subtree: true, childList: true })
  })
  picker.dispatchEvent(new Event('change'))
  await done
}

test('an edited image marker survives reload, only the row with its own new image can send', async () => {
  const { view, root, write, mount, app, open, chat } = await center('claude')
  write('first')
  await attachImage(root, 'private.png')
  write('first edited')
  expect(JSON.stringify(app.saveLocalStorage.mock.calls)).not.toContain('private.png')
  expect(JSON.stringify(app.saveLocalStorage.mock.calls)).not.toContain(btoa('private.png'))
  await view.onClose()
  const again = await mount()
  expect(again.input().value).toBe('first edited')
  expect(again.root.textContent).toContain('Attach the image again')
  again.submit('edited again')
  expect(open).not.toHaveBeenCalled()
  again.write('second')
  await attachImage(again.root, 'second.png')
  again.click('Send')
  await again.view.onClose()
  const both = await mount()
  await attachImage(both.root, 'only-second.png', 1)
  both.click('Send now', 0)
  expect(open).not.toHaveBeenCalled()
  both.click('Send now', 1)
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft)).toEqual([{
    text: 'second', attachments: [{ kind: 'image', name: 'only-second.png', mimeType: 'image/png', data: btoa('only-second.png') }],
  }])
  await both.view.onClose()
})

test.each([false, true])('checks the selected note again when the connection is ready, replaced=%s', async replaced => {
  const { view, root, input, write, click, phase, app, chat } = await center('codex')
  const file = await app.vault.create('Brief.md', 'example')
  Object.assign(app.workspace, { getActiveFile: () => file, getLastOpenFiles: () => [] })
  Object.assign(app.vault, { getRoot: () => file.parent })
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = jest.fn()
  try {
    write('read @Brief')
    root.querySelector<HTMLElement>('.ai-chat__slash-row')!.dispatchEvent(new MouseEvent('mousedown'))
    expect(input().value).toContain('Brief')
    phase({ kind: 'opening' })
    click('Send')
    if (replaced) await app.vault.create('Brief.md', 'replacement')
    phase({ kind: 'idle' })
    if (replaced) {
      expect(chat.sendCoordinator).not.toHaveBeenCalled()
      expect(root.textContent).toContain('Attachments cannot be verified')
    } else expect(chat.sendCoordinator.mock.calls[0][0].attachments).toEqual([{ kind: 'note', path: 'Brief.md', name: 'Brief' }])
  } finally {
    HTMLElement.prototype.scrollIntoView = scroll
    await view.onClose()
  }
})

test('a session that disappeared after a confirmed turn cannot become a new chat', async () => {
  const { submit, receipts, phase, manager, threads, view, mount, open } = await center('claude')
  submit('confirmed')
  receipts[0]()
  phase({ kind: 'idle' })
  await view.onClose()
  threads.pop()
  manager.getConversation = () => undefined
  const again = await mount()
  again.submit('must stay here')
  expect(open).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

test('the last reply is read directly from the session file after restarting, without an AI launch', async () => {
  const { submit, receipts, phase, manager, view, mount, open } = await center('claude')
  submit('before restart')
  receipts[0]()
  phase({ kind: 'idle' })
  await view.onClose()
  Object.assign(manager, {
    getConversation: () => undefined,
    getSessionHistory: () => ({ history: { refresh: jest.fn(), page: () => ({ items: [{ host: 'claude', id: 'session' }] }) } }),
    readPastChat: () => ({ items: [{ kind: 'reply', id: 1, text: 'from history' }] }),
  })
  const again = await mount()
  expect(again.root.querySelector('[role=log]')?.textContent).toBe('from history')
  expect(open).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

test.each(['Continue the previous conversation', 'Start a new conversation'])('after restart the previous reply stays readable when choosing %s', async choice => {
  const { submit, receipts, phase, app, view, manager, mount, open } = await center('claude')
  submit('before restart')
  receipts[0]()
  phase({ kind: 'idle' })
  await view.onClose()
  await app.fileManager.trashFile(app.vault.getFileByPath(alpha)!)
  await app.vault.create(alpha, '')
  Object.assign(manager, {
    getConversation: () => undefined,
    getSessionHistory: () => ({ history: { refresh: jest.fn(), page: () => ({ items: [{ host: 'claude', id: 'session' }] }) } }),
    readPastChat: () => ({ items: [{ kind: 'reply', id: 1, text: 'from history' }] }),
  })
  const next = await mount()
  next.click(choice)
  await flushAsync()
  const old = next.root.querySelector<HTMLDetailsElement>('.project-conversation details')
  if (choice.startsWith('Start')) {
    expect(next.root.querySelector('[role=log]')?.textContent).toBe('')
    old!.open = true
    old!.dispatchEvent(new Event('toggle'))
    await flushAsync()
  } else expect(old).toBeNull()
  expect((old ?? next.root.querySelector('[role=log]'))?.textContent).toContain('from history')
  expect(open).toHaveBeenCalledTimes(1)
  await next.view.onClose()
})

/** What the agent's own file ends in; only its agent can tell what was said. */
interface PastPermission { mode?: string | Error; version: number; at?: number }

function historyEndingIn(host: 'claude' | 'codex', record: PastPermission): AgentSessionHistory {
  const file = { host, id: 'session-1', path: '/session-1.jsonl', mtimeMs: 1 }
  const fs = {
    homeDirectory: () => '/home/me', listEntries: async () => [], readRange: async () => '',
    stat: async (path: string) => ({ size: record.version, mtimeMs: 1, isDirectory: !path.endsWith('.jsonl') }),
  }
  return new AgentSessionHistory(fs, new Map([[host, {
    listFiles: async () => [{ ...file, size: record.version }],
    lastMessageAt: async () => 1,
    summarize: async () => ({ ...file, cwd: '/vault', title: 'start' }),
    lastMode: async () => {
      if (record.mode instanceof Error) throw record.mode
      return { mode: record.mode, at: record.at ?? 1 }
    },
    conversationUpdates: async () => null,
    resumeArgs: () => [],
  }]]), new SessionArchiveStore({}))
}

async function throughManager(host: 'claude' | 'codex', instructions?: () => Promise<string>, record?: PastPermission) {
  const { view, mount, plugin, app, renameFileInVault } = await center(host)
  await view.onClose()
  const device = new Device()
  device.mode = 'chat'
  device.app = plugin.app
  Object.assign(app, device.storage())
  Object.assign(app.vault.adapter, { getBasePath: () => '/vault' })
  device.more = () => ({ chatThreads: new ChatThreadStore(device.storage()), ...(record && { sessionHistory: historyEndingIn(host, record) }) })
  async function launch(setUp?: (client: FakeAcpClient, index: number) => void, checkSetup?: NonNullable<Parameters<typeof fakeConversation>[0]>['checkSetup']) {
    const win = device.openWindow()
    win.deps.chat!.createConversation = options => fakeConversation({
      ...options,
      ...(instructions && { instructions }),
      ...(checkSetup && { checkSetup }),
      history: [
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'start' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'response' } },
      ],
      setUp(client) {
        Object.defineProperty(client, 'currentSessionId', { get: () => client.sessions.length ? 'session-1' : null })
        client.startingMode = startingModeOf(options)
        setUp?.(client, win.agents.length)
        win.agents.push(client)
      },
    }).chat
    plugin.aiTaskManager = win.manager
    return { ...await mount(), manager: win.manager, agents: win.agents }
  }
  return { device, launch, mount, app, renameFileInVault, plugin }
}

test.each(['claude', 'codex'] as const)('%s project screen delivers through the manager, then reopens after reload', async host => {
  const { launch } = await throughManager(host, undefined, { mode: host === 'claude' ? 'auto' : 'agent', version: 1 })
  const first = await launch()
  first.write('start')
  await flush()
  expect(first.agents).toHaveLength(0)
  first.click('Send')
  await flush()
  expect(first.agents).toHaveLength(1)
  expect(first.agents[0].lastPrompt).toBe('start')
  first.agents[0].say('response')
  first.agents[0].finish()
  await flush()
  expect(first.root.querySelector('[role=alert]')?.textContent).toBe('')
  expect(first.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  const id = first.manager.getChatThreads()?.list()[0].id
  expect(id).toMatch(/^ai-run-/)
  await first.view.onClose()
  first.manager.prepareForRendererReload()
  const next = await launch()
  expect(next.agents).toHaveLength(0)
  expect(next.root.querySelector('[role=log]')?.textContent).toContain('response')
  next.submit('continue')
  await flush()
  expect(next.agents).toHaveLength(1)
  expect(next.agents[0].sessions).toEqual(['session-1'])
  expect(next.agents[0].lastPrompt).toBe('continue')
  expect(next.manager.getChatThreads()?.list().map(t => t.id)).toEqual([id])
  next.agents[0].finish()
  await flush()
  expect(next.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  await next.view.onClose()
  next.manager.dispose()
})

describe.each([
  { host: 'claude', asks: 'default', wide: 'auto', all: 'bypassPermissions' },
  { host: 'codex', asks: 'workspace-write', wide: 'agent', all: 'agent-full-access' },
] as const)('a past project chat of $host', ({ host, asks, wide, all }) => {
  const names = host === 'claude' ? { default: 'Manual', auto: 'Auto', bypassPermissions: 'Bypass permissions' }
    : { 'workspace-write': 'Workspace access', agent: 'Auto review', 'agent-full-access': 'Full access' }
  const nameOf = (mode: string) => names[mode as keyof typeof names] as string

  async function past(mode: string | Error | undefined, setUp?: (client: FakeAcpClient) => void) {
    const record: PastPermission = { mode, version: 1 }
    const { device, launch } = await throughManager(host, undefined, record)
    const first = await launch()
    first.submit('start')
    await flush()
    first.agents[0].say('response')
    first.agents[0].finish()
    await flush()
    await first.view.onClose()
    first.manager.prepareForRendererReload()
    const told: [unknown, string][] = []
    const open = async () => {
      const next = await launch(client => {
        client.configOptions = [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: wide,
          options: Object.entries(names).map(([value, name]) => ({ value, name })) }]
        const prompt = client.prompt.bind(client)
        client.prompt = (...args) => {
          const result = prompt(...args)
          told.push([client.configOptions[0].currentValue, client.lastPrompt])
          return result
        }
        setUp?.(client)
      })
      await flush()
      expect(next.agents).toHaveLength(0)
      return {
        ...next, record, told, device,
        trigger: () => next.root.querySelector<HTMLElement>('.ai-chat-mode__trigger')!,
        waiting: () => Array.from(next.root.querySelectorAll('.ai-chat__end .ai-chat__queued-text'), el => el.textContent),
        alert: () => next.root.querySelector('[role=alert]')?.textContent,
        async say(text: string) {
          next.submit(text)
          await flush()
        },
        async reopen() {
          await next.view.onClose()
          next.manager.prepareForRendererReload()
          return open()
        },
        async end() {
          await next.view.onClose()
          next.manager.dispose()
        },
      }
    }
    return open()
  }

  test.each([['asks', asks], ['all', all]])('shows the permission it was in and goes on in it: %s', async (_name, mode) => {
    const { trigger, told, say, waiting, end } = await past(mode)
    expect(trigger().textContent).toBe(nameOf(mode))
    expect(trigger().matches('.is-danger')).toBe(mode === all)
    await say('next')
    expect(told).toEqual([[mode, 'next']])
    expect(waiting()).toEqual([])
    await end()
  })

  test.each(['refused', 'unchanged'])('hands nothing over when that permission cannot be taken over: %s', async how => {
    const { trigger, told, say, waiting, alert, click, agents, end } = await past(asks, client => {
      client.setConfigOption = async () => { if (how === 'refused') throw new AcpRequestError(-32602, 'Not allowed') }
    })
    await say('first')
    expect(told).toEqual([])
    expect(waiting()).toEqual(['first'])
    expect(trigger().textContent).toBe(nameOf(wide))
    expect(alert()).toContain(`permissions started as ${nameOf(wide)}, not ${nameOf(asks)}`)
    click('Send now')
    await flush()
    expect(told).toEqual([[wide, 'first']])
    agents[0].finish()
    await flush()
    await say('second')
    expect(told).toEqual([[wide, 'first'], [wide, 'second']])
    await end()
  })

  test('says once why a message is held, and no more once it was sent', async () => {
    const { root, told, say, alert, click, agents, end } = await past(asks, client => { client.setConfigOption = async () => {} })
    await say('first')
    const held = () => root.textContent?.split('permissions started as').length
    expect(held()).toBe(2)
    click('Send now')
    await flush()
    agents[0].finish()
    await flush()
    expect([told, alert(), held()]).toEqual([[[wide, 'first']], '', 1])
    await end()
  })

  test.each(['not written down', 'not readable'])('says and asks for its narrow permission when the last one is %s', async why => {
    const { trigger, root, told, say, waiting, end } = await past(why === 'not readable' ? new Error('EACCES') : undefined)
    expect(trigger().textContent).toBe(nameOf(asks))
    expect(root.textContent).not.toContain('Not connected')
    await say('first')
    expect(told).toEqual([[asks, 'first']])
    expect(waiting()).toEqual([])
    expect(trigger().textContent).toBe(nameOf(asks))
    await end()
  })

  test.each(['refused', 'unchanged'])('hands nothing over when the last one is not known and the narrow one is %s', async how => {
    const { trigger, told, say, waiting, alert, end } = await past(undefined, client => {
      client.setConfigOption = async () => { if (how === 'refused') throw new AcpRequestError(-32602, 'Not allowed') }
    })
    await say('first')
    expect(told).toEqual([])
    expect(waiting()).toEqual(['first'])
    expect(trigger().textContent).toBe(nameOf(wide))
    expect(alert()).toContain(`permissions started as ${nameOf(wide)}, not ${nameOf(asks)}`)
    await end()
  })

  test('a permission changed in another window is not passed by', async () => {
    const { record, trigger, told, say, waiting, end } = await past(asks)
    Object.assign(record, { mode: wide, version: 2 })
    expect(trigger().textContent).toBe(nameOf(asks))
    await say('first')
    expect(told).toEqual([])
    expect(waiting()).toEqual(['first'])
    expect(trigger().textContent).toBe(nameOf(wide))
    await end()
  })

  const choose = async (trigger: HTMLElement, mode: string) => {
    trigger.click()
    Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row')).find(row => row.querySelector('span > span')?.textContent === nameOf(mode))!.click()
    await flush()
  }

  test.each([[asks, wide], [wide, asks]])('a permission chosen before connecting starts nothing and is what the row goes out in: %s to %s', async (was, chosen) => {
    const { trigger, told, say, waiting, agents, end } = await past(was)
    await choose(trigger(), chosen)
    expect(trigger().textContent).toBe(nameOf(chosen))
    expect(agents).toHaveLength(0)
    await say('next')
    expect(told).toEqual([[chosen, 'next']])
    expect(waiting()).toEqual([])
    await end()
  })

  test.each(['connected', 'not connected'])('the permission chosen last is the one it goes on in once it is opened again: %s', async when => {
    const first = await past(wide)
    if (when === 'connected') {
      first.trigger().click()
      document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
      await flush()
      expect(first.agents).toHaveLength(1)
      expect(first.trigger().textContent).toBe(nameOf(wide))
    }
    await choose(first.trigger(), asks)
    const { trigger, told, say, waiting, end } = await first.reopen()
    expect(trigger().textContent).toBe(nameOf(asks))
    await say('two')
    expect(told).toEqual([[asks, 'two']])
    expect(waiting()).toEqual([])
    await end()
  })

  test('a row that waits since its chat started in a wider permission than chosen is not handed over once it is opened again', async () => {
    const first = await past(wide, client => { client.setConfigOption = async () => { throw new AcpRequestError(-32602, 'Not allowed') } })
    await choose(first.trigger(), asks)
    await first.say('one')
    expect(first.waiting()).toEqual(['one'])
    const { trigger, told, waiting, alert, click, end } = await first.reopen()
    expect(trigger().textContent).toBe(nameOf(asks))
    click('Send now')
    await flush()
    expect(told).toEqual([])
    expect(waiting()).toEqual(['one'])
    expect(trigger().textContent).toBe(nameOf(wide))
    expect(alert()).toContain(`permissions started as ${nameOf(wide)}, not ${nameOf(asks)}`)
    await end()
  })

  test('full access is chosen before connecting only once it was confirmed', async () => {
    const { trigger, told, say, agents, end } = await past(asks)
    await choose(trigger(), all)
    expect(trigger().textContent).toBe(nameOf(asks))
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!.click()
    await flush()
    expect(trigger().textContent).toBe(nameOf(all))
    expect(trigger().matches('.is-danger')).toBe(true)
    expect(agents).toHaveLength(0)
    await say('next')
    expect(told).toEqual([[all, 'next']])
    await end()
  })

  test('a new one starts in the permission chosen for it', async () => {
    const { launch } = await throughManager(host)
    const { root, submit, agents, view, manager } = await launch(client => {
      client.configOptions = [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: wide,
        options: Object.entries(names).map(([value, name]) => ({ value, name })) }]
    })
    const trigger = () => root.querySelector<HTMLElement>('.ai-chat-mode__trigger')!
    await choose(trigger(), asks)
    expect(trigger().textContent).toBe(nameOf(asks))
    expect(agents).toHaveLength(0)
    submit('start')
    await flush()
    expect(agents[0].lastPrompt).toBe('start')
    expect(agents[0].configOptions[0].currentValue).toBe(asks)
    expect(trigger().textContent).toBe(nameOf(asks))
    await view.onClose()
    manager.dispose()
  })

  test.each([true, false])('connecting sends nothing and does not widen it (possible=%s)', async possible => {
    const { trigger, told, say, waiting, agents, end } = await past(asks, client => {
      if (!possible) client.setConfigOption = async () => { throw new AcpRequestError(-32602, 'Not allowed') }
    })
    trigger().click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
    await flush()
    expect(agents).toHaveLength(1)
    expect(told).toEqual([])
    expect(trigger().textContent).toBe(nameOf(possible ? asks : wide))
    await say('first')
    expect(told).toEqual(possible ? [[asks, 'first']] : [])
    expect(waiting()).toEqual(possible ? [] : ['first'])
    await end()
  })
})

test.each(['stop', 'close', 'disable', 'reload'] as const)('real manager and project screen keep one local copy after %s', async how => {
  const { device, launch } = await throughManager('codex')
  const first = await launch()
  first.submit('still unconfirmed')
  await flush()
  first.agents[0].say('part of an answer')
  first.write('text in progress')
  if (how === 'stop') first.click('Stop')
  if (how === 'close') await first.view.onClose()
  if (how === 'disable') first.manager.dispose()
  if (how === 'reload') first.manager.prepareForRendererReload()
  first.agents[0].finish()
  await flush()
  if (how === 'stop' || how === 'close') first.manager.dispose()
  if (how !== 'close') await first.view.onClose()
  expect(first.agents[0].prompts).toHaveLength(1)
  for (const text of ['still unconfirmed', 'text in progress']) {
    expect([...device.stored].filter(([, value]) => JSON.stringify(value)?.includes(text)).map(([key]) => key))
      .toEqual([how === 'close' && text === 'still unconfirmed'
        ? 'taskchute-plus.ai-run-session-state.v1' : 'taskchute-plus.conversations.v1'])
  }
  const next = await launch()
  expect(next.input().value).toBe('text in progress')
  expect(next.root.querySelector('[role=log]')?.textContent).toContain('part of an answer')
  const waiting = next.root.querySelector('.ai-chat__end .ai-chat__item')
  if (how === 'close') {
    expect(waiting).toBeNull()
    expect(next.root.querySelector('[role=log]')?.textContent).toContain('still unconfirmed')
  } else expect(waiting?.textContent).toContain('still unconfirmed')
  expect(next.agents).toHaveLength(0)
  await next.view.onClose()
  next.manager.dispose()
})

test.each(['close', 'takeover', 'editing'] as const)('a verified receipt after %s updates the current window without disturbing its editor', async scenario => {
  const { launch, mount } = await throughManager('claude')
  const first = await launch()
  first.submit('sent once')
  await flush()
  first.submit('still waiting')
  first.write('a draft')
  if (scenario === 'close') await first.view.onClose()
  const other = await mount()
  if (scenario !== 'close') other.click('Take over here')
  expect(other.input().readOnly).toBe(false)
  if (scenario === 'editing') other.write('edited in second window')
  const input = other.input()
  const text = input.value
  input.focus()
  input.setSelectionRange(1, 4, 'backward')
  first.agents[0].say('got it')
  first.agents[0].finish()
  await flush()
  const waiting = () => Array.from(other.root.querySelectorAll('.ai-chat__end .ai-chat__queued-text'), el => el.textContent)
  expect(waiting()).toEqual(['still waiting'])
  expect(document.activeElement).toBe(input)
  expect([input.value, input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([text, 1, 4, 'backward'])
  expect(other.input().readOnly).toBe(false)
  if (scenario !== 'close') expect(first.input().readOnly).toBe(true)
  other.write(text + '!')
  expect(other.input().readOnly).toBe(false)
  await other.view.onClose()
  if (scenario !== 'close') await first.view.onClose()
  const again = await mount()
  expect(again.input().value).toBe(text + '!')
  expect(again.root.querySelectorAll('.ai-chat__end .ai-chat__item')).toHaveLength(1)
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('still waiting')
  expect(first.agents).toHaveLength(1)
  expect(first.agents[0].prompts).toHaveLength(1)
  await again.view.onClose()
  first.manager.dispose()
})

test.each(['run', 'session', 'host', 'role', 'file'] as const)('a receipt for a different %s cannot remove the original row', async change => {
  const { view, submit, chat, manager, receipts, threads, mount, app } = await center('codex')
  submit('protect this')
  await view.onClose()
  if (change === 'run') manager.getConversation = () => ({ ...chat })
  if (change === 'session') chat.sessionId = threads[0].sessionId = 'different'
  if (change === 'host') threads[0].host = 'claude'
  if (change === 'role') threads[0].role = 'asked'
  if (change === 'file') await app.vault.create(alpha, 'other file')
  receipts[0]()
  const again = await mount()
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('protect this')
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

test('a receipt for a discarded row cannot clear the waiting row', async () => {
  const { view, submit, chat, receipts, click, mount, phase } = await center('codex')
  jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValue(true)
  submit('discarded')
  submit('waiting')
  phase({ kind: 'idle' })
  click('Discard')
  await flushAsync()
  await view.onClose()
  receipts[0]()
  const again = await mount()
  expect(again.root.querySelectorAll('.ai-chat__end .ai-chat__item')).toHaveLength(1)
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('waiting')
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

test('a receipt follows a renamed project only while the original note is still present', async () => {
  const { view, submit, chat, receipts, threads, renameFileInVault, mount } = await center('claude')
  submit('first')
  await view.onClose()
  renameFileInVault(alpha, zeta)
  threads[0].project = zeta
  expect(chat.stopReply).not.toHaveBeenCalled()
  receipts[0]()
  const again = await mount()
  expect(again.root.querySelector('[role=log]')?.textContent).toContain('first')
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

test('a receipt does not overwrite an edit that could not be saved', async () => {
  const { app, submit, write, receipts, input, root, view, mount, chat } = await center('claude')
  submit('verified')
  write('last saved')
  app.saveLocalStorage.mockImplementationOnce(() => { throw new Error('full') })
  write('copy this first')
  input().setSelectionRange(1, 5)
  receipts[0]()
  expect(input().value).toBe('copy this first')
  expect([input().selectionStart, input().selectionEnd]).toEqual([1, 5])
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Not saved')
  expect(root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  await view.onClose()
  const again = await mount()
  expect(again.input().value).toBe('last saved')
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

test.each(['read', 'write'] as const)('a failed receipt %s keeps the row on screen and never sends again', async failure => {
  const { app, submit, write, receipts, root, view, chat } = await center('claude')
  submit('not yet recorded')
  write('keep this')
  if (failure === 'read') app.loadLocalStorage.mockImplementationOnce(() => { throw new Error('offline') })
  else {
    const save = app.saveLocalStorage.getMockImplementation()!
    app.saveLocalStorage.mockImplementation((key, data) => {
      if (key === 'taskchute-plus.conversations.v1') throw new Error('disk full')
      save(key, data)
    })
  }
  receipts[0]()
  if (failure === 'write') expect(app.saveLocalStorage.mock.calls.at(-1)?.[0]).toBe('taskchute-plus.conversations.v1')
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Not saved')
  expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('not yet recorded')
  expect(root.querySelector('textarea')?.value).toBe('keep this')
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await view.onClose()
})

test('a failed receipt write retries the proof on reopen without another delivery', async () => {
  const { app, submit, write, receipts, root, phase, view, chat, mount } = await center('codex')
  submit('first')
  receipts[0]()
  phase({ kind: 'idle' })
  submit('second')
  write('keep this text')
  app.saveLocalStorage.mockImplementationOnce(() => { throw new Error('full') })
  receipts[1]()
  expect(app.saveLocalStorage.mock.calls.at(-1)?.[0]).toBe('taskchute-plus.conversations.v1')
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Not saved')
  expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('second')
  phase({ kind: 'idle' })
  await view.onClose()
  const again = await mount()
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  expect(again.input().value).toBe('keep this text')
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['first', 'second'])
  await again.view.onClose()
})

test('clearing the last row after takeover keeps the old window read-only', async () => {
  const { submit, chat, receipts, phase, input, view, mount } = await center('codex')
  submit('the only row')
  const second = await mount()
  second.click('Take over here')
  receipts[0]()
  phase({ kind: 'idle' })
  expect(second.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  expect(second.input().readOnly).toBe(false)
  expect(input().readOnly).toBe(true)
  submit('from the old window')
  second.submit('from the owner')
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['the only row', 'from the owner'])
  await view.onClose()
  await second.view.onClose()
})

test('second open window sees the first reservation and can take it over before typing', async () => {
  const first = await center('claude')
  const second = await first.mount()
  first.write('first words')
  await flush()
  expect(second.input().value).toEqual('first words')
  expect(second.input().readOnly).toBe(true)
  second.click('Take over here')
  second.write('first words revised')
  expect(first.input().readOnly).toBe(true)
  expect(second.input().readOnly).toBe(false)
  expect(first.open).not.toHaveBeenCalled()
  expect(first.input().value).toBe('first words revised')
  first.click('Send')
  expect(first.chat.sendCoordinator).not.toHaveBeenCalled()
  await first.view.onClose()
  await second.view.onClose()
})

test('clearing a new reservation and writing again updates all observers without stealing ownership', async () => {
  const first = await center('codex')
  const second = await first.mount()
  const third = await first.mount()
  first.write('one')
  first.write('one plus')
  expect(second.input().value).toBe('one plus')
  first.write('')
  expect(second.input().value).toBe('')
  first.write('two')
  expect(first.input().readOnly).toBe(false)
  expect(second.input().value).toBe('two')
  expect(third.input().value).toBe('two')
  third.click('Take over here')
  third.write('three')
  expect([first.input().readOnly, second.input().readOnly, third.input().readOnly]).toEqual([true, true, false])
  expect([first.input().value, second.input().value]).toEqual(['three', 'three'])
  expect(first.open).not.toHaveBeenCalled()
  await first.view.onClose()
  await second.view.onClose()
  await third.view.onClose()
})

test('a reservation never overwrites unsaved text in another previously empty window', async () => {
  const first = await center('claude')
  const second = await first.mount()
  second.input().value = 'my edit'
  second.input().setSelectionRange(1, 4)
  first.write('saved in the first window')
  first.write('my edit')
  first.write('another edit')
  expect(second.input().value).toBe('my edit')
  expect([second.input().selectionStart, second.input().selectionEnd]).toEqual([1, 4])
  expect(second.input().readOnly).toBe(true)
  expect(second.root.querySelector('[role=alert]')?.textContent).toContain('Not saved')
  expect(first.open).not.toHaveBeenCalled()
  await first.view.onClose()
  await second.view.onClose()
})

test.each(['before', 'during'] as const)('two empty windows keep editing rights when receipt arrives %s the next edit', async when => {
  const { launch, mount } = await throughManager('claude')
  const first = await launch()
  const second = await mount()
  first.submit('first message')
  await flush()
  expect(second.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('first message')
  second.click('Take over here')
  if (when === 'during') second.write('draft')
  first.agents[0].say('received it')
  first.agents[0].finish()
  await flush()
  expect(second.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  expect(second.root.querySelector('[role=log]')?.textContent).toContain('received it')
  expect(second.input().value).toBe(when === 'during' ? 'draft' : '')
  second.write('second message')
  expect(first.input().readOnly).toBe(true)
  expect(first.input().value).toBe('second message')
  first.click('Send')
  expect(first.agents[0].prompts).toHaveLength(1)
  second.click('Send')
  await flush()
  expect(first.agents).toHaveLength(1)
  expect(first.agents[0].prompts).toHaveLength(2)
  expect(first.agents[0].lastPrompt).toBe('second message')
  first.agents[0].finish()
  await flush()
  await first.view.onClose()
  await second.view.onClose()
  first.manager.dispose()
})

test('a failed first session index write does not swallow the verified receipt', async () => {
  const { app, submit, receipts, phase, mount, view, chat, root } = await center('claude')
  submit('first')
  submit('waiting')
  app.saveLocalStorage.mockImplementationOnce(() => { throw new Error('index full') })
  const before = app.saveLocalStorage.mock.calls.length
  receipts[0]()
  expect(app.saveLocalStorage.mock.calls[before][0]).toBe('taskchute-plus.project-chat-ids')
  expect(app.loadLocalStorage('taskchute-plus.project-chat-ids')).toMatchObject([{ sessionId: chat.sessionId }])
  expect(root.querySelectorAll('.ai-chat__end .ai-chat__item')).toHaveLength(1)
  phase({ kind: 'idle' })
  await view.onClose()
  const again = await mount()
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('waiting')
  expect(again.root.textContent).not.toContain('Delivery unconfirmed')
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

test.each(['Allow', 'Do not allow'])('only the project owner can answer a pending permission with %s', async label => {
  const { launch, mount } = await throughManager('claude')
  const first = await launch()
  first.submit('edit the brief')
  await flush()
  const agent = first.agents[0]
  const id = first.manager.getChatThreads()!.list()[0].id
  const answer = jest.spyOn(first.manager.getConversation(id)!, 'answer')
  const result = agent.events.onPermission({
    sessionId: 'session-1', toolCall: { toolCallId: 'edit', title: 'Edit Brief.md',
      content: [{ type: 'diff', path: 'Brief.md', oldText: 'alpha', newText: 'beta' }] },
    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
  }, new AbortController().signal)
  await flush()
  const card = first.root.querySelector('.ai-chat__permission')
  expect(card?.textContent).toContain('Edit Brief.md')
  expect(card?.textContent).toContain('beta')
  const other = await mount()
  expect(other.root.querySelector<HTMLButtonElement>('.ai-chat__permission button')!.disabled).toBe(true)
  other.click('Take over here')
  const oldChoice = card!.querySelector('button')!
  expect(oldChoice.disabled).toBe(true)
  oldChoice.dispatchEvent(new MouseEvent('click'))
  expect(answer).not.toHaveBeenCalled()
  other.write('next')
  other.click(label)
  expect(answer).toHaveBeenCalledTimes(1)
  await expect(result).resolves.toEqual({ outcome: 'selected', optionId: label === 'Allow' ? 'yes' : 'no' })
  expect(agent.prompts).toHaveLength(1)
  agent.finish()
  await flush()
  expect(other.input().value).toBe('next')
  expect(other.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  await other.view.onClose()
  await first.view.onClose()
  first.manager.dispose()
})

test.each([
  ['claude', 'default', 'Auto', 'permissions started as default, not Auto'],
  ['codex', 'read-only', 'Auto review', 'permissions started as read-only, not Auto review'],
  ['claude', undefined, 'Auto', 'it could not be confirmed that permissions are Auto'],
] as const)('a new %s project chat that starts in %s, not the permission shown, leaves the row to the person', async (host, real, shown, reason) => {
  const { launch } = await throughManager(host)
  const { root, submit, click, agents, view, manager } = await launch(client => { client.startingMode = real })
  expect(root.querySelector('.ai-chat-mode__trigger')?.textContent).toBe(shown)
  submit('first')
  await flush()
  expect(agents).toHaveLength(1)
  expect(agents[0].prompts).toEqual([])
  expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('first')
  expect(root.querySelector('[role=alert]')?.textContent).toContain(reason)
  click('Send now')
  await flush()
  expect(agents[0].prompts).toHaveLength(1)
  expect(agents[0].lastPrompt).toBe('first')
  expect(root.querySelector('[role=alert]')?.textContent).toBe('')
  agents[0].finish()
  await flush()
  expect(agents[0].prompts).toHaveLength(1)
  expect(root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  await view.onClose()
  manager.dispose()
})

const noticesIn = (root: HTMLElement) => Array.from(root.querySelectorAll('[data-kind="notice"]'), ({ textContent }) => textContent)

test.each(['refuses', 'ignores', 'does not offer'])('a project row that waits because the AI %s the permission is explained once, and no more once it is sent', async how => {
  const { launch } = await throughManager('claude')
  const { root, submit, click, agents, view, manager } = await launch(client => {
    client.startingMode = 'default'
    if (how === 'does not offer') return
    client.configOptions = [{
      id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default',
      options: [{ value: 'default', name: 'Manual' }, { value: 'auto', name: 'Auto' }],
    }]
    client.setConfigOption = async () => {
      if (how === 'refuses') throw new AcpRequestError(-32602, 'Mode refused')
      client.events.onConfig?.(client.configOptions)
    }
  })
  submit('first')
  await flush()
  expect(agents[0].prompts).toEqual([])
  expect(root.querySelector('[role=alert]')?.textContent).toMatch(/permissions started as (Manual|default), not Auto/)
  expect(noticesIn(root)).toEqual([])
  click('Send now')
  await flush()
  agents[0].finish()
  await flush()
  expect(agents[0].prompts).toHaveLength(1)
  expect([root.querySelector('[role=alert]')?.textContent, noticesIn(root)]).toEqual(['', []])
  await view.onClose()
  manager.dispose()
})

test.each(([
  ['Auto', 'acceptEdits', /permissions started as acceptEdits, not Auto/],
  ['default (fixed)', 'auto', /permissions started as auto, not (Manual|default)/],
] as const).flatMap(how => (['kept', 'discarded'] as const).map(end => [...how, end] as const)))(
  'a project row written under %s is held when its agent starts in %s behind the question whether to discard it (%s %s)', async (shown, real, reason, end) => {
    const { launch, mount, app } = await throughManager('claude')
    await app.vault.create(zeta, '')
    const first = await launch((client, index) => { client.startingMode = shown === 'Auto' || index ? real : 'default' })
    const { agents, manager } = first
    let { root, submit, click, view } = first
    if (shown !== 'Auto') {
      // What the first chat really started in is what the next new one shows.
      submit('first')
      await flush()
      ;({ root, submit, click, view } = await mount(zeta))
    }
    expect(root.querySelector('.ai-chat-mode__trigger')?.textContent).toBe(shown)
    const before = agents.length
    let answer!: (ok: boolean) => void
    jest.spyOn(confirmations, 'showConfirmModal').mockImplementation(() => new Promise(resolve => { answer = resolve }))
    submit('waiting')
    click('Discard')
    await flush()
    expect(agents).toHaveLength(before + 1)
    const sent = () => agents[before].prompts.length
    expect(sent()).toBe(0)
    answer(end === 'discarded')
    await flush()
    const alert = () => root.querySelector('[role=alert]')?.textContent
    const rows = () => root.querySelectorAll('.ai-chat__end .ai-chat__item').length
    expect(shownMode(root)).toContain(real)
    expect([sent(), noticesIn(root)]).toEqual([0, []])
    if (end === 'kept') {
      expect([rows(), alert()]).toEqual([1, expect.stringMatching(reason)])
      click('Send now')
      await flush()
      expect([sent(), agents[before].lastPrompt, alert()]).toEqual([1, 'waiting', ''])
      agents[before].finish()
      await flush()
      expect([sent(), rows(), noticesIn(root)]).toEqual([1, 0, []])
    } else {
      expect([rows(), alert()]).toEqual([0, expect.stringContaining('The permissions you chose are not available')])
      submit('next')
      await flush()
      expect([sent(), agents[before].lastPrompt, alert()]).toEqual([1, 'next', ''])
    }
    await view.onClose()
    if (view !== first.view) await first.view.onClose()
    manager.dispose()
  })

test('a project chat connected with nothing to send still says that the permission could not be used', async () => {
  const { launch } = await throughManager('claude')
  const { root, agents, view, manager } = await launch(client => { client.startingMode = 'default' })
  root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
  await flush()
  expect(agents[0].prompts).toEqual([])
  expect(root.querySelector('[role=alert]')?.textContent).toBe('')
  expect(noticesIn(root)).toEqual(['missing mode'])
  await view.onClose()
  manager.dispose()
})

test.each([['auto', 'Manual', 0], ['default', 'Auto', 1]] as const)('a new project chat connected in %s, without the %s that was chosen, gets %s messages at once', async (real, chosen, count) => {
  const { launch } = await throughManager('claude')
  const { root, submit, click, agents, view, manager } = await launch(client => {
    client.configOptions = [{
      id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: real,
      options: [{ value: real, name: real }, real === 'auto' ? { value: 'bypassPermissions', name: 'Bypass permissions' } : { value: 'plan', name: 'Plan' }],
    }]
  })
  const trigger = () => root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!
  const choose = async (name: string) => {
    trigger().click()
    Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row'))
      .find(row => row.querySelector('span > span')?.textContent === name)!.click()
    await flush()
  }
  await choose(chosen)
  expect(trigger().textContent).toBe(chosen)
  trigger().click()
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
  await flush()
  expect(trigger().textContent).toContain(real)
  submit('hello')
  await flush()
  expect(agents[0].prompts).toHaveLength(count)
  if (!count) {
    expect(root.querySelector('[role=alert]')?.textContent).toContain(`permissions started as ${real}, not Manual`)
    // Here the person says which one it is to be, before anything is sent.
    click('Send now')
    await flush()
    expect(agents[0].prompts).toHaveLength(0)
    expect(root.querySelector('[role=alert]')?.textContent).toBe('Permissions: Unconfirmed — select again')
    await choose(real)
    if (!agents[0].prompts.length) click('Send now')
    await flush()
    expect(agents[0].lastPrompt).toBe('hello')
  }
  await view.onClose()
  manager.dispose()
})

test('a project row stopped by its permission waits through a reload, and the next new project chat shows the real one', async () => {
  const { launch, mount, app } = await throughManager('claude')
  await app.vault.create(zeta, '')
  const first = await launch(client => { client.startingMode = 'default' })
  first.submit('first')
  await flush()
  expect(first.agents[0].prompts).toEqual([])
  const other = await mount(zeta)
  expect(other.root.querySelector('.ai-chat-mode__trigger')?.textContent).toBe('default (fixed)')
  other.submit('second')
  await flush()
  expect(first.agents[1].lastPrompt).toBe('second')
  await other.view.onClose()
  await first.view.onClose()
  first.manager.prepareForRendererReload()
  const next = await launch()
  await flush()
  expect(next.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('first')
  expect(next.agents).toHaveLength(0)
  await next.view.onClose()
  next.manager.dispose()
})

const shownMode = (root: HTMLElement) => root.querySelector('.ai-chat-mode__trigger')?.textContent

test.each(['dies', 'is refused'])('a project row keeps the permission it was written under when the first start %s', async how => {
  const { launch } = await throughManager('claude')
  const { root, submit, click, agents, view, manager } = await launch((client, index) => {
    if (index === 0 && how === 'dies') client.failStart = new AcpExitError('out of memory', 1)
    if (index === 0 && how === 'is refused') client.failSession = new AcpRequestError(-32603, 'Internal error')
    client.startingMode = 'default'
  })
  expect(shownMode(root)).toBe('Auto')
  submit('first')
  await flush()
  click('Send now')
  await flush()
  expect(agents.map(({ prompts }) => prompts.length)).toEqual([0, 0])
  expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('first')
  expect(root.querySelector('[role=alert]')?.textContent).toContain('permissions started as default, not Auto')
  click('Send now')
  await flush()
  expect(agents[1].prompts).toHaveLength(1)
  await view.onClose()
  manager.dispose()
})

test.each((['dies', 'is refused'] as const).flatMap(how => ([['Auto', 'default'], ['default (fixed)', 'auto']] as const).flatMap(([shown, real]) =>
  [false, true].map(failsAgain => [how, shown, real, failsAgain] as const))))(
  'a project row whose first start %s is held for %s, which it was written under, once another chat learned %s (cannot be opened the first time=%s)', async (how, shown, real, failsAgain) => {
    const { launch, mount, app } = await throughManager('claude')
    await app.vault.create(zeta, '')
    await app.vault.create('Projects/Third.md', '')
    let mode: string = 'default'
    let fails = false
    const first = await launch(client => {
      if (fails && how === 'dies') client.failStart = new AcpExitError('out of memory', 1)
      if (fails && how === 'is refused') client.failSession = new AcpRequestError(-32603, 'Internal error')
      client.startingMode = mode
    })
    const teach = async (path: string, learned: string) => {
      mode = learned
      const other = await mount(path)
      other.submit('teach')
      await flush()
      await other.view.onClose()
    }
    if (shown !== 'Auto') await teach('Projects/Third.md', 'default')
    const { root, submit, click, view } = await mount()
    expect(shownMode(root)).toBe(shown)
    fails = true
    submit('first')
    await flush()
    fails = false
    await teach(zeta, real)
    expect(shownMode(root)).toBe('Permissions: Connection failed')
    if (failsAgain) {
      jest.spyOn(first.manager, 'openCoordinator').mockImplementationOnce(({ id }) => {
        first.manager.getConversation(id)!.end()
        return undefined
      })
      click('Send now')
      await flush()
    }
    const count = first.agents.length
    click('Send now')
    await flush()
    expect(first.agents.slice(count).map(({ prompts }) => prompts.length)).toEqual([0])
    expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('first')
    expect(root.querySelector('[role=alert]')?.textContent).toContain(`permissions started as ${real}, not ${shown}`)
    click('Send now')
    await flush()
    expect(first.agents[count].prompts).toHaveLength(1)
    expect(first.agents[count].lastPrompt).toBe('first')
    await view.onClose()
    await first.view.onClose()
    first.manager.dispose()
  })

test.each((['dies', 'is refused', 'waits for the person'] as const).flatMap(how => (['default', 'auto'] as const).map(real => [how, real] as const)))(
  'a project row whose first start %s is sent after a reload only in the permission the screen shows then (started in %s)', async (how, real) => {
    const { launch } = await throughManager('claude')
    const first = await launch(client => {
      if (how === 'dies') client.failStart = new AcpExitError('out of memory', 1)
      if (how === 'is refused') client.failSession = new AcpRequestError(-32603, 'Internal error')
      client.startingMode = 'default'
    })
    first.submit('first')
    await flush()
    expect(first.agents[0].prompts).toEqual([])
    await first.view.onClose()
    first.manager.prepareForRendererReload()
    const { root, click, agents, view, manager } = await launch(client => { client.startingMode = real })
    await flush()
    // What the first one really started in is known for as long as the app is open.
    const shown = how === 'waits for the person' ? 'default' : 'auto'
    expect(shownMode(root)).toBe(shown === 'auto' ? 'Auto' : 'default (fixed)')
    const rows = () => Array.from(root.querySelectorAll('.ai-chat__end .ai-chat__item')).map(row => row.textContent?.includes('first'))
    expect(rows()).toEqual([true])
    click('Send now')
    await flush()
    if (real !== shown) {
      expect(agents.map(({ prompts }) => prompts.length)).toEqual([0])
      expect(rows()).toEqual([true])
      expect(root.querySelector('[role=alert]')?.textContent).toContain(`permissions started as ${real}, not ${shown === 'auto' ? 'Auto' : 'default'}`)
      click('Send now')
      await flush()
    }
    expect(agents.map(({ prompts }) => prompts.length)).toEqual([1])
    expect(agents[0].lastPrompt).toBe('first')
    agents[0].finish()
    await flush()
    expect(rows()).toEqual([])
    expect(agents.map(({ prompts }) => prompts.length)).toEqual([1])
    await view.onClose()
    manager.dispose()
  })

test('a project row keeps the permission of a chat that ended before anything was said in it', async () => {
  const { launch } = await throughManager('claude')
  const { root, submit, agents, view, manager } = await launch((client, index) => {
    client.startingMode = index ? 'default' : 'auto'
  })
  root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
  await flush()
  expect(agents).toHaveLength(1)
  expect(shownMode(root)).toContain('auto')
  agents[0].die()
  await flush()
  submit('first')
  await flush()
  expect(agents.map(({ prompts }) => prompts.length)).toEqual([0, 0])
  expect(root.querySelector('[role=alert]')?.textContent).toContain('permissions started as default, not auto')
  await view.onClose()
  manager.dispose()
})

test.each([true, false])('a project chat that ran in Manual goes on in it when it is connected again, or is held (possible=%s)', async possible => {
  const { launch } = await throughManager('claude')
  const mode = (currentValue: string) => ({
    id: 'mode', name: 'Mode', category: 'mode', type: 'select' as const, currentValue,
    options: [{ value: 'default', name: 'Manual' }, { value: 'auto', name: 'Auto' }],
  })
  const { root, submit, click, agents, view, manager } = await launch((client, index) => {
    client.configOptions = [mode(index ? 'auto' : 'default')]
    if (!index || !possible) client.setConfigOption = async () => client.events.onConfig?.(client.configOptions)
  })
  submit('start')
  await flush()
  click('Send now')
  await flush()
  agents[0].say('response')
  agents[0].finish()
  await flush()
  expect(shownMode(root)).toBe('Manual')
  agents[0].die()
  await flush()
  submit('second')
  await flush()
  expect(agents).toHaveLength(2)
  expect(agents[1].sessions).toEqual(['session-1'])
  expect(shownMode(root)).toBe(possible ? 'Manual' : 'Auto')
  expect(agents[1].prompts).toHaveLength(possible ? 1 : 0)
  if (!possible) {
    expect(root.querySelector('[role=alert]')?.textContent).toContain('permissions started as Auto, not Manual')
    click('Send now')
    await flush()
    expect(agents[1].prompts).toHaveLength(1)
  }
  await view.onClose()
  manager.dispose()
})

test.each([['Auto', 'default'], ['default (fixed)', 'auto']])('an open project screen that shows %s follows what another new chat learns', async (shown, real) => {
  const { launch, mount, app } = await throughManager('claude')
  await app.vault.create(zeta, '')
  await app.vault.create('Projects/Third.md', '')
  let mode = 'default'
  const first = await launch(client => { client.startingMode = mode })
  const teach = async (screen: Pick<typeof first, 'submit'>) => {
    screen.submit('teach')
    await flush()
  }
  if (real === 'auto') await teach(first)
  const other = await mount(zeta)
  expect(shownMode(other.root)).toBe(shown)
  mode = real
  const third = real === 'auto' ? await mount('Projects/Third.md') : first
  await teach(third)
  expect(shownMode(other.root)).toContain(real)
  const count = first.agents.length
  other.submit('second')
  await flush()
  expect(first.agents[count].lastPrompt).toBe('second')
  await other.view.onClose()
  if (third !== first) await third.view.onClose()
  await first.view.onClose()
  first.manager.dispose()
})

test('a stale permission cannot approve a changed request, run or unknown operation', async () => {
  const { launch } = await throughManager('codex')
  const first = await launch()
  first.submit('read a file')
  await flush()
  const agent = first.agents[0]
  const id = first.manager.getChatThreads()!.list()[0].id
  const chat = first.manager.getConversation(id)!
  const answer = jest.spyOn(chat, 'answer')
  const request = { sessionId: 'session-1', toolCall: { toolCallId: 'one', title: 'Read Brief.md' },
    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' as const }, { optionId: 'no', name: 'Reject', kind: 'reject_once' as const }] }
  const controller = new AbortController()
  const result = agent.events.onPermission(request, controller.signal)
  await flush()
  const allow = first.root.querySelector<HTMLButtonElement>('.ai-chat__permission button')!
  expect(allow?.textContent).toBe('Allow')
  const run = first.manager.getRun(id)!
  const runLookup = jest.spyOn(first.manager, 'getRun').mockReturnValue({ ...run })
  allow.click()
  runLookup.mockRestore()
  const item = chat.items.find(each => each.kind === 'permission')!
  Object.assign(item, { title: 'Delete Brief.md' })
  allow.click()
  controller.abort()
  await result
  const next = agent.events.onPermission({ ...request, toolCall: { toolCallId: 'two', title: '' } }, new AbortController().signal)
  await flush()
  allow.click()
  expect(answer).not.toHaveBeenCalled()
  expect(Array.from(first.root.querySelectorAll('.ai-chat__permission button'), button => button.textContent)).toEqual(['Do not allow'])
  first.click('Do not allow')
  await expect(next).resolves.toEqual({ outcome: 'selected', optionId: 'no' })
  agent.finish()
  await flush()
  await first.view.onClose()
  first.manager.dispose()
})

test('reconfirming a restored note binds the chosen file to that row only', async () => {
  const { app, root, write, click, view, mount, open, chat } = await center('codex')
  const file = await app.vault.create('Brief.md', 'example')
  Object.assign(app.workspace, { getActiveFile: () => file, getLastOpenFiles: () => [] })
  Object.assign(app.vault, { getRoot: () => file.parent })
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = jest.fn()
  try {
    write('first @Brief')
    root.querySelector<HTMLElement>('.ai-chat__slash-row')!.dispatchEvent(new MouseEvent('mousedown'))
    open.mockReturnValueOnce(undefined)
    click('Send')
    expect(open).toHaveBeenCalledTimes(1)
    open.mockClear()
    write('read @Brief')
    root.querySelector<HTMLElement>('.ai-chat__slash-row')!.dispatchEvent(new MouseEvent('mousedown'))
  } finally { HTMLElement.prototype.scrollIntoView = scroll }
  await view.onClose()
  const again = await mount()
  const text = again.input().value
  again.click('Send')
  expect(open).not.toHaveBeenCalled()
  const attach = () => again.root.querySelectorAll('.ai-chat__end .ai-chat__item')[1].querySelector('button')!
  expect(attach().textContent).toContain('Brief.md')
  const confirm = jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValue(true)
  attach().click()
  await app.vault.create('Brief.md', 'replacement')
  await flushAsync()
  again.click('Send now', 1)
  expect(open).not.toHaveBeenCalled()
  confirm.mockResolvedValueOnce(false)
  attach().click()
  await flushAsync()
  again.click('Send now', 1)
  expect(open).not.toHaveBeenCalled()
  attach().click()
  await flushAsync()
  expect(confirm.mock.calls.at(-1)?.[1].message).toContain('Brief.md')
  expect(confirm.mock.calls.at(-1)?.[1].message).toContain(text)
  expect(open).not.toHaveBeenCalled()
  await app.vault.create('Brief.md', 'new again')
  again.click('Send now', 1)
  expect(open).not.toHaveBeenCalled()
  expect(attach().textContent).toContain('Brief.md')
  attach().click()
  await flushAsync()
  again.click('Send now')
  expect(open).not.toHaveBeenCalled()
  again.click('Send now', 1)
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft)).toEqual([{
    text, attachments: [{ kind: 'note', path: 'Brief.md', name: 'Brief' }],
  }])
  await again.view.onClose()
})

test('project replies use safe Markdown and keep a selection above a streaming reply', async () => {
  const { root, submit, items, phase, view } = await center('claude')
  submit('question')
  const answer = ['## Plan', '', '- one', '- two', '', '```ts', 'const n = 1', '```', '',
    '| A | B |', '| --- | --- |', '| 1 | 2 |', '', 'line one  ', 'line two'].join('\n')
  const render = jest.mocked(MarkdownRenderer.render).mockClear()
  items.push({ id: 1, kind: 'reply', text: answer })
  phase({ kind: 'working' })
  await flushAsync()
  expect(render.mock.calls.map(call => call[1])).toEqual([answer])
  const messages = root.querySelector<HTMLElement>('.ai-chat__messages')!
  const first = messages.querySelector('.ai-chat__reply.markdown-rendered')!
  const selection = window.getSelection()!
  selection.selectAllChildren(first)
  Object.defineProperties(messages, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } })
  messages.scrollTop = 25
  items.push({ id: 2, kind: 'reply', text: 'partial' })
  phase({ kind: 'working' })
  items[2] = { id: 2, kind: 'reply', text: 'partial ![remote](https://example.invalid/a.png)' }
  phase({ kind: 'working' })
  await flushAsync()
  expect(render.mock.calls.at(-1)?.[1]).not.toContain('![')
  expect(messages.querySelectorAll('.ai-chat__reply')[1].textContent).toBe(items[2].text)
  expect(selection.toString()).toBe(answer)
  expect(messages.scrollTop).toBe(25)
  await view.onClose()
})

test('a streaming project reply keeps rendered Markdown until the newest render finishes', async () => {
  const { root, submit, items, phase, view } = await center('claude')
  submit('question')
  const messages = root.querySelector<HTMLElement>('.ai-chat__messages')!
  const selection = window.getSelection()!
  selection.selectAllChildren(messages.querySelector('.ai-chat__user-text')!)
  const heading = () => messages.querySelector('h2')?.textContent
  Object.defineProperties(messages, {
    clientHeight: { value: 100 },
    scrollHeight: { get: () => heading() === 'latest' ? 800 : 500 },
  })
  messages.scrollTop = 25
  function stream(title: string) {
    let finish!: () => void
    jest.mocked(MarkdownRenderer.render).mockImplementationOnce((_app, markdown, el) => new Promise<void>(done => {
      finish = () => { el.createEl('h2', { text: markdown.slice(3) }); done() }
    }))
    items[1] = { id: 1, kind: 'reply', text: '## ' + title }
    phase({ kind: 'working' })
    return finish
  }
  const first = stream('first')
  expect(messages.textContent).not.toContain('##')
  first()
  await flushAsync()
  const slow = stream('older')
  const latest = stream('latest')
  expect(messages.textContent).not.toContain('##')
  expect(heading()).toBe('first')
  expect(messages.scrollTop).toBe(25)
  messages.scrollTop = 395
  latest()
  await flushAsync()
  expect(heading()).toBe('latest')
  expect(messages.scrollTop).toBe(800)
  messages.scrollTop = 50
  slow()
  await flushAsync()
  expect(heading()).toBe('latest')
  expect(messages.scrollTop).toBe(50)
  expect(selection.toString()).toBe('question')
  selection.selectAllChildren(messages.querySelector('h2')!)
  const afterClose = stream('closed')
  expect(selection.toString()).toBe('latest')
  const last = messages.querySelector('[data-kind="reply"]')!
  await view.onClose()
  afterClose()
  await flushAsync()
  expect(last.textContent).toBe('latest')
})

test('a failed project Markdown render still shows the reply as plain text', async () => {
  const { root, submit, items, phase, view } = await center('claude')
  submit('question')
  jest.mocked(MarkdownRenderer.render).mockRejectedValueOnce(new Error('render failed'))
  items.push({ id: 1, kind: 'reply', text: '<b>answer</b>' })
  phase({ kind: 'working' })
  await flushAsync()
  expect(root.querySelector('.ai-chat__reply')?.textContent).toBe('<b>answer</b>')
  await view.onClose()
})

test.each(['ja', 'en'] as const)('an interrupted project reply reports uncertain delivery in %s', async locale => {
  setObsidianLanguage(locale)
  const { submit, phase, root, items, chat, view } = await center('codex')
  submit('question')
  items.push({ id: 1, kind: 'reply', text: 'partial answer' })
  phase({ kind: 'working' })
  phase({ kind: 'interrupted' })
  await flushAsync()
  const status = root.querySelector('.ai-chat__end')!.textContent
  expect(status).not.toMatch(/送っていません|No message was sent/)
  expect(status).toMatch(locale === 'ja' ? /送.*確認できません/ : /confirm.*sent/i)
  expect(root.querySelector('[role=log]')?.textContent).toContain('partial answer')
  expect(root.querySelector('.ai-chat__end:last-child')?.textContent).toContain('question')
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await view.onClose()
})

test('an interruption before project handoff still explains that nothing was sent', async () => {
  const { submit, phase, root, chat, view } = await center('claude')
  phase({ kind: 'interrupted' })
  submit('question')
  expect(root.querySelector('.ai-chat__end')?.textContent).toContain('No message was sent')
  expect(chat.sendCoordinator).not.toHaveBeenCalled()
  await view.onClose()
})

test('after Stop the next submit explains how to release the held message without sending it', async () => {
  const { submit, click, root, chat, view, receipts } = await center('codex')
  submit('first')
  click('Stop')
  submit('revised')
  const warning = root.querySelector('[role=alert]')!
  expect(warning.textContent).toMatch(/unconfirmed/i)
  expect(warning.textContent).toMatch(/resend/i)
  expect(warning.textContent).toMatch(/discard/i)
  expect(root.querySelector('.ai-chat__end:last-child')?.textContent).toContain('revised')
  receipts[0]()
  expect(warning.textContent).toBe('')
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['first'])
  await view.onClose()
})

test('starting fresh stops only the working project and preserves the previous partial answer', async () => {
  const { launch, mount, plugin } = await throughManager('claude')
  const first = await launch()
  first.submit('previous question')
  await flush()
  first.agents[0].say('answer so far')
  await flush()
  const [thread] = first.manager.getChatThreads()!.list()
  const stop = jest.spyOn(first.manager, 'stopRun')
  await first.view.onClose()
  plugin.settings.aiTaskEnabledHosts = ['codex']
  const next = await mount()
  expect(stop).not.toHaveBeenCalled()
  next.click('Start a new conversation')
  await flush()
  expect(stop.mock.calls).toEqual([[thread.id]])
  expect(first.manager.getRun(thread.id)?.status).toBe('interrupted')
  expect(next.root.querySelector('[role=log]')?.textContent).toBe('')
  const old = next.root.querySelector('details')!
  old.dispatchEvent(new Event('toggle'))
  await flushAsync()
  expect(old.textContent).toContain('previous question')
  expect(old.textContent).toContain('answer so far')
  expect(first.agents).toHaveLength(1)
  expect(first.agents[0].prompts).toHaveLength(1)
  await next.view.onClose()
  Object.assign(first.manager, {
    getConversation: () => undefined,
    getSessionHistory: () => ({ history: { refresh: jest.fn(), page: () => ({ items: [{ host: 'claude', id: thread.sessionId }] }) } }),
    readPastChat: () => ({ items: [{ kind: 'reply', id: 1, text: 'answer so far' }] }),
  })
  const again = await mount()
  const previous = again.root.querySelector('details')!
  previous.dispatchEvent(new Event('toggle'))
  await flushAsync()
  expect(previous.textContent).toContain('answer so far')
  await again.view.onClose()
  first.manager.dispose()
})

test.each(['role', 'project', 'host'])('starting fresh never stops a run with a different %s', async conflict => {
  const { launch, mount, plugin } = await throughManager('claude')
  const first = await launch()
  first.submit('old request')
  await flush()
  const id = first.manager.getChatThreads()!.list()[0].id
  const run = first.manager.getRun(id)!
  const stop = jest.spyOn(first.manager, 'stopRun')
  await first.view.onClose()
  plugin.settings.aiTaskEnabledHosts = ['codex']
  const next = await mount()
  const other = { ...run, origin: { ...run.origin } }
  if (conflict === 'role') other.origin.role = 'asked'
  if (conflict === 'project') other.origin.project = zeta
  if (conflict === 'host') other.host = 'codex'
  const lookup = jest.spyOn(first.manager, 'getRun').mockReturnValue(other)
  next.click('Start a new conversation')
  expect(stop).not.toHaveBeenCalled()
  lookup.mockRestore()
  await next.view.onClose()
  first.manager.dispose()
})

test('the stop button survives reply chunks between press and release', async () => {
  const { root, submit, items, phase, chat, view } = await center('claude')
  submit('long answer')
  const stop = root.querySelector<HTMLButtonElement>('.ai-chat__composer [aria-label="Stop"]')!
  stop.dispatchEvent(new MouseEvent('mousedown'))
  items.push({ id: 2, kind: 'reply', text: 'word' })
  phase({ kind: 'working' })
  expect(root.contains(stop)).toBe(true)
  stop.click()
  expect(chat.stopReply).toHaveBeenCalledTimes(1)
  expect(root.querySelector('.ai-chat__composer [aria-label="Stop"]')).toBeNull()
  await view.onClose()
})

test('a same-path replacement without a delete notification continues without sending automatically', async () => {
  const { app, submit, write, receipts, phase, view, mount, chat } = await center('claude')
  const file = app.vault.getFileByPath(alpha)!
  submit('first')
  write('second')
  file.stat.ctime++
  receipts[0]()
  phase({ kind: 'idle' })
  await view.onClose()
  file.stat.ctime++
  const again = await mount()
  expect(again.input().value).toBe('second')
  expect(again.input().readOnly).toBe(false)
  expect(again.root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
  again.write('revised')
  await again.view.onClose()
  const replacement = await app.vault.create(alpha, 'new project')
  replacement.stat.ctime = file.stat.ctime
  const other = await mount()
  expect(other.input().value).toBe('revised')
  expect(other.input().readOnly).toBe(false)
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  other.click('Send')
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(2)
  await other.view.onClose()
})

test('after restart a changed creation time alone does not block the saved conversation', async () => {
  const first = await center('codex')
  first.write('previous project')
  await first.view.onClose()
  const next = await center('codex')
  await next.view.onClose()
  next.app.vault.getFileByPath(alpha)!.stat.ctime = first.app.vault.getFileByPath(alpha)!.stat.ctime + 1
  for (const key of ['taskchute-plus.project-chat-ids', 'taskchute-plus.conversations.v1']) {
    next.app.saveLocalStorage(key, first.app.loadLocalStorage(key))
  }
  const again = await next.mount()
  expect(again.input().value).toBe('previous project')
  expect(again.input().readOnly).toBe(false)
  expect(next.open).not.toHaveBeenCalled()
  again.click('Send')
  expect(next.chat.sendCoordinator).toHaveBeenCalledTimes(1)
  await again.view.onClose()
})

const projectIndex = 'taskchute-plus.project-chat-ids'
const records = 'taskchute-plus.conversations.v1'

async function recreatedProject() {
  const first = await center('claude')
  first.write('archived text')
  await first.view.onClose()
  await first.app.fileManager.trashFile(first.app.vault.getFileByPath(alpha)!)
  await first.app.vault.create(alpha, '')
  return first
}

test('renaming after starting fresh keeps the previous conversation with the new path', async () => {
  const { mount, renameFileInVault, open } = await recreatedProject()
  const fresh = await mount()
  fresh.click('Start a new conversation')
  fresh.write('current draft')
  await fresh.view.onClose()
  renameFileInVault(alpha, zeta)
  const moved = await mount()
  expect(moved.input().value).toBe('current draft')
  expect(moved.root.querySelector('.project-conversation details')?.textContent).toEqual(expect.stringContaining('archived text'))
  expect(open).not.toHaveBeenCalled()
  await moved.view.onClose()
})

test('reusing the former path cannot offer a draft that moved away', async () => {
  const { app, mount, renameFileInVault, open } = await recreatedProject()
  const fresh = await mount()
  fresh.click('Start a new conversation')
  await fresh.view.onClose()
  renameFileInVault(alpha, zeta)
  await app.vault.create(alpha, '')
  const unrelated = await mount(alpha)
  expect(unrelated.root.textContent).not.toContain('Continue the previous conversation')
  expect(unrelated.root.textContent).not.toContain('archived text')
  expect(unrelated.input().readOnly).toBe(false)
  expect(unrelated.input().value).toBe('')
  expect(open).not.toHaveBeenCalled()
  await unrelated.view.onClose()
})

test('renaming before a choice still lets the owner continue the draft at the new path', async () => {
  const { mount, renameFileInVault, open } = await recreatedProject()
  renameFileInVault(alpha, zeta)
  const moved = await mount()
  expect(moved.root.textContent).toContain('Continue the previous conversation')
  moved.click('Continue the previous conversation')
  expect(moved.input().value).toBe('archived text')
  expect(moved.input().readOnly).toBe(false)
  expect(open).not.toHaveBeenCalled()
  await moved.view.onClose()
})

test.each(['project', 'role', 'host'])('continue rechecks a thread whose %s changed after the choice appeared', async change => {
  const { app, mount, open, threads } = await recreatedProject()
  const [old] = app.loadLocalStorage(projectIndex) as { id: string }[]
  threads.push({ id: old.id, role: 'coordinator', project: alpha, host: 'claude', sessionId: 'old', name: 'Alpha' })
  const next = await mount()
  if (change === 'project') threads[0].project = zeta
  if (change === 'role') threads[0].role = 'asked'
  if (change === 'host') threads[0].host = 'codex'
  next.click('Continue the previous conversation')
  expect(app.loadLocalStorage(projectIndex)).toEqual([old])
  expect(next.input().readOnly).toBe(true)
  expect(next.root.textContent).toContain('Start a new conversation')
  next.click('Start a new conversation')
  expect(next.input().readOnly).toBe(false)
  expect(next.input().value).toBe('')
  expect(next.root.querySelector('details')?.textContent).toContain('archived text')
  expect(open).not.toHaveBeenCalled()
  await next.view.onClose()
})

test('the chosen id stays with the local draft across a full erase and rewrite', async () => {
  const { app, mount, open } = await recreatedProject()
  const next = await mount()
  next.click('Start a new conversation')
  const chosen = app.loadLocalStorage(projectIndex) as { id: string; deleted?: boolean }[]
  const id = chosen.find(link => !link.deleted)!.id
  for (const text of ['first', 'rewritten']) {
    next.write(text)
    const saved = Object.values(app.loadLocalStorage(records) as Record<string, ConversationRecord>)
    expect(saved.find(record => record.draft?.text === text)?.target.chatId).toBe(id)
    expect(app.loadLocalStorage(projectIndex)).toEqual(chosen)
    next.write('')
  }
  expect(open).not.toHaveBeenCalled()
  await next.view.onClose()
})

test.each(['first character', 'rewrite after clearing'])('a chosen conversation keeps its id and draft through index failure on %s', async when => {
  const { app, mount, open, chat } = await recreatedProject()
  const next = await mount()
  next.click('Start a new conversation')
  const chosen = app.loadLocalStorage(projectIndex) as { id: string; deleted?: boolean }[]
  const id = chosen.find(link => !link.deleted)!.id
  if (when === 'rewrite after clearing') {
    next.write('erase this')
    next.write('')
    expect(next.input().value).toBe('')
  }
  const save = app.saveLocalStorage.getMockImplementation()!
  app.saveLocalStorage.mockImplementation((key, value) => {
    if (key === projectIndex) throw new Error('index full')
    save(key, value)
  })
  next.write('X')
  app.saveLocalStorage.mockImplementation(save)
  const stored = Object.values(app.loadLocalStorage(records) as Record<string, ConversationRecord>)
  expect(stored.map(record => record.draft?.text).sort()).toEqual(['X', 'archived text'])
  await next.view.onClose()
  const again = await mount()
  expect(again.input().value).toBe('X')
  expect(again.input().readOnly).toBe(false)
  expect(again.root.querySelector('details')?.textContent).toContain('archived text')
  expect(open).not.toHaveBeenCalled()
  again.submit('XY')
  expect(open.mock.calls.map(([call]) => call.id)).toEqual([id])
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['XY'])
  await again.view.onClose()
})

test('previous text is inside the selectable scroll area and outside the current log', async () => {
  const { mount } = await recreatedProject()
  const next = await mount()
  next.click('Start a new conversation')
  const previous = next.root.querySelector('.project-conversation details')
  expect(previous?.textContent).toContain('archived text')
  expect(previous?.closest('.ai-chat__messages')).not.toBeNull()
  expect(next.root.querySelector('[role=log]')?.textContent).toBe('')
  await next.view.onClose()
})

test.each(['active', 'deleted'])('a disabled AI leaves its %s text readable and allows a fresh chat only with an enabled AI', async state => {
  const { plugin, app, write, view, mount, open, chat } = await center('claude')
  write('only for Claude')
  await view.onClose()
  if (state === 'deleted') {
    await app.fileManager.trashFile(app.vault.getFileByPath(alpha)!)
    await app.vault.create(alpha, '')
  }
  plugin.settings.aiTaskEnabledHosts = ['codex']
  const next = await mount()
  expect(next.input().readOnly).toBe(true)
  expect(next.root.textContent).toMatch(/turned off|disabled/i)
  expect(next.input().value + next.root.textContent).toContain('only for Claude')
  expect(next.root.textContent).toContain('Start a new conversation')
  next.click('Start a new conversation')
  await flushAsync()
  expect(next.input().readOnly).toBe(false)
  expect(next.input().value).toBe('')
  expect(next.root.querySelector('details')?.textContent).toContain('only for Claude')
  expect(open).not.toHaveBeenCalled()
  open.mockReturnValueOnce({ ...chat, host: 'codex' })
  next.submit('only for Codex')
  expect(open.mock.calls.map(([call]) => call.host)).toEqual(['codex'])
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['only for Codex'])
  await next.view.onClose()
})

test('re-enabling the previous AI restores the choice to continue without sending', async () => {
  const { plugin, mount, open } = await recreatedProject()
  plugin.settings.aiTaskEnabledHosts = ['codex']
  const disabled = await mount()
  expect(disabled.input().readOnly).toBe(true)
  await disabled.view.onClose()
  plugin.settings.aiTaskEnabledHosts = ['codex', 'claude']
  const next = await mount()
  next.click('Continue the previous conversation')
  expect(next.input().value).toBe('archived text')
  expect(next.input().readOnly).toBe(false)
  expect(open).not.toHaveBeenCalled()
  await next.view.onClose()
})

test('choosing a fresh conversation in two windows keeps the old draft readable and exactly one live link', async () => {
  const { write, app, view, mount, open, chat } = await center('claude')
  write('keep this old text')
  const old = app.loadLocalStorage(projectIndex) as { id: string; subjectId: string }[]
  const previous = app.loadLocalStorage(records)
  await view.onClose()
  await app.fileManager.trashFile(app.vault.getFileByPath(alpha)!)
  await app.vault.create(alpha, 'new')
  const before = app.saveLocalStorage.mock.calls.length
  const left = await mount()
  const right = await mount()
  expect(app.saveLocalStorage.mock.calls.slice(before).filter(([key]) => [projectIndex, records].includes(key))).toEqual([])
  expect(open).not.toHaveBeenCalled()
  const stale = Array.from(right.root.querySelectorAll('button')).find(b => b.textContent === 'Continue the previous conversation')!
  expect(stale).toBeDefined()
  left.click('Start a new conversation')
  stale.click()
  await flushAsync()
  expect(left.input().value).toBe('')
  expect(left.root.textContent).toContain('keep this old text')
  expect(app.loadLocalStorage(records)).toEqual(previous)
  expect(open).not.toHaveBeenCalled()
  left.write('new only')
  expect(right.input().readOnly).toBe(true)
  expect(right.input().value).toBe('new only')
  await left.view.onClose()
  await right.view.onClose()
  const next = await mount()
  expect(next.input().value).toBe('new only')
  expect(next.root.textContent).toContain('keep this old text')
  expect(next.root.textContent).not.toContain('Continue the previous conversation')
  next.click('Send')
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['new only'])
  const all = app.loadLocalStorage(projectIndex) as { id: string; subjectId: string; deleted?: boolean }[]
  expect(all.filter(each => !each.deleted)).toHaveLength(1)
  expect(all.find(each => each.deleted)).toMatchObject(old[0])
  expect(all.find(each => !each.deleted)?.subjectId).not.toBe(old[0].subjectId)
  expect(all.find(each => !each.deleted)?.id).not.toBe(old[0].id)
  await next.view.onClose()
})

test('moving A onto deleted B prefers the live link and preserves the old records and thread', async () => {
  const { write, app, view, mount, renameFileInVault, threads, chat, open } = await center('codex')
  write('old B')
  await view.onClose()
  const b = renameFileInVault(alpha, zeta)
  const [old] = app.loadLocalStorage(projectIndex) as { id: string }[]
  threads.push({ id: old.id, name: 'old B', sessionId: 'previous', role: 'coordinator', project: zeta, host: 'codex' })
  await app.fileManager.trashFile(b)
  await app.vault.create(alpha, 'A')
  const a = await mount()
  a.write('from A')
  await a.view.onClose()
  renameFileInVault(alpha, zeta)
  const moved = await mount()
  expect(moved.input().value).toBe('from A')
  expect(moved.input().readOnly).toBe(false)
  expect(moved.root.querySelector('[role=log]')?.textContent).not.toContain('old B')
  expect(moved.root.querySelector('.project-conversation details summary')?.textContent).toBe('Previous conversation')
  expect(moved.root.querySelector('.project-conversation details')?.textContent).toContain('old B')
  moved.click('Send')
  expect(open.mock.calls[0][0].id).not.toBe(old.id)
  expect(chat.sendCoordinator.mock.calls[0][0].text).toBe('from A')
  expect(JSON.stringify(app.loadLocalStorage(records))).toContain('old B')
  await moved.view.onClose()
})

test('folder rename follows archived threads too, while deletion skips already deleted links', async () => {
  const { app, view, plugin } = await center('claude')
  const entries = ['Projects/A.md', 'Projects/nested/B.md', 'Projects2/C.md', 'Projects/old.md'].map((path, n) =>
    ({ path, id: String(n), subjectId: String(n), host: 'claude', ...(n === 3 ? { deleted: true } : {}) }))
  app.saveLocalStorage(projectIndex, entries)
  const threads = new ChatThreadStore(app)
  threads.keep({ id: '3', role: 'coordinator', project: entries[3].path, host: 'claude', sessionId: 'old', name: 'Old' })
  const byId = () => (app.loadLocalStorage(projectIndex) as typeof entries).sort((a, b) => a.id.localeCompare(b.id))
  threads.rename('Projects', 'Moved')
  moveConversation(plugin.app, 'Projects', 'Moved')
  const archived = { ...entries[3], path: 'Moved/old.md' }
  expect(threads.find('claude', 'old')?.project).toBe(archived.path)
  expect(byId()).toEqual([
    { ...entries[0], path: 'Moved/A.md' }, { ...entries[1], path: 'Moved/nested/B.md' }, entries[2], archived,
  ])
  moveConversation(plugin.app, 'Moved')
  expect(byId()).toEqual([
    { ...entries[0], path: 'Moved/A.md', deleted: true }, { ...entries[1], path: 'Moved/nested/B.md', deleted: true }, entries[2], archived,
  ])
  const writes = app.saveLocalStorage.mock.calls.length
  moveConversation(plugin.app, 'Moved')
  expect(app.saveLocalStorage.mock.calls).toHaveLength(writes)
  await view.onClose()
})

test.each(['missing', 'refused', 'interrupted'])('a %s session offers a fresh conversation without forwarding the previous text', async why => {
  const { submit, write, receipts, phase, view, mount, threads, open, manager, chat } = await center('claude')
  submit('first')
  receipts[0]()
  phase({ kind: 'idle' })
  write('for my old session')
  await view.onClose()
  const oldId = threads[0].id
  if (why === 'missing') threads.pop()
  manager.getConversation = () => undefined
  const again = await mount()
  if (why === 'refused') open.mockReturnValueOnce(undefined)
  if (why === 'interrupted') phase({ kind: 'interrupted' })
  if (why !== 'missing') again.click('Send')
  expect(again.root.textContent).toContain('Start a new conversation')
  again.click('Start a new conversation')
  await flushAsync()
  expect(again.input().value).toBe('')
  expect(again.root.textContent).toContain('for my old session')
  expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
  phase({ kind: 'idle' })
  open.mockReturnValueOnce({ ...chat, sessionId: 'fresh-session', items: [] })
  again.submit('fresh')
  expect(open.mock.calls.at(-1)?.[0].id).not.toBe(oldId)
  expect(chat.sendCoordinator.mock.calls.map(([draft]) => draft.text)).toEqual(['first', 'fresh'])
  await again.view.onClose()
})

test('deleting a working project stops and ends just its own run even after closing the screen', async () => {
  const { launch, app, renameFileInVault } = await throughManager('claude')
  const first = await launch()
  first.submit('in progress')
  await flush()
  const id = first.manager.getChatThreads()!.list()[0].id
  const chat = first.manager.getConversation(id)!
  const stop = jest.spyOn(first.manager, 'stopRun')
  const end = jest.spyOn(chat, 'end')
  await first.view.onClose()
  const unrelated = await app.vault.create(zeta, '')
  await app.fileManager.trashFile(unrelated)
  const moved = renameFileInVault(alpha, zeta)
  expect(first.manager.getRun(id)?.status).toBe('running')
  expect(stop).not.toHaveBeenCalled()
  expect(end).not.toHaveBeenCalled()
  await app.fileManager.trashFile(moved)
  expect(first.manager.getRun(id)?.status).toBe('interrupted')
  expect(stop).toHaveBeenCalledWith(id)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(end).toHaveBeenCalledTimes(1)
  expect(first.agents[0].prompts).toHaveLength(1)
  first.manager.dispose()
})

test('after deletion explicit continuation reopens the same session without reusing its ended run', async () => {
  const { launch, app, mount } = await throughManager('claude')
  const first = await launch()
  first.submit('start')
  await flush()
  first.agents[0].say('response')
  first.agents[0].finish()
  await flush()
  const id = first.manager.getChatThreads()!.list()[0].id
  await first.view.onClose()
  await app.fileManager.trashFile(app.vault.getFileByPath(alpha)!)
  await app.vault.create(alpha, '')
  const next = await mount()
  expect(next.root.textContent).toContain('Continue the previous conversation')
  next.click('Continue the previous conversation')
  await flush()
  expect(first.agents).toHaveLength(1)
  next.submit('continue')
  await flush()
  expect(first.agents).toHaveLength(2)
  expect(first.agents[1].lastPrompt).toBe('continue')
  expect(first.manager.getChatThreads()!.list().map(t => t.id)).toEqual([id])
  await next.view.onClose()
  first.manager.dispose()
})

test('reply updates follow the bottom only when the reader is near it', async () => {
  const { root, submit, phase, view } = await center('codex')
  submit('question')
  const messages = root.querySelector<HTMLElement>('.ai-chat__messages')!
  Object.defineProperties(messages, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } })
  messages.scrollTop = 15
  phase({ kind: 'working' })
  expect(messages.scrollTop).toBe(15)
  messages.scrollTop = 395
  phase({ kind: 'working' })
  expect(messages.scrollTop).toBe(500)
  await view.onClose()
})

test('the image picker clears its previous selection before opening again', async () => {
  const { root, click, view } = await center('claude')
  const field = root.querySelector<HTMLInputElement>('.ai-chat__composer input[type=file]')!
  Object.defineProperty(field, 'value', { value: 'same.png', writable: true })
  const values: string[] = []
  field.addEventListener('click', () => values.push(field.value))
  click('Add')
  Array.from(document.querySelectorAll<HTMLElement>('.menu-item')).find(el => el.textContent === 'Add image')!.click()
  expect(values).toEqual([''])
  await view.onClose()
})

test('an idle run bound to the former file can continue after an unobserved same-path replacement', async () => {
  const { launch, app, mount } = await throughManager('claude')
  const first = await launch()
  first.submit('start')
  await flush()
  first.agents[0].say('response')
  first.agents[0].finish()
  await flush()
  const id = first.manager.getChatThreads()!.list()[0].id
  await first.view.onClose()
  await app.vault.create(alpha, 'external save')
  const next = await mount()
  expect(first.agents).toHaveLength(1)
  expect(first.agents[0].prompts).toHaveLength(1)
  next.submit('continue')
  await flush()
  expect(first.agents.map(agent => agent.prompts.length).reduce((a, b) => a + b)).toBe(2)
  expect(first.manager.getChatThreads()!.list().map(t => t.id)).toEqual([id])
  await next.view.onClose()
  first.manager.dispose()
})

test.each(['rename', 'delete'])('a draft saved without its first index follows %s before reopening', async action => {
  const { app, view, write, mount, open, renameFileInVault } = await center('claude')
  const save = app.saveLocalStorage.getMockImplementation()!
  app.saveLocalStorage.mockImplementation((key, value) => {
    if (key === projectIndex) throw new Error('index full')
    save(key, value)
  })
  write('original draft')
  app.saveLocalStorage.mockImplementation(save)
  expect(app.loadLocalStorage(projectIndex)).toBeNull()
  expect(Object.keys(app.loadLocalStorage(records) as object)).toHaveLength(1)
  await view.onClose()
  if (action === 'rename') renameFileInVault(alpha, zeta)
  else await app.fileManager.trashFile(app.vault.getFileByPath(alpha)!)
  await app.vault.create(alpha, '')
  const replacement = await mount(alpha)
  expect(replacement.input().value).toBe('')
  if (action === 'rename') {
    expect(replacement.input().readOnly).toBe(false)
    expect(replacement.root.textContent).not.toContain('original draft')
    const moved = await mount(zeta)
    expect(moved.input().value).toBe('original draft')
    expect(moved.input().readOnly).toBe(false)
    await moved.view.onClose()
  } else {
    expect(replacement.input().readOnly).toBe(true)
    replacement.click('Continue the previous conversation')
    expect(replacement.input().value).toBe('original draft')
  }
  expect(open).not.toHaveBeenCalled()
  await replacement.view.onClose()
})

test('two empty windows cannot reserve separate records when the first index write fails', async () => {
  const { app, write, mount, view, open } = await center('claude')
  const other = await mount()
  const save = app.saveLocalStorage.getMockImplementation()!
  app.saveLocalStorage.mockImplementation((key, value) => {
    if (key === projectIndex) throw new Error('index full')
    save(key, value)
  })
  write('stored first')
  other.write('copy before closing')
  expect(other.input().value).toBe('copy before closing')
  expect(other.input().readOnly).toBe(true)
  expect(Object.keys(app.loadLocalStorage(records) as object)).toHaveLength(1)
  app.saveLocalStorage.mockImplementation(save)
  await view.onClose()
  await other.view.onClose()
  const next = await mount()
  expect(next.input().value).toBe('stored first')
  expect(open).not.toHaveBeenCalled()
  await next.view.onClose()
})

describe('completing the selected project', () => {
  test.each(['done', 'completed'])('%s keeps the draft, reply, permission and stop controls in the same conversation', async status => {
    const { launch, app } = await throughManager('claude')
    const { view, root, submit, write, input, click, agents, manager } = await launch()
    submit('review the brief')
    await flush()
    const agent = agents[0]
    agent.say('First findings')
    const result = agent.events.onPermission({
      sessionId: 'session-1', toolCall: { toolCallId: 'edit', title: 'Edit Brief.md' },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
    }, new AbortController().signal)
    await flush()
    write('my next question')
    const editor = input()
    await app.fileManager.processFrontMatter(app.vault.getFileByPath(alpha)!, fm => { fm.status = status })
    view.onAiTaskSettingsChanged()
    await flush()
    expect(root.querySelector('[data-project]')).toBeNull()
    expect(root.contains(editor)).toBe(true)
    expect(input().value).toBe('my next question')
    expect(root.querySelector('[role=log]')?.textContent).toContain('First findings')
    click('Allow')
    await expect(result).resolves.toEqual({ outcome: 'selected', optionId: 'yes' })
    agent.say('More findings')
    await flush()
    click('Stop')
    await flush()
    expect(agent.cancelled).toBe(1)
    expect(agent.prompts).toHaveLength(1)
    expect(input().value).toBe('my next question')
    expect(root.querySelector('[role=log]')?.textContent).toContain('More findings')
    await view.onClose()
    manager.dispose()
  })

  test.each(['conversation', 'board'])('completion during opening keeps the %s but a stale row cannot reopen it', async screen => {
    const { app, plugin, files, view, root } = await center('codex')
    const file = files.get(alpha)!
    await app.vault.create(zeta, '')
    view.showProject(zeta, { tab: 'tasks' })
    await flushAsync()
    if (screen === 'board') plugin.settings.aiTaskEnabled = false
    const row = root.querySelector<HTMLElement>(`[data-project="${alpha}"] .bot-view__open`)!
    row.click()
    await app.fileManager.processFrontMatter(file, fm => { fm.status = 'completed' })
    await flushAsync()
    expect(view.getState().project).toBe(alpha)
    expect(root.querySelector(screen === 'board' ? '[data-tab="tasks"].is-active' : '.project-conversation')).not.toBeNull()
    view.showProject(zeta, { tab: 'tasks' })
    await flushAsync()
    row.click()
    await flushAsync()
    expect(view.getState().project).toBe(zeta)
    expect(root.querySelector('.project-conversation')).toBeNull()
    await view.onClose()
  })

  test.each(['delete', 'replace'])('still drops the completed project on %s', async change => {
    const { app, files, view, root } = await center('claude')
    const file = files.get(alpha)!
    await app.fileManager.processFrontMatter(file, fm => { fm.status = 'done' })
    if (change === 'delete') await app.fileManager.trashFile(file)
    else await app.vault.create(alpha, 'replacement')
    view.onAiTaskSettingsChanged()
    await flushAsync()
    expect(view.getState().project).toBeUndefined()
    expect(root.querySelector('.project-conversation')).toBeNull()
    await view.onClose()
  })
})

test('project chat shows the project and a hint outside the empty log until the conversation starts', async () => {
  const { root, submit, view, open } = await center('claude')
  const chat = root.querySelector('.project-conversation')!
  expect(chat.querySelector('.project-conversation__header strong')?.textContent).toBe('Alpha')
  expect(chat.querySelector('.project-conversation__header [data-icon="folder"]')).not.toBeNull()
  expect(chat.querySelector('.project-conversation__empty .ai-chat__start-name')?.textContent).toBe('Alpha')
  expect(chat.querySelector('.project-conversation__empty .ai-chat__start-question')?.textContent).toBe('What would you like to work on?')
  expect(chat.querySelector('[role="log"]')?.textContent).toBe('')
  expect(open).not.toHaveBeenCalled()
  submit('What comes first?')
  expect(chat.querySelector('.project-conversation__empty:not([hidden])')).toBeNull()
  expect(chat.querySelector('[role="log"] [data-kind="user"] .ai-chat__user-text')?.textContent).toBe('What comes first?')
  await view.onClose()
})

describe('new-project hint', () => {
  const hint = (root: HTMLElement) => root.querySelector<HTMLElement>('.project-conversation__empty')!

  test('hides on a save warning without opening a chat', async () => {
    const { app, write, root, view, open } = await center('claude')
    expect(hint(root).hidden).toBe(false)
    app.saveLocalStorage.mockImplementationOnce(() => { throw new Error('full') })
    write('keep my draft')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Not saved')
    expect(hint(root).hidden).toBe(true)
    expect(open).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('updates when a waiting row and then the opening status disappear', async () => {
    const { root, submit, phase, click, chat, view } = await center('claude')
    jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValue(true)
    phase({ kind: 'opening' })
    submit('waiting')
    expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('waiting')
    expect(hint(root).hidden).toBe(true)
    click('Discard')
    await flushAsync()
    expect(root.querySelector('.ai-chat__end .ai-chat__item')).toBeNull()
    expect(hint(root).hidden).toBe(true)
    phase({ kind: 'idle' })
    expect(hint(root).hidden).toBe(false)
    expect(chat.sendCoordinator).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('stays hidden alongside an archived conversation in a fresh chat', async () => {
    const { mount } = await recreatedProject()
    const next = await mount()
    next.click('Start a new conversation')
    expect(next.root.querySelector('.project-conversation details')?.textContent).toContain('archived text')
    expect(hint(next.root).hidden).toBe(true)
    await next.view.onClose()
  })

  test.each(['link', 'thread'])('stays hidden when only the %s records a session and history is unavailable', async source => {
    const { app, submit, receipts, phase, manager, threads, view, mount } = await center('claude')
    submit('before restart')
    receipts[0]()
    phase({ kind: 'idle' })
    await view.onClose()
    if (source === 'thread') {
      const [saved] = app.loadLocalStorage(projectIndex) as { sessionId?: string }[]
      app.saveLocalStorage(projectIndex, [{ ...saved, sessionId: undefined }])
    } else threads.length = 0
    manager.getConversation = () => undefined
    const again = await mount()
    expect(again.root.querySelector('[role=log]')?.textContent).toBe('')
    expect(hint(again.root).hidden).toBe(true)
    await again.view.onClose()
  })

  test('stays hidden while continuing a previous conversation and after its history arrives', async () => {
    const { app, submit, receipts, phase, manager, view, mount, chat } = await center('claude')
    submit('before restart')
    receipts[0]()
    phase({ kind: 'idle' })
    await view.onClose()
    await app.fileManager.trashFile(app.vault.getFileByPath(alpha)!)
    await app.vault.create(alpha, '')
    let release!: () => void
    const gate = new Promise<void>(done => { release = done })
    const refresh = jest.fn(() => gate)
    Object.assign(manager, {
      getConversation: () => undefined,
      getSessionHistory: () => ({ history: { refresh, page: () => ({ items: [{ host: 'claude', id: 'session' }] }) } }),
      readPastChat: () => ({ items: [{ kind: 'reply', id: 1, text: 'from history' }] }),
    })
    const next = await mount()
    next.click('Continue the previous conversation')
    await flushAsync()
    expect(refresh).toHaveBeenCalled()
    expect(next.root.querySelector('[role=log]')?.textContent).toBe('')
    expect(hint(next.root).hidden).toBe(true)
    release()
    await flushAsync()
    expect(next.root.querySelector('[role=log]')?.textContent).toBe('from history')
    expect(hint(next.root).hidden).toBe(true)
    expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
    await next.view.onClose()
  })
})

describe('project composer', () => {
  test('checks permissions before the first draft, completes a command and saves the role for ordinary text', async () => {
    const instructions = jest.fn(async () => 'role for this project')
    const { launch } = await throughManager('claude', instructions)
    const { view, manager, root, agents, write, input, submit } = await launch()
    const open = jest.spyOn(manager, 'openCoordinator')
    const prepare = jest.spyOn(ConversationStore.prototype, 'prepare')
    const scroll = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = jest.fn()
    try {
      root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
      expect(open).not.toHaveBeenCalled()
      document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
      await flush()
      expect(agents).toHaveLength(1)
      const client = agents[0]
      client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review' }] })
      write('/re')
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      expect(input().value).toBe('/review ')
      expect(open).toHaveBeenCalledTimes(1)
      expect(client.prompts).toEqual([])
      expect(prepare).not.toHaveBeenCalled()
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      await flush()
      expect(client.prompts).toEqual([[{ type: 'text', text: '/review ' }]])
      expect(instructions).not.toHaveBeenCalled()
      client.say('done')
      client.finish()
      await flush()
      submit('ordinary')
      await flush()
      expect(client.prompts).toHaveLength(2)
      expect(client.prompts[1][0]).toEqual({ type: 'text', text: 'ordinary' })
      expect(client.prompts[1][1]).toMatchObject({ text: expect.stringContaining('role for this project') })
      expect(instructions).toHaveBeenCalledTimes(1)
    } finally {
      HTMLElement.prototype.scrollIntoView = scroll
      await view.onClose()
      manager.dispose()
    }
  })

  test('connect from slash keeps the unconfirmed and waiting rows, note, image and draft', async () => {
    const { app, view, submit, phase, mount, manager, chat, open } = await center('claude')
    submit('unknown')
    submit('waiting')
    phase({ kind: 'interrupted' })
    await view.onClose()
    manager.getConversation = () => undefined
    const next = await mount()
    const file = await app.vault.create('Brief.md', 'example')
    Object.assign(app.workspace, { getActiveFile: () => file, getLastOpenFiles: () => [] })
    Object.assign(app.vault, { getRoot: () => file.parent })
    const scroll = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = jest.fn()
    try {
      next.write('@Brief')
      next.root.querySelector<HTMLElement>('.ai-chat__slash-row')!.dispatchEvent(new MouseEvent('mousedown'))
      await attachImage(next.root, 'draft.png')
      next.write('/re')
      const prepare = jest.spyOn(ConversationStore.prototype, 'prepare')
      phase({ kind: 'opening' })
      next.root.querySelector<HTMLButtonElement>('.ai-chat__slash-check')!.click()
      phase({ kind: 'idle' })
      expect(open).toHaveBeenCalledTimes(2)
      expect(prepare).not.toHaveBeenCalled()
      expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
      expect(next.input().value).toBe('/re')
      expect(next.root.querySelector('.ai-chat__attachment-name')?.textContent).toBe('Brief')
      expect(next.root.querySelector('img')?.alt).toBe('draft.png')
      expect(next.root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('Delivery unconfirmed')
      expect(next.root.textContent).toContain('waiting')
    } finally {
      HTMLElement.prototype.scrollIntoView = scroll
      await next.view.onClose()
    }
  })

  async function running() {
    const { launch, mount } = await throughManager('claude')
    const screen = await launch()
    screen.submit('start')
    await flush()
    const client = screen.agents[0]
    client.say('ready')
    client.finish()
    await flush()
    const id = screen.manager.getChatThreads()!.list()[0].id
    const chat = screen.manager.getConversation(id)!
    client.configOptions = (['model', 'thought_level', 'mode'] as const).map(category => ({
      category, id: category, name: category, type: 'select', currentValue: 'default',
      options: ['default', category === 'mode' ? 'plan' : 'high'].map(value => ({ value, name: value })),
    }))
    client.events.onConfig?.(client.configOptions)
    const prepare = jest.spyOn(ConversationStore.prototype, 'prepare')
    const receipt = jest.spyOn(ConversationStore.prototype, 'recordReceipt')
    const send = jest.spyOn(chat, 'sendCoordinator')
    const reply = client.setConfigOption.bind(client)
    const releases: (() => void)[] = []
    const writes = jest.spyOn(client, 'setConfigOption').mockImplementation(async (key, value) => {
      await new Promise<void>(resolve => releases.push(resolve))
      await reply(key, value)
    })
    const held = () => {
      expect(prepare).not.toHaveBeenCalled()
      expect(receipt).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      expect(client.prompts).toHaveLength(1)
      const row = screen.root.querySelector('.ai-chat__end .ai-chat__item')
      expect(row?.textContent).toContain('next')
      expect(row?.textContent).not.toContain('Delivery unconfirmed')
    }
    return { ...screen, mount, chat, client, prepare, receipt, send, writes, releases, held }
  }

  test('composer Stop cancels a settings wait without losing the row or the draft', async () => {
    const { root, chat, submit, write, input, releases, held, view, manager } = await running()
    chat.setWantedSettings({ model: 'high' })
    submit('next')
    write('draft')
    const stop = root.querySelector<HTMLButtonElement>('.ai-chat__composer [aria-label="Stop"]')!
    stop.click()
    expect(document.activeElement).toBe(input())
    expect(root.textContent).not.toContain('Applying settings')
    releases[0]()
    await flush()
    held()
    expect(input().value).toBe('draft')
    expect(root.querySelector('[aria-label="Stop"]')).toBeNull()
    await view.onClose()
    manager.dispose()
  })

  test.each(['model', 'thought_level', 'mode', 'slash'] as const)('waits for %s before marking delivery unconfirmed', async category => {
    const { chat, submit, client, prepare, send, releases, held, view, manager } = await running()
    if (category === 'mode') void chat.setOption('mode', 'plan')
    else if (category === 'slash') void chat.setOption('model', 'high')
    else chat.setWantedSettings({ [category]: 'high' })
    submit('next')
    await flush()
    held()
    releases[0]()
    await flush()
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(client.lastPrompt).toBe('next')
    await view.onClose()
    manager.dispose()
  })

  test('connecting for commands or permissions keeps the draft and never sends', async () => {
    const { root, input, write, open, chat, phase, view } = await center('claude')
    const prepare = jest.spyOn(ConversationStore.prototype, 'prepare')
    phase({ kind: 'opening' })
    write('/re')
    expect(open).not.toHaveBeenCalled()
    const check = root.querySelector<HTMLButtonElement>('.ai-chat__slash-check')
    expect(check).not.toBeNull()
    root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
    check!.click()
    expect(open).toHaveBeenCalledTimes(1)
    phase({ kind: 'idle' })
    expect(input().value).toBe('/re')
    expect(prepare).not.toHaveBeenCalled()
    expect(chat.sendCoordinator).not.toHaveBeenCalled()
    await view.onClose()
  })

  test.each(['model', 'thought_level', 'mode'] as const)('a refused or mismatched %s never consumes a waiting row', async category => {
    for (const refusal of [true, false]) {
      const { chat, writes, submit, held, view, manager, root } = await running()
      writes.mockImplementationOnce(async () => { if (refusal) throw new Error('refused') })
      if (category === 'mode') void chat.setOption('mode', 'plan')
      else chat.setWantedSettings({ [category]: 'high' })
      submit('next')
      await flush()
      held()
      expect(root.querySelector('[role=alert]')?.textContent).toMatch(/model|effort|permission/i)
      await view.onClose()
      manager.dispose()
      jest.restoreAllMocks()
    }
  })

  test('a takeover cancels the old send while the model is changing', async () => {
    const { chat, submit, held, view, manager, releases, root, mount } = await running()
    chat.setWantedSettings({ model: 'high' })
    submit('next')
    const second = await mount()
    second.click('Take over here')
    releases[0]()
    await flush()
    held()
    expect(root.querySelector('textarea')?.readOnly).toBe(true)
    await view.onClose()
    await second.view.onClose()
    manager.dispose()
  })

  test.each(['cancel', 'disconnect', 'change project', 'discard', 'replace image'] as const)(
    '%s while applying a setting invalidates the old send', async action => {
      const { chat, submit, client, prepare, receipt, send, click, releases, view, manager, root, write } = await running()
      chat.setWantedSettings({ model: 'high' })
      if (action === 'replace image') {
        write('next')
        await attachImage(root, 'first.png')
        click('Send')
        await attachImage(root, 'second.png', 0)
      } else submit('next')
      if (action === 'cancel') click("Don't send")
      if (action === 'disconnect') client.die()
      if (action === 'discard') {
        jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValue(true)
        click('Discard')
      }
      if (action === 'change project') view.showProject(alpha, { tab: 'tasks' })
      await flush()
      releases[0]()
      await flush()
      expect(prepare).not.toHaveBeenCalled()
      expect(receipt).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      expect(client.prompts).toHaveLength(1)
      await view.onClose()
      manager.dispose()
    },
  )

  test('a simultaneous model and permission change waits for the existing restriction recheck', async () => {
    const { chat, submit, client, releases, held, send, receipt, view, manager } = await running()
    chat.setWantedSettings({ model: 'high' })
    void chat.setOption('mode', 'plan')
    submit('next')
    releases[1]()
    await flush()
    held()
    releases[0]()
    await flush()
    held()
    expect(releases).toHaveLength(3)
    releases[2]()
    await flush()
    expect(send).toHaveBeenCalledTimes(1)
    expect(client.lastPrompt).toBe('next')
    client.say('done')
    client.finish()
    await flush()
    expect(receipt).toHaveBeenCalledTimes(1)
    await view.onClose()
    manager.dispose()
  })

  test('the last model selected on the screen supersedes the previous request', async () => {
    const { chat, submit, root, client, releases, held, send, view, manager } = await running()
    const choose = (id: string) => {
      root.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
      expect(Array.from(document.querySelectorAll<HTMLElement>('.ai-chat-model-picker__host'), el => el.dataset.host)).toEqual(['claude'])
      document.querySelector<HTMLButtonElement>(`[data-model-id="${id}"]`)!.click()
    }
    choose('high')
    submit('next')
    choose('default')
    releases[0]()
    await flush()
    held()
    releases[1]()
    await flush()
    expect(chat.options.find(option => option.category === 'model')?.currentValue).toBe('default')
    expect(client.lastPrompt).toBe('next')
    expect(send).toHaveBeenCalledTimes(1)
    await view.onClose()
    manager.dispose()
  })

  test('selecting a model before connecting is local, and a missing model blocks the first prompt', async () => {
    const { view, manager, root, agents, submit } = await (await throughManager('claude')).launch()
    const prepare = jest.spyOn(ConversationStore.prototype, 'prepare')
    root.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    const model = document.querySelector<HTMLButtonElement>('.ai-chat-model-picker__model:not([data-model-id=""])')
    expect(model).not.toBeNull()
    model!.click()
    expect(agents).toHaveLength(0)
    submit('keep this')
    await flush()
    expect(agents[0].prompts).toEqual([])
    expect(prepare).not.toHaveBeenCalled()
    expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('keep this')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('model')
    await view.onClose()
    manager.dispose()
  })

  test.each(['mode', 'thought_level'] as const)('a model response that lost the chosen %s cannot release a message', async category => {
    const { chat, submit, client, releases, held, view, manager } = await running()
    void chat.setOption(category, category === 'mode' ? 'plan' : 'high')
    releases[0]()
    await flush()
    chat.setWantedSettings({ model: 'high' })
    submit('next')
    client.configOptions = client.configOptions.map(option => option.category === category
      ? { ...option, currentValue: 'default' } as typeof option : option)
    releases[1]()
    await flush()
    held()
    await view.onClose()
    manager.dispose()
  })

  test('IME confirmation and Shift+Enter leave the project draft in the composer', async () => {
    const { write, input, open, view } = await center('codex')
    write('送る前')
    input().dispatchEvent(new CompositionEvent('compositionstart'))
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    input().dispatchEvent(new CompositionEvent('compositionend'))
    const shift = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true })
    input().dispatchEvent(shift)
    expect(shift.defaultPrevented).toBe(false)
    expect(input().value).toBe('送る前')
    expect(open).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('an older retained conversation without a settings check cannot consume a row', async () => {
    const { chat, submit, root, view } = await center('claude')
    Object.assign(chat, { coordinatorSettings: undefined })
    const prepare = jest.spyOn(ConversationStore.prototype, 'prepare')
    submit('keep on update')
    expect(prepare).not.toHaveBeenCalled()
    expect(chat.sendCoordinator).not.toHaveBeenCalled()
    expect(root.querySelector('.ai-chat__end .ai-chat__item')?.textContent).toContain('keep on update')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('reload')
    await view.onClose()
  })

  test('a model and permissions in one project leave a different project disconnected', async () => {
    const { launch, app, mount } = await throughManager('claude')
    const a = await launch()
    await app.vault.create(zeta, '')
    a.root.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    document.querySelector<HTMLButtonElement>('.ai-chat-model-picker__model:not([data-model-id=""])')!.click()
    a.write('only A')
    const b = await mount(zeta)
    expect(b.input().value).toBe('')
    expect(b.root.querySelector('.ai-chat-model-picker__title')?.textContent).toBe('Claude')
    expect(b.root.querySelector('.ai-chat-mode__trigger')?.textContent).toBe('Auto')
    expect(a.agents).toHaveLength(0)
    await a.view.onClose()
    await b.view.onClose()
    a.manager.dispose()
  })

  test('a failed enqueue keeps the draft, the attached note and the last image', async () => {
    const { app, root, input, write, click, view, open } = await center('claude')
    const file = await app.vault.create('Brief.md', 'example')
    Object.assign(app.workspace, { getActiveFile: () => file, getLastOpenFiles: () => [] })
    Object.assign(app.vault, { getRoot: () => file.parent })
    const scroll = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = jest.fn()
    try {
      write('check @Brief')
      root.querySelector<HTMLElement>('.ai-chat__slash-row')!.dispatchEvent(new MouseEvent('mousedown'))
      await attachImage(root, 'first.png')
      await attachImage(root, 'second.png')
      jest.spyOn(ConversationStore.prototype, 'enqueue').mockReturnValueOnce({ status: 'unsaved' })
      click('Send')
      expect(input().value).toBe('check @Brief ')
      expect(input().readOnly).toBe(true)
      expect(root.querySelector('.ai-chat__attachment-name')?.textContent).toBe('Brief')
      expect(Array.from(root.querySelectorAll('.ai-chat__attachment img'), img => img.getAttribute('alt'))).toEqual(['second.png'])
      expect(open).not.toHaveBeenCalled()
    } finally {
      HTMLElement.prototype.scrollIntoView = scroll
      await view.onClose()
    }
  })
})

describe('project queue layout', () => {
  test('disables an empty send except for a saved image that needs reattaching', async () => {
    const { root, view, write, mount, open } = await center('claude')
    const send = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.ai-chat__send')!
    expect(send(root).disabled).toBe(true)
    write('message')
    expect(send(root).disabled).toBe(false)
    write('   ')
    expect(send(root).disabled).toBe(true)
    await attachImage(root, 'draft.png')
    expect(send(root).disabled).toBe(false)
    await view.onClose()
    const again = await mount()
    expect(send(again.root).disabled).toBe(false)
    again.click('Send')
    expect(again.root.querySelector('[role=alert]')?.textContent).toContain('Attach the image again')
    expect(open).not.toHaveBeenCalled()
    await again.view.onClose()
  })

  test('shows the settings wait and cancel on the affected row, also after a draft edit', async () => {
    const { root, view, chat, submit, click, write } = await center('claude')
    jest.spyOn(chat, 'coordinatorSettings').mockReturnValue('pending')
    submit('check my settings')
    write('next draft')
    const row = () => root.querySelector('.ai-chat__queue > .ai-chat__queued')
    expect(row()?.querySelector('.ai-chat__queued-label')?.textContent).toBe('Applying settings')
    expect(row()?.querySelector('.ai-chat__queued-text')?.textContent).toBe('check my settings')
    expect(row()?.textContent).toContain("Don't send")
    click("Don't send")
    expect(row()?.querySelector('.ai-chat__queued-label')?.textContent).toBe('Not sent')
    expect(row()?.textContent).not.toContain("Don't send")
    expect(row()?.querySelector('.ai-chat__queued-text')?.textContent).toBe('check my settings')
    expect(row()?.textContent).toContain('Send now')
    expect(root.querySelector('textarea')?.value).toBe('next draft')
    expect(chat.sendCoordinator).not.toHaveBeenCalled()
    await view.onClose()
  })

  test('keeps delivery status and actions on the right message and wraps the takeover button', async () => {
    const { root, view, submit, phase, mount } = await center('claude')
    submit('first')
    submit('second')
    phase({ kind: 'idle' })
    const rows = root.querySelectorAll('.ai-chat__queue > .ai-chat__queued')
    expect(Array.from(rows, row => Array.from(row.children, el => el.textContent))).toEqual([
      ['Delivery unconfirmed', 'first', 'Resend', 'Discard'],
      ['Not sent', 'second', 'Send now', 'Discard'],
    ])
    const other = await mount()
    expect(other.root.querySelector('.ai-chat__queue-send button')?.textContent).toBe('Take over here')
    await other.view.onClose()
    await view.onClose()
  })
})

test('only the row applying project settings hides Send now', async () => {
  const { chat, submit, root, view } = await center('claude')
  jest.spyOn(chat, 'coordinatorSettings').mockReturnValue('pending')
  submit('first')
  submit('second')
  const rows = root.querySelectorAll('.ai-chat__queued')
  expect(rows[0].textContent).not.toContain('Send now')
  expect(rows[0].textContent).toContain('Discard')
  expect(rows[1].textContent).toContain('Send now')
  expect(chat.sendCoordinator).not.toHaveBeenCalled()
  await view.onClose()
})

test('the project keeps a stopped message on reopening until discard is confirmed', async () => {
  const { chat, submit, click, view, mount } = await center('claude')
  jest.spyOn(chat, 'coordinatorSettings').mockReturnValue('pending')
  submit('keep this row')
  click("Don't send")
  await view.onClose()
  const again = await mount()
  const text = () => again.root.querySelector('.ai-chat__queued-text')?.textContent
  expect(again.input().value).toBe('')
  expect(text()).toBe('keep this row')
  const confirm = jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValueOnce(false)
  again.click('Discard')
  await flushAsync()
  expect(text()).toBe('keep this row')
  confirm.mockResolvedValueOnce(true)
  again.click('Discard')
  await flushAsync()
  expect(text()).toBeUndefined()
  expect(chat.sendCoordinator).not.toHaveBeenCalled()
  await again.view.onClose()
})

describe('project settings across turns', () => {
  function configure(client: FakeAcpClient) {
    const option = (category: string, values: string[]) => ({
      category, id: category, name: category, type: 'select' as const, currentValue: values[0],
      options: values.map(value => ({ value, name: value })),
    })
    client.configOptions = [
      option('model', ['default', 'sonnet', 'opus[1m]', 'haiku']),
      option('thought_level', ['medium', 'high']),
      option('mode', ['default', 'plan', 'acceptEdits', 'auto', 'other', 'bypassPermissions']),
    ]
    const resume = client.resumeSession.bind(client)
    client.resumeSession = async id => {
      const result = await resume(id)
      client.events.onConfig?.(client.configOptions)
      return result
    }
  }

  async function started(host: 'claude' | 'codex' = 'claude') {
    const { launch, plugin, app } = await throughManager(host)
    const screen = await launch(client => {
      configure(client)
      if (host === 'codex') client.configOptions = JSON.parse(JSON.stringify(client.configOptions).replace(/"auto"/gu, '"agent"')) as typeof client.configOptions
    })
    screen.submit('start')
    await flush()
    const client = screen.agents[0]
    client.say('response')
    client.finish()
    await flush()
    const chat = screen.manager.getConversation(screen.manager.getChatThreads()!.list()[0].id)!
    return { ...screen, client, chat, plugin, app }
  }

  function chooseMode(root: HTMLElement, name: string) {
    root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
    Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row'))
      .find(row => row.querySelector('span > span')?.textContent === name)!.click()
  }

  function notifyMode(client: FakeAcpClient, value: string) {
    client.configOptions = client.configOptions.map(o => o.category === 'mode' ? { ...o, currentValue: value } as typeof o : o)
    client.events.onUpdate({ sessionUpdate: 'config_option_update', configOptions: client.configOptions })
    client.events.onConfig?.(client.configOptions, value)
  }

  const planText = '1. 内容を整理する。\n2. 案内文を作る。'
  async function requestPlan(variant: string, locale: 'ja' | 'en' = 'en', clear?: PermissionOption) {
    setObsidianLanguage(locale)
    const screen = await started(variant === 'codex' ? 'codex' : 'claude')
    const { client, root, submit } = screen
    chooseMode(root, locale === 'ja' ? '計画' : 'plan')
    await flush()
    submit('make a plan')
    await flush()
    const names: Record<string, string> = variant === 'missing names' ? { plan: 'Plan' } : {
      plan: 'Plan', default: variant === 'custom' ? 'Always ask' : 'Manual', auto: 'Auto', acceptEdits: 'Accept edits',
    }
    client.configOptions[2] = {
      ...client.configOptions[2], type: 'select', currentValue: 'plan',
      options: Object.entries(names).map(([value, name]) => ({ value, name })),
    }
    notifyMode(client, 'plan')
    const options: PermissionOption[] = [
      { optionId: 'exit-plan-auto', name: 'Yes, and use auto mode', kind: 'allow_always' },
      { optionId: 'exit-plan-bypass', name: 'Yes, and bypass permissions', kind: 'allow_always' },
      { optionId: 'exit-plan-default', name: 'Yes, manually approve edits', kind: 'allow_once' },
      { optionId: 'reject', name: 'No, keep planning', kind: 'reject_once' },
    ]
    if (variant === 'edits') options.splice(0, 2, { optionId: 'exit-plan-accept-edits', name: 'Yes, auto-accept edits', kind: 'allow_always' })
    if (variant === 'bypass first') [options[0], options[1]] = [options[1], options[0]]
    if (variant === 'unknown') options.push({ optionId: 'other', name: 'Other', kind: 'allow_once' })
    if (variant === 'duplicate') options.push(options[0])
    if (variant === 'mapped rejection') options[0].kind = 'reject_once'
    if (variant === 'one-time bypass') options[1].kind = 'allow_once'
    if (clear) options.unshift(clear)
    const title = variant === 'custom' ? 'Ready to code?' : variant === 'missing names' ? 'ExitPlanMode' : 'Approve Plan'
    const toolCall = { toolCallId: 'plan', title }
    const content = [{ type: 'content' as const, content: { type: 'text' as const, text: planText } }]
    const update = variant === 'bypass first'
    client.events.onUpdate({ sessionUpdate: 'tool_call', ...toolCall, kind: 'switch_mode',
      content: update || variant === 'no text' ? [] : content })
    if (update) client.events.onUpdate({ sessionUpdate: 'tool_call_update', ...toolCall, kind: 'switch_mode', content })
    const answer = client.events.onPermission({ sessionId: 'session-1', toolCall, options }, new AbortController().signal)
    await flush()
    const card = root.querySelector<HTMLElement>('.ai-chat__permission')!
    const buttons = Array.from(card.querySelectorAll('button'))
    return { screen, card, buttons, answer }
  }

  async function answerPlan(optionId: string, variant = 'auto', locale: 'ja' | 'en' = 'en') {
    const edits = optionId === 'exit-plan-accept-edits'
    const { screen, card, buttons, answer } = await requestPlan(edits ? 'edits' : variant, locale)
    const labels = buttons.map(button => button.textContent)
    if (variant === 'unknown' || variant === 'mapped rejection') {
      expect(card.firstElementChild?.textContent).toBe('Allow this?')
      expect(card.textContent).toContain('Approve Plan')
      expect(card.textContent).not.toContain('bypass')
      buttons[variant === 'unknown' ? 3 : 0].click()
    } else {
      const ja = locale === 'ja'
      expect(card.firstElementChild?.textContent).toBe(ja ? 'この計画で進めますか？' : 'Proceed with this plan?')
      expect(card.textContent).not.toMatch(/Approve Plan|ExitPlanMode|Ready to code/)
      expect(card.querySelector('pre')?.textContent).toBe(planText)
      expect(labels).toEqual(ja
        ? ['進める · 毎回確認', edits ? '進める · 編集を自動で許可' : '進める · 自動', '計画を続ける']
        : [variant === 'custom' ? 'Proceed · Always ask' : 'Proceed · Manual', edits ? 'Proceed · Accept edits' : 'Proceed · Auto', 'Keep planning'])
      buttons[optionId === 'reject' ? 2 : optionId === 'exit-plan-default' ? 0 : 1].click()
    }
    expect(await answer).toEqual({ outcome: 'selected', optionId })
    return screen
  }

  test.each(['ja', 'en'] as const)('plan card orders Claude choices and returns each answer by id in %s', async locale => {
    for (const [id, variant] of [['exit-plan-auto', 'auto'], ['exit-plan-default', 'bypass first'],
      ['exit-plan-accept-edits', 'edits'], ['reject', 'bypass first'], ['exit-plan-auto', 'missing names'], ['exit-plan-default', 'custom']]) {
      const { view, manager } = await answerPlan(id, variant, locale)
      await view.onClose()
      manager.dispose()
    }
  })

  const clearOptions = [
    { variant: 'auto', optionId: 'exit-plan-clear-auto', name: 'Yes, clear context (42% used) and use auto mode' },
    { variant: 'bypass first', optionId: 'exit-plan-clear-bypass', name: 'Yes, clear context and bypass permissions' },
    { variant: 'edits', optionId: 'exit-plan-clear-accept-edits', name: 'Yes, clear context and auto-accept edits' },
  ]
  test.each([
    ['0.89.1', true], ['0.108.0', true], ['0.108.0', false], ['0.117.0', true],
    ['0.117.0', false], ['0.117.1', false], ['0.119.0', false],
  ] as const)('Claude %s plan card with clear context offered: %s', async (_version, clear) => {
    for (const { variant, optionId, name } of clearOptions) {
      const { screen, card, buttons, answer } = await requestPlan(variant, 'en', clear ? { optionId, name, kind: 'allow_always' } : undefined)
      expect(card.firstElementChild?.textContent).toBe('Proceed with this plan?')
      expect(card.querySelector('pre')?.textContent).toBe(planText)
      const edits = variant === 'edits'
      expect(buttons.map(b => b.textContent)).toEqual(['Proceed · Manual', edits ? 'Proceed · Accept edits' : 'Proceed · Auto', 'Keep planning'])
      buttons[1].click()
      expect(await answer).toEqual({ outcome: 'selected', optionId: edits ? 'exit-plan-accept-edits' : 'exit-plan-auto' })
      await screen.view.onClose()
      screen.manager.dispose()
    }
  })

  test.each(clearOptions)('fallback plan card never offers $optionId or bypass', async ({ optionId, name }) => {
    const { screen, card, buttons, answer } = await requestPlan('auto', 'en', { optionId, name, kind: 'allow_once' })
    expect(card.firstElementChild?.textContent).toBe('Allow this?')
    expect(card.textContent).not.toMatch(/clear context|bypass/)
    expect(buttons).toHaveLength(3)
    buttons[2].click()
    expect(await answer).toEqual({ outcome: 'selected', optionId: 'reject' })
    await screen.view.onClose()
    screen.manager.dispose()
  })

  test.each(['one-time bypass', 'duplicate', 'codex', 'no text'])('plan card keeps the original prompt for %s', async variant => {
    const { screen, card, buttons, answer } = await requestPlan(variant)
    expect(card.firstElementChild?.textContent).toBe('Allow this?')
    expect(card.textContent).toContain('Approve Plan')
    expect(card.textContent).not.toContain('bypass')
    expect(buttons.map(b => b.textContent)).toContain('Allow · Yes, manually approve edits')
    buttons[buttons.length - 1].click()
    expect(await answer).toEqual({ outcome: 'selected', optionId: 'reject' })
    await screen.view.onClose()
    screen.manager.dispose()
  })

  test.each(['Edit Brief.md', 'Run command'])('ordinary permission card keeps its labels for %s', async title => {
    const { client, root, submit, view, manager } = await started()
    submit('start a task')
    await flush()
    const answer = client.events.onPermission({
      sessionId: 'session-1', toolCall: { toolCallId: 'task', title,
        content: [{ type: 'content', content: { type: 'text', text: 'Details' } }] },
      options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }],
    }, new AbortController().signal)
    await flush()
    const card = root.querySelector<HTMLElement>('.ai-chat__permission')!
    expect(Array.from(card.children, el => el.textContent)).toEqual(['Allow this?', title, 'Details', 'Allow', 'Do not allow'])
    card.querySelector('button')!.click()
    expect(await answer).toEqual({ outcome: 'selected', optionId: 'yes' })
    await view.onClose()
    manager.dispose()
  })

  test.each([
    ['exit-plan-auto', 'auto'], ['exit-plan-accept-edits', 'acceptEdits'], ['exit-plan-default', 'default'],
  ])('plan card %s sends once with the approved mode', async (id, mode) => {
    const { client, submit, view, manager } = await answerPlan(id)
    notifyMode(client, mode)
    client.say('done')
    client.finish()
    await flush()
    const sent: unknown[] = []
    const prompt = client.prompt.bind(client)
    client.prompt = (...args) => {
      sent.push(client.configOptions[2].currentValue)
      return prompt(...args)
    }
    submit('continue')
    await flush()
    expect(sent).toEqual([mode])
    expect(client.lastPrompt).toBe('continue')
    await view.onClose()
    manager.dispose()
  })

  test.each([
    ['different mode', 'exit-plan-default'], ['full access', 'exit-plan-auto'],
    ['unknown option', 'other'], ['second change', 'exit-plan-auto'],
    ['after reply', 'exit-plan-auto'], ['after reconnect', 'exit-plan-auto'],
    ['display mismatch', 'exit-plan-default'], ['keep planning', 'reject'], ['mapped rejection', 'exit-plan-auto'],
  ])('plan card cannot authorize %s', async (reason, id) => {
    const variant = reason === 'mapped rejection' ? reason : id === 'other' ? 'unknown' : 'auto'
    const { client, agents, root, submit, view, manager } = await answerPlan(id, variant)
    client.say('working')
    if (reason === 'after reconnect') {
      client.die()
      await flush()
      root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
      document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
      await flush()
      expect(agents).toHaveLength(2)
      jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValueOnce(true)
      Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Discard')!.click()
      await flush()
      notifyMode(agents[1], 'auto')
    } else {
      if (reason === 'second change') {
        notifyMode(client, 'auto')
        notifyMode(client, 'plan')
      }
      if (reason === 'display mismatch') {
        notifyMode(client, 'default')
        client.events.onConfig?.(client.configOptions.map(o => o.category === 'mode' ? { ...o, currentValue: 'auto' } as typeof o : o))
      } else if (reason !== 'after reply') notifyMode(client, reason === 'full access' ? 'bypassPermissions' : 'auto')
      client.finish()
      await flush()
      if (reason === 'after reply') notifyMode(client, 'auto')
    }
    submit('hold this')
    await flush()
    expect(agents.flatMap(a => a.prompts)).toHaveLength(2)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('hold this')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    await view.onClose()
    manager.dispose()
  })

  function pickPermission(root: HTMLElement, mode: string) {
    chooseMode(root, mode)
    if (mode === 'bypassPermissions') document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!.click()
  }

  function picture(root: HTMLElement) {
    return [root.querySelector('.ai-chat-model-picker__title')?.textContent,
      root.querySelector('.ai-chat-mode__trigger')?.textContent?.replace(/^Pending: /, '')]
  }

  function atDelivery(client: FakeAcpClient, deliveries: Array<Array<string | undefined>>) {
    const send = client.prompt.bind(client)
    client.prompt = (...args) => {
      const current = (category: string) => client.configOptions.find(o => o.category === category)?.currentValue
      deliveries.push([[current('model'), current('thought_level')].filter(Boolean).join(' · '), String(current('mode'))])
      return send(...args)
    }
  }

  async function chooseModel(root: HTMLElement, id: string, level?: string) {
    root.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    if (level) document.querySelector<HTMLButtonElement>(`[data-effort="${level}"]`)!.click()
    document.querySelector<HTMLButtonElement>(`[data-model-id="${id}"]`)!.click()
    await flush()
  }

  test.each([
    ['offline Opus', 'opus[1m]', 'high'], ['offline Haiku', 'haiku', ''],
    ['offline missing High', 'opus[1m]', 'high'], ['live missing High', 'opus[1m]', 'medium'],
    ['same model', 'sonnet', 'high'], ['same model without effort in pick', 'sonnet', 'high'],
    ['model and effort', 'opus[1m]', 'medium'], ['agent supplied High', 'opus[1m]', 'high'],
  ])('project settings at delivery: %s', async (scenario, model, effort) => {
    const deliveries: Array<Array<string | undefined>> = []
    const { root, submit, agents, manager, view } = await (await throughManager('claude')).launch(client => {
      configure(client)
      atDelivery(client, deliveries)
      const set = client.setConfigOption.bind(client)
      client.setConfigOption = async (id, value) => {
        if (value === 'haiku') client.configOptions = client.configOptions.filter(o => o.category !== 'thought_level')
        if (value === 'opus[1m]' && scenario.includes('missing')) {
          client.configOptions[1] = { ...client.configOptions[1], type: 'select', currentValue: 'medium',
            options: [{ name: 'medium', value: 'medium' }] }
        }
        await set(id, value)
      }
    })
    submit('start')
    await flush()
    const client = agents[0]
    client.say('response')
    client.finish()
    await flush()
    deliveries.length = 0
    if (scenario === 'agent supplied High') {
      await manager.getConversation(manager.getChatThreads()!.list()[0].id)!.setOption('model', 'sonnet')
      await client.setConfigOption('thought_level', 'high')
    } else await chooseModel(root, 'sonnet', 'high')
    expect(picture(root)[0]).toBe('sonnet · high')
    if (!scenario.startsWith('live')) {
      client.die()
      await flush()
    }
    if (scenario === 'same model without effort in pick') {
      manager.getConversation(manager.getChatThreads()!.list()[0].id)!.setWantedSettings({ model })
    } else await chooseModel(root, model, scenario === 'model and effort' ? effort : undefined)
    pickPermission(root, 'plan')
    await flush()
    const shown = picture(root)
    expect(shown).toEqual([[model, effort].filter(Boolean).join(' · '), 'plan'])
    submit('next')
    await flush()
    if (scenario.includes('missing')) {
      expect(deliveries).toEqual([])
      expect(root.querySelector('[role=alert]')?.textContent).toContain('effort')
      expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('next')
    } else expect(deliveries).toEqual([shown])
    await view.onClose()
    manager.dispose()
  })

  const efforts = ['chosen', 'refused', 'unset'].flatMap(history => ['high', 'medium', 'none'].flatMap(level =>
    ['different', 'same', 'both', 'unchanged'].filter(action => level !== 'none' || action !== 'both')
      .map(action => ({ history, level, action }))))
  efforts.push({ history: 'chosen', level: 'medium', action: 'default' })
  efforts.push({ history: 'chosen', level: 'none', action: 'same with hidden effort' })
  efforts.push({ history: 'refused', level: 'medium', action: 'saved defaults' })
  test.each(efforts)('offline effort: $history / $level / $action', async ({ history, level, action }) => {
    const deliveries: Array<Array<string | undefined>> = []
    const writes: string[] = []
    const limited = history === 'chosen' && level === 'medium'
    const { root, submit, agents, manager, view } = await (await throughManager('claude')).launch((client, index) => {
      configure(client)
      atDelivery(client, deliveries)
      const effort = client.configOptions[1]
      if (index && history === 'unset' && level === 'high') effort.currentValue = 'high'
      const set = client.setConfigOption.bind(client)
      client.setConfigOption = async (id, value) => {
        if (id === 'thought_level') {
          if (index) writes.push(value)
          if (!index && history === 'refused' && value === 'high') throw new AcpRequestError(-1, 'unavailable')
        }
        if (value === 'opus[1m]' && limited) {
          client.configOptions[1] = { ...effort, type: 'select', currentValue: 'medium',
            options: [{ name: 'medium', value: 'medium' }] }
        }
        if (value === 'haiku' && (index || action !== 'same with hidden effort')) {
          client.configOptions = client.configOptions.filter(o => o.category !== 'thought_level')
        }
        await set(id, value)
      }
    })
    submit('start')
    await flush()
    const client = agents[0]
    client.say('response')
    client.finish()
    await flush()
    deliveries.length = 0
    const chat = manager.getConversation(manager.getChatThreads()!.list()[0].id)!
    await chat.setOption('model', 'sonnet')
    if (history !== 'unset') await chooseModel(root, 'sonnet', 'high')
    if (level === 'high' && history !== 'chosen') {
      client.configOptions[1].currentValue = 'high'
      client.events.onConfig?.(client.configOptions)
      await flush()
    }
    const before = limited ? 'opus[1m]' : level === 'none' ? 'haiku' : 'sonnet'
    if (before !== 'sonnet') await chooseModel(root, before)
    expect(picture(root)[0]).toBe(level === 'none' ? before : before + ' · ' + level)
    client.die()
    await flush()
    const other = before === 'sonnet' ? 'opus[1m]' : 'sonnet'
    const unchanged = action === 'unchanged' || action === 'saved defaults'
    const model = action === 'default' ? 'default' : action.startsWith('same') || unchanged ? before : other
    const amount = action === 'both' ? (level === 'medium' && !limited ? 'high' : 'medium') : level
    if (!unchanged) await chooseModel(root, model, action === 'both' ? amount : undefined)
    if (action === 'saved defaults') chat.setWantedSettings({ model, thought_level: amount, fromDefaults: true })
    pickPermission(root, 'plan')
    await flush()
    const shown = picture(root)
    expect(shown).toEqual([amount === 'none' ? model : model + ' · ' + amount, 'plan'])
    submit('next')
    await flush()
    if (unchanged && (limited || (history === 'refused' && level !== 'none'))) {
      expect(deliveries).toEqual([])
      expect(root.querySelector('[role=alert]')?.textContent).toContain('effort')
      expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('next')
    } else if (level === 'none' && action === 'different') {
      // No control was shown on Haiku. Sonnet supplies its own default without a write.
      expect(deliveries).toEqual([[shown[0] + ' · medium', shown[1]]])
      expect(writes).toEqual([])
    } else {
      expect(deliveries).toEqual([shown])
      if (level === 'none') expect(writes).toEqual([])
    }
    await view.onClose()
    manager.dispose()
  })

  const modes = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']

  test.each(modes.flatMap(mode => ['failure', 'sign-in', 'stop'].map(reason => ({ mode, reason }))))(
    'confirmed permission at reopening: $mode / $reason', async ({ mode, reason }) => {
      const deliveries: Array<Array<string | undefined>> = []
      const { root, submit, agents, manager, click, view } = await (await throughManager('claude')).launch((client, index) => {
        configure(client)
        atDelivery(client, deliveries)
        client.signInMethods = [{ id: 'login', name: 'Login' }]
        if (index !== 1) return
        if (reason === 'failure') client.failSession = new AcpExitError('gone', 1)
        if (reason === 'sign-in') client.failSession = new AcpAuthRequiredError('expired', client.signInMethods)
        if (reason === 'stop') client.resumeSession = () => new Promise(() => {})
      })
      submit('start')
      await flush()
      const client = agents[0]
      client.say('response')
      client.finish()
      await flush()
      deliveries.length = 0
      if (client.configOptions[2].currentValue === mode) {
        pickPermission(root, 'plan')
        await flush()
      }
      pickPermission(root, mode)
      await flush()
      expect(client.configOptions[2].currentValue).toBe(mode)
      client.die()
      await flush()
      submit('next')
      await flush()
      if (reason === 'stop') root.querySelector<HTMLButtonElement>('.ai-chat__composer [aria-label="Stop"]')!.click()
      if (reason === 'sign-in') click('Sign in')
      await flush()
      expect(deliveries).toEqual([])
      expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
      expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('next')
      click('Send now')
      await flush()
      if (mode === 'bypassPermissions') {
        expect(deliveries).toEqual([])
        expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
        expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('next')
        expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
        pickPermission(root, mode)
        await flush()
        expect(deliveries).toEqual([])
        click('Send now')
        await flush()
      }
      expect(deliveries.map(([, permission]) => permission)).toEqual([mode])
      expect(agents.at(-1)?.lastPrompt).toBe('next')
      await view.onClose()
      manager.dispose()
    })

  // Inject the competing replies at the live setting boundary, then use the actual picker and sender.
  const failures = ['manual check', 'recheck', 'overlapping reports', 'restore before Plan', 'conflict',
    'opening recheck', 'lost request']
  const recoveries = failures.flatMap(reason => modes.flatMap(mode => ['new', 'waiting'].flatMap(line =>
    [false, true].map(reselect => ({ reason, mode, line, reselect })))))
  test.each(recoveries)('offline permission: $reason / $mode / $line / reselect=$reselect', async ({ reason, mode, line, reselect }) => {
    const deliveries: Array<Array<string | undefined>> = []
    const { root, submit, agents, manager, click, view } = await (await throughManager('claude')).launch((client, index) => {
      configure(client)
      // Without a new choice, none of the five values reported on reconnection can release the message.
      const reported = client.configOptions[2]
      if (index && !reselect && reported.type === 'select') reported.currentValue = mode
      atDelivery(client, deliveries)
    })
    submit('start')
    await flush()
    if (line === 'waiting') submit('next')
    const client = agents[0]
    client.say('response')
    client.finish()
    await flush()
    deliveries.length = 0
    const chat = manager.getConversation(manager.getChatThreads()!.list()[0].id)!
    const active = chat['client']!
    const write = jest.spyOn(client, 'setConfigOption')
    const refused = new AcpRequestError(-32602, 'refused')
    if (reason === 'lost request') {
      write.mockImplementationOnce(() => new Promise<void>(() => {}))
      pickPermission(root, 'bypassPermissions')
    } else if (reason === 'opening recheck') {
      await chat.setOption('mode', 'plan')
      const pick = { value: 'plan', explicit: true }
      chat['openingMode'] = pick
      write.mockRejectedValueOnce(new AcpExitError('gone', 1))
      await expect(chat['confirmOpeningMode'](active, pick, [Promise.resolve('auto')])).rejects.toThrow(AcpExitError)
    } else if (reason === 'conflict') {
      write.mockResolvedValueOnce()
      await chat.setOption('mode', 'plan')
    } else if (reason === 'restore before Plan') {
      write.mockRejectedValueOnce(new Error('lost response')).mockRejectedValueOnce(refused)
      await Promise.all([chat.setOption('mode', 'acceptEdits'), chat.setOption('mode', 'plan')])
    } else {
      await chat.setOption('mode', 'default')
      write.mockRejectedValueOnce(refused)
      if (reason === 'manual check') chat['manualRefusal'] = 'checking'
      if (reason === 'overlapping reports') chat['settingReports'].add(Promise.resolve(null))
      await chat['changeMode'](active, 'mode', 'plan', 'default', reason === 'recheck' ? 'recheck' : 'menu')
    }
    await flush()
    client.die()
    await flush()
    expect(chat['modeUnconfirmed']).toBe(true)
    if (reselect) {
      pickPermission(root, mode)
      await flush()
      expect(root.querySelector('.ai-chat-mode__trigger')?.textContent).toBe('Pending: ' + mode)
    }
    if (line === 'waiting') click('Send now')
    else submit('next')
    await flush()
    expect(deliveries.map(([, permission]) => permission)).toEqual(reselect ? [mode] : [])
    if (reselect) expect(agents[1].lastPrompt).toBe('next')
    else {
      expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
      expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('next')
      expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    }
    await view.onClose()
    manager.dispose()
  })

  test.each(['unchosen', 'mismatch', 'fresh mismatch', 'failed connection'])('two reconnects cannot revive offline full access: %s', async reason => {
    const { root, submit, agents, manager, click, view } = await (await throughManager('claude')).launch((client, index) => {
      configure(client)
      if (reason === 'failed connection' && index === 1) client.failSession = new AcpExitError('gone', 1)
    })
    submit('start')
    await flush()
    const client = agents[0]
    client.say('response')
    client.finish()
    await flush()
    if (reason !== 'fresh mismatch') {
      jest.spyOn(client, 'setConfigOption').mockResolvedValueOnce()
      pickPermission(root, 'bypassPermissions')
    }
    await flush()
    client.die()
    await flush()
    if (reason !== 'unchosen') {
      pickPermission(root, 'bypassPermissions')
      await flush()
      if (reason.endsWith('mismatch')) {
        const chat = manager.getConversation(manager.getChatThreads()!.list()[0].id)!
        chat['openingMode']!.value = 'plan'
      }
    }
    submit('next')
    await flush()
    expect(agents[1].prompts).toHaveLength(0)
    if (reason !== 'failed connection') agents[1].die()
    await flush()
    click('Send now')
    await flush()
    expect(agents[2].prompts).toHaveLength(0)
    expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('next')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    await view.onClose()
    manager.dispose()
  })

  const transitions = modes.flatMap(mode => ['confirmed', 'unconfirmed', 'pending'].flatMap(state =>
    ['exit', 'sign-in', 'reconnect'].map(reason => ({ mode, state, reason }))))

  test.each(transitions)('permission recovery $mode / $state / $reason', async ({ mode, state, reason }) => {
    const { client, chat, root, submit, click, agents, view, manager } = await started()
    if (client.configOptions[2].currentValue === mode) await chat.setOption('mode', mode === 'plan' ? 'default' : 'plan')
    if (reason === 'sign-in') {
      submit('expire login')
      await flush()
    }
    let fail: ((error: Error) => void) | undefined
    if (state === 'pending') {
      jest.spyOn(client, 'setConfigOption').mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject }))
    } else if (state === 'unconfirmed') {
      jest.spyOn(client, 'setConfigOption').mockResolvedValueOnce()
    }
    pickPermission(root, mode)
    await flush()
    expect(chat.permissionChange?.kind ?? 'confirmed').toBe(state)
    if (state === 'confirmed') expect(client.configOptions[2].currentValue).toBe(mode)
    if (reason === 'sign-in') {
      client.signInMethods = [{ id: 'login', name: 'Login' }]
      client.fail(new AcpAuthRequiredError('expired', client.signInMethods))
      await flush()
      click('Sign in')
    } else {
      client.die()
      await flush()
      if (reason === 'reconnect') {
        root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
        document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
      }
    }
    await flush()
    fail?.(new AcpExitError('gone', 1))
    await flush()
    if (reason === 'sign-in' && root.querySelector('.ai-chat__queued')) {
      jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValueOnce(true)
      click('Discard')
      await flush()
    }
    submit('only once')
    await flush()
    const next = agents[1]
    const current = manager.getConversation(manager.getChatThreads()!.list()[0].id)!
    // A sign-in does not silently reapply full access. Interrupted restrictions can be verified on the new client.
    const mustPick = state === 'unconfirmed' || (state === 'pending' && !['default', 'plan'].includes(mode)) ||
      (reason === 'sign-in' && mode === 'bypassPermissions')
    const reported = String(next.configOptions[2].currentValue)
    if (mustPick) {
      expect(next.prompts).toHaveLength(0)
      expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
      expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('only once')
      expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
      pickPermission(root, reported)
      await flush()
      expect(next.prompts).toHaveLength(0)
      click('Send now')
      await flush()
    }
    expect(current.coordinatorSettings()).toBe('ready')
    expect(next.configOptions[2].currentValue).toBe(mustPick ? reported : mode)
    expect(next.prompts).toHaveLength(1)
    expect(next.lastPrompt).toBe('only once')
    await view.onClose()
    manager.dispose()
  })

  test('permission recovery after a second exit applying offline full access', async () => {
    const { submit, root, agents, click, view, manager } = await (await throughManager('claude')).launch((client, index) => {
      configure(client)
      if (index !== 1) return
      const set = client.setConfigOption.bind(client)
      client.setConfigOption = async (id, value) => {
        if (value !== 'bypassPermissions') return set(id, value)
        client.die()
        throw new AcpExitError('gone', 1)
      }
    })
    submit('first')
    await flush()
    agents[0].say('done')
    agents[0].finish()
    await flush()
    agents[0].die()
    await flush()
    pickPermission(root, 'bypassPermissions')
    await flush()
    submit('keep')
    await flush()
    expect(agents[1].prompts).toHaveLength(0)
    jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValue(true)
    click('Send now')
    await flush()
    expect(agents[2].prompts).toHaveLength(0)
    expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('keep')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    await view.onClose()
    manager.dispose()
  })

  test('permission recovery after a conflicting Plan notification and exit', async () => {
    const { client, submit, root, agents, click, view, manager } = await started()
    let finish!: () => void
    jest.spyOn(client, 'setConfigOption').mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    pickPermission(root, 'bypassPermissions')
    await flush()
    notifyMode(client, 'plan')
    finish()
    await flush()
    submit('keep')
    await flush()
    expect(client.prompts).toHaveLength(1)
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    client.die()
    await flush()
    click('Send now')
    await flush()
    expect(agents[1].prompts).toHaveLength(0)
    expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('keep')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    await view.onClose()
    manager.dispose()
  })

  test('offline model change drops the previous effort only for a different model', async () => {
    const { submit, agents, view, manager } = await (await throughManager('claude')).launch((client, index) => {
      configure(client)
      if (index) {
        const set = client.setConfigOption.bind(client)
        client.setConfigOption = async (id, value) => {
          if (value === 'haiku') client.configOptions = client.configOptions.filter(o => o.category !== 'thought_level')
          await set(id, value)
        }
      }
    })
    submit('start')
    await flush()
    agents[0].say('response')
    agents[0].finish()
    await flush()
    const chat = manager.getConversation(manager.getChatThreads()!.list()[0].id)!
    chat.setWantedSettings({ thought_level: 'high' })
    await flush()
    agents[0].die()
    await flush()
    chat.setWantedSettings({ model: 'haiku' })
    submit('next')
    await flush()
    expect(agents[1].configOptions[0].currentValue).toBe('haiku')
    expect(agents[1].prompts).toHaveLength(1)
    expect(agents[1].lastPrompt).toBe('next')
    await view.onClose()
    manager.dispose()
  })

  test.each(['sign-in', 'exit'])('model application interrupted by %s is not a refusal', async reason => {
    const { root, agents, submit, click, view, manager } = await (await throughManager('claude')).launch((client, index) => {
      configure(client)
      if (index) return
      client.signInMethods = [{ id: 'x', name: 'x' }]
      client.setConfigOption = async () => {
        if (reason === 'sign-in') throw new AcpAuthRequiredError('login', client.signInMethods)
        client.die()
        throw new AcpExitError('gone', 1)
      }
    })
    root.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    document.querySelector<HTMLButtonElement>('[data-model-id="sonnet"]')!.click()
    submit('hello')
    await flush()
    if (reason === 'sign-in') {
      click('Sign in')
      await flush()
    }
    expect(agents.flatMap(agent => agent.prompts)).toHaveLength(0)
    click('Send now')
    await flush()
    expect(agents[1].configOptions[0].currentValue).toBe('sonnet')
    expect(agents[1].prompts).toHaveLength(1)
    expect(agents[1].lastPrompt).toBe('hello')
    await view.onClose()
    manager.dispose()
  })

  test('full access during instruction preparation cannot reach the agent', async () => {
    let finish!: (value: string) => void
    const { launch } = await throughManager('claude', () => new Promise(resolve => { finish = resolve }))
    const { submit, agents, manager, root, view } = await launch(configure)
    submit('wait for approval')
    await flush()
    notifyMode(agents[0], 'bypassPermissions')
    finish('instructions')
    await flush()
    expect(agents[0].prompts).toHaveLength(0)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('wait for approval')
    expect(root.querySelector('.ai-chat-mode__trigger')?.textContent).toContain('Unconfirmed')
    await view.onClose()
    manager.dispose()
  })

  test.each(['before', 'after'])('rechecks choices made %s disconnect on the replacement session', async when => {
    const { client, chat, root, agents, submit, view, manager } = await started()
    if (when === 'before') {
      chat.setWantedSettings({ model: 'sonnet', thought_level: 'high' })
      await flush()
      chooseMode(root, 'plan')
      await flush()
    }
    client.die()
    await flush()
    if (when === 'after') {
      chooseMode(root, 'plan')
      chat.setWantedSettings({ model: 'sonnet', thought_level: 'high' })
    }
    submit('after disconnect')
    await flush()
    expect(agents[1].configOptions.map(o => o.currentValue)).toEqual(['sonnet', 'high', 'plan'])
    expect(agents[1].prompts).toHaveLength(1)
    expect(agents[1].lastPrompt).toBe('after disconnect')
    await view.onClose()
    manager.dispose()
  })

  test('a refused model still blocks the default after sign-in', async () => {
    const { launch } = await throughManager('claude')
    const { root, agents, submit, click, view, manager } = await launch((client, index) => {
      configure(client)
      if (!index) {
        client.auth = 'unauthenticated'
        client.signInMethods = [{ id: 'x', name: 'x' }]
      }
      const set = client.setConfigOption.bind(client)
      client.setConfigOption = async (id, value) => {
        if (value === 'sonnet') throw new AcpRequestError(-1, 'no')
        await set(id, value)
      }
    })
    root.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    document.querySelector<HTMLButtonElement>('[data-model-id="sonnet"]')!.click()
    submit('keep')
    await flush()
    click('Sign in')
    await flush()
    click('Send now')
    await flush()
    expect(agents.flatMap(agent => agent.prompts)).toHaveLength(0)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('keep')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('model')
    await view.onClose()
    manager.dispose()
  })

  test('accepts the advertised opus[1m] for opus selected before connecting', async () => {
    const { root, agents, submit, view, manager } = await (await throughManager('claude')).launch(configure)
    root.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    document.querySelector<HTMLButtonElement>('[data-model-id="opus"]')!.click()
    submit('hello')
    await flush()
    expect(agents[0].configOptions[0].currentValue).toBe('opus[1m]')
    expect(agents[0].prompts).toHaveLength(1)
    await view.onClose()
    manager.dispose()
  })

  test('drops a prior effort when the confirmed replacement model has no effort control', async () => {
    const { client, chat, submit, view, manager } = await started()
    chat.setWantedSettings({ thought_level: 'high' })
    await flush()
    const set = client.setConfigOption.bind(client)
    client.setConfigOption = async (id, value) => {
      if (value === 'haiku') client.configOptions = client.configOptions.filter(o => o.category !== 'thought_level')
      await set(id, value)
    }
    chat.setWantedSettings({ model: 'haiku' })
    submit('next')
    await flush()
    expect(client.configOptions[0].currentValue).toBe('haiku')
    expect(client.lastPrompt).toBe('next')
    await view.onClose()
    manager.dispose()
  })

  test('reconnecting to the same model must not discard an unavailable effort', async () => {
    const { root, agents, submit, view, manager } = await (await throughManager('claude')).launch((client, index) => {
      configure(client)
      if (index) client.configOptions = client.configOptions.filter(o => o.category !== 'thought_level')
    })
    submit('start')
    await flush()
    agents[0].say('response')
    agents[0].finish()
    await flush()
    const chat = manager.getConversation(manager.getChatThreads()!.list()[0].id)!
    chat.setWantedSettings({ model: 'sonnet', thought_level: 'high' })
    await flush()
    agents[0].die()
    await flush()
    submit('keep')
    await flush()
    expect(agents[1].prompts).toHaveLength(0)
    expect(root.querySelector('[role=alert]')?.textContent).toContain('effort')
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('keep')
    await view.onClose()
    manager.dispose()
  })

  test.each(['acceptEdits', 'other', 'bypassPermissions'])('holds an unapproved change from Plan to %s until confirmed', async mode => {
    const { client, chat, root, submit, click, view, manager } = await started()
    await chat.setOption('mode', 'plan')
    notifyMode(client, mode)
    submit('held')
    await flush()
    expect(client.prompts).toHaveLength(1)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('held')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    if (mode !== 'bypassPermissions') {
      chooseMode(root, mode)
      await flush()
      expect(client.prompts).toHaveLength(1)
      click('Send now')
      await flush()
      expect(client.prompts).toHaveLength(2)
      expect(client.lastPrompt).toBe('held')
    }
    await view.onClose()
    manager.dispose()
  })

  test.each([['auto', 'plan'], ['bypassPermissions', 'auto']])('follows a restriction from %s to %s without another selection', async (from, to) => {
    const { client, root, submit, view, manager } = await started()
    chooseMode(root, from)
    if (from === 'bypassPermissions') document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!.click()
    await flush()
    expect(client.configOptions[2].currentValue).toBe(from)
    notifyMode(client, to)
    submit('restricted')
    await flush()
    expect(client.prompts).toHaveLength(2)
    expect(client.lastPrompt).toBe('restricted')
    await view.onClose()
    manager.dispose()
  })

  test('a full-access notification alone cannot authorize the next message', async () => {
    const { client, submit, root, view, manager } = await started()
    notifyMode(client, 'bypassPermissions')
    submit('not approved')
    await flush()
    expect(client.prompts).toHaveLength(1)
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('not approved')
    await view.onClose()
    manager.dispose()
  })

  test('after a refusal the displayed permission can be picked to release just one message', async () => {
    const { client, chat, submit, root, click, view, manager } = await started()
    jest.spyOn(client, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-1, 'not available'))
    await chat.setOption('mode', 'plan')
    submit('one')
    await flush()
    expect(client.prompts).toHaveLength(1)
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    chooseMode(root, String(client.configOptions[2].currentValue))
    await flush()
    click('Send now')
    await flush()
    expect(client.prompts).toHaveLength(2)
    expect(client.lastPrompt).toBe('one')
    await view.onClose()
    manager.dispose()
  })

  test('project permission sign-in lets the user choose again after authentication expires', async () => {
    const { client, root, agents, submit, click, view, manager } = await started()
    client.signInMethods = [{ id: 'login', name: 'Login' }]
    jest.spyOn(client, 'setConfigOption').mockRejectedValueOnce(new AcpAuthRequiredError('expired', client.signInMethods))
    pickPermission(root, 'acceptEdits')
    await flush()
    expect(root.textContent).toContain('Sign in')
    click('Sign in')
    await flush()
    expect(agents[1].prompts).toHaveLength(0)
    pickPermission(root, 'acceptEdits')
    await flush()
    submit('after sign-in')
    await flush()
    expect(agents[1].configOptions[2].currentValue).toBe('acceptEdits')
    expect(agents[1].prompts).toHaveLength(1)
    expect(agents[1].lastPrompt).toBe('after sign-in')
    await view.onClose()
    manager.dispose()
  })

  test('choosing Auto during project sign-in cancels pending full access before the agent answers', async () => {
    const { client, chat, submit, click, agents, root, view, manager } = await started()
    pickPermission(root, 'bypassPermissions')
    await flush()
    submit('second')
    await flush()
    client.signInMethods = [{ id: 'login', name: 'Login' }]
    client.fail(new AcpAuthRequiredError('expired', client.signInMethods))
    await flush()
    pickPermission(root, 'bypassPermissions')
    await flush()
    expect(chat.permissionChange).toEqual({ kind: 'pending', value: 'bypassPermissions' })
    let finish!: () => void
    jest.spyOn(client, 'setConfigOption').mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    pickPermission(root, 'auto')
    await flush()
    expect(chat.permissionChange).toEqual({ kind: 'pending', value: 'auto' })
    expect(chat['coordinatorChoices']?.get('mode')?.value).toBe('auto')
    expect(chat['openingMode']?.value).not.toBe('bypassPermissions')
    const writes = jest.spyOn(FakeAcpClient.prototype, 'setConfigOption')
    click('Sign in')
    await flush()
    finish()
    await flush()
    expect(writes.mock.calls.map(([, value]) => value)).not.toContain('bypassPermissions')
    expect(agents[1].prompts).toHaveLength(0)
    expect(chat.permissionChange?.kind).toBe('unconfirmed')
    expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('second')
    await view.onClose()
    manager.dispose()
  })

  test('used project full access needs another choice on reconnect', async () => {
    const { root, agents, submit, click, view, manager } = await (await throughManager('claude')).launch(configure)
    root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!.click()
    await flush()
    const client = agents[0]
    expect(client.prompts).toHaveLength(0)
    pickPermission(root, 'bypassPermissions')
    await flush()
    expect(client.configOptions[2].currentValue).toBe('bypassPermissions')
    submit('start')
    await flush()
    expect(client.prompts).toHaveLength(1)
    expect(client.lastPrompt).toBe('start')
    client.say('response')
    client.finish()
    await flush()
    client.die()
    await flush()
    submit('hold')
    await flush()
    expect(agents[1].prompts).toHaveLength(0)
    expect(agents[1].configOptions[2].currentValue).not.toBe('bypassPermissions')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unconfirmed')
    expect(root.querySelectorAll('.ai-chat__queued')).toHaveLength(1)
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('hold')
    pickPermission(root, 'plan')
    await flush()
    click('Send now')
    await flush()
    expect(agents[1].prompts).toHaveLength(1)
    expect(agents[1].lastPrompt).toBe('hold')
    await view.onClose()
    manager.dispose()
  })

  test('only the confirmed full-access choice is restored for the same session', async () => {
    const { client, submit, root, agents, view, manager } = await started()
    chooseMode(root, 'bypassPermissions')
    expect(client.configOptions[2].currentValue).not.toBe('bypassPermissions')
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!.click()
    await flush()
    expect(client.configOptions[2].currentValue).toBe('bypassPermissions')
    client.die()
    await flush()
    submit('again')
    await flush()
    expect(agents[1].sessions).toEqual(['session-1'])
    expect(agents[1].configOptions[2].currentValue).toBe('bypassPermissions')
    expect(agents[1].prompts).toHaveLength(1)
    await view.onClose()
    manager.dispose()
  })

  test.each(['disabled AI', 'disabled feature', 'save failure'])('warns and keeps Stop available on %s during work', async reason => {
    const { client, plugin, app, submit, root, input, write, view, manager } = await started()
    submit('long work')
    await flush()
    if (reason === 'disabled AI') plugin.settings.aiTaskEnabledHosts = ['codex']
    else if (reason === 'disabled feature') plugin.settings.aiTaskEnabled = false
    else Object.assign(app, { saveLocalStorage: () => { throw new Error('full') } })
    write('keep this')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Not saved')
    expect(input().readOnly).toBe(true)
    expect(input().value).toBe('keep this')
    const stop = Array.from(root.querySelectorAll('button')).find(b => !b.hidden && !b.disabled &&
      (b.textContent === 'Stop' || b.getAttribute('aria-label') === 'Stop'))
    stop?.click()
    await flush()
    expect(client.cancelled).toBe(1)
    await view.onClose()
    manager.dispose()
  })

  test('Try again rechecks setup after installation without sending', async () => {
    let ready = false
    const { root, agents, view, manager } = await (await throughManager('claude')).launch((client, index) => {
      if (!index) client.failStart = new Error('missing')
    }, async () => [{ id: 'cli', state: { kind: ready ? 'ok' : 'missing' } }])
    const connect = async (label: string) => {
      root.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!.click()
      const button = document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-cta')!
      expect(button.textContent).toBe(label)
      button.click()
      await flush()
    }
    await connect('Connect to check')
    expect(root.textContent).toContain('Check again')
    ready = true
    await connect('Try again')
    expect(agents).toHaveLength(2)
    expect(agents[1].isRunning).toBe(true)
    expect(agents.flatMap(agent => agent.prompts)).toHaveLength(0)
    await view.onClose()
    manager.dispose()
  })

  test('cancelling discard preserves a send that becomes ready during the dialog', async () => {
    const { client, chat, submit, click, view, manager } = await started()
    let release!: () => void
    const set = client.setConfigOption.bind(client)
    client.setConfigOption = async (id, value) => {
      await new Promise<void>(resolve => { release = resolve })
      await set(id, value)
    }
    let answer!: (ok: boolean) => void
    jest.spyOn(confirmations, 'showConfirmModal').mockImplementation(() => new Promise(resolve => { answer = resolve }))
    chat.setWantedSettings({ model: 'sonnet' })
    submit('pending')
    click('Discard')
    release()
    await flush()
    expect(client.prompts).toHaveLength(1)
    answer(false)
    await flush()
    expect(client.prompts).toHaveLength(2)
    expect(client.lastPrompt).toBe('pending')
    await view.onClose()
    manager.dispose()
  })

  test('rechecks settings after duplicate consent before taking the row', async () => {
    const { submit, phase, chat, click, root, view } = await center('claude')
    submit('pending')
    phase({ kind: 'idle' })
    jest.spyOn(confirmations, 'showConfirmModal').mockImplementation(async (_app, opts) => {
      if (opts.title.includes('duplicate')) jest.spyOn(chat, 'coordinatorSettings').mockReturnValue('model')
      return true
    })
    click('Resend')
    await flushAsync()
    expect(chat.sendCoordinator).toHaveBeenCalledTimes(1)
    expect(root.querySelector('[role=alert]')?.textContent).toContain('model')
    expect(root.querySelector('.ai-chat__queued')?.textContent).toContain('Delivery unconfirmed')
    await view.onClose()
  })
})

describe('project composer Stop', () => {
  const stop = '.ai-chat__composer button[aria-label="Stop"]'
  test.each(['empty', 'draft', 'disabled AI', 'disabled feature', 'save failure', 'opening'])('stops once with %s', async reason => {
    const { root, phase, chat, view, write, submit, input, plugin, app } = await center('claude')
    if (reason === 'opening') phase({ kind: 'opening' })
    submit('first')
    if (reason === 'disabled AI') plugin.settings.aiTaskEnabledHosts = ['codex']
    if (reason === 'disabled feature') plugin.settings.aiTaskEnabled = false
    if (reason === 'save failure') Object.assign(app, { saveLocalStorage: () => { throw new Error('full') } })
    const draft = reason === 'empty' ? '' : 'next draft'
    if (draft) write(draft)
    expect(root.querySelectorAll(stop)).toHaveLength(1)
    expect(root.querySelector('.ai-chat__end:not(.ai-chat__queue) button')).toBeNull()
    const button = root.querySelector<HTMLButtonElement>(stop)!
    expect(button.dataset.icon).toBe('square')
    expect(button.disabled).toBe(false)
    expect((draft ? button.nextElementSibling : button)?.classList.contains('ai-chat__send')).toBe(true)
    if (reason.startsWith('disabled') || reason === 'save failure') expect(input().readOnly).toBe(true)
    button.focus()
    button.click()
    expect(document.activeElement).toBe(input())
    expect(chat.stopReply).toHaveBeenCalledTimes(1)
    expect(root.querySelector(stop)).toBeNull()
    phase({ kind: 'idle' })
    expect(chat.sendCoordinator).toHaveBeenCalledTimes(reason === 'opening' ? 0 : 1)
    expect(input().value).toBe(draft)
    expect(root.textContent).toContain('first')
    await view.onClose()
  })

  test('only the editing window can stop, and completion removes Stop', async () => {
    const first = await center('claude')
    first.submit('first')
    first.write('mine')
    const other = await first.mount()
    expect(other.input().readOnly).toBe(true)
    expect(other.root.querySelector(stop + ':enabled')).toBeNull()
    expect(first.root.querySelector(stop + ':enabled')).not.toBeNull()
    first.phase({ kind: 'idle' })
    expect(first.root.querySelector(stop)).toBeNull()
    expect(first.input().value).toBe('mine')
    expect(first.chat.stopReply).not.toHaveBeenCalled()
    await other.view.onClose()
    await first.view.onClose()
  })

  test('reopening with AI disabled stops only the current reply and keeps the draft and waiting message', async () => {
    const { launch, mount, plugin } = await throughManager('claude')
    const first = await launch()
    first.submit('first')
    await flush()
    const client = first.agents[0]
    client.say('partial reply')
    await flush()
    first.submit('waiting message')
    await flush()
    first.write('next draft')
    const send = jest.spyOn(client, 'prompt')
    const start = jest.spyOn(first.manager, 'openCoordinator')
    plugin.settings.aiTaskEnabledHosts = ['codex']
    await first.view.onClose()
    const next = await mount()
    expect(next.input().readOnly).toBe(true)
    expect(next.root.querySelector('.ai-chat__send:disabled')).not.toBeNull()
    expect(next.root.querySelectorAll(stop + ':enabled')).toHaveLength(1)
    next.click('Stop')
    await flush()
    expect(client.cancelled).toBe(1)
    expect(next.root.querySelector(stop)).toBeNull()
    expect(next.input().value).toBe('next draft')
    expect(Array.from(next.root.querySelectorAll('.ai-chat__queued-text'), el => el.textContent))
      .toEqual(['first', 'waiting message'])
    expect(Array.from(next.root.querySelectorAll('.ai-chat__queued-label'), el => el.textContent))
      .toEqual(['Delivery unconfirmed', 'Not sent'])
    expect(send).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(first.agents).toHaveLength(1)
    await next.view.onClose()
    first.manager.dispose()
  })

  test.each(['project', 'session'])('reopening with AI disabled cannot stop a different %s', async change => {
    const first = await center('claude')
    first.submit('first')
    first.plugin.settings.aiTaskEnabledHosts = ['codex']
    await first.view.onClose()
    const next = await first.mount()
    const button = next.root.querySelector<HTMLButtonElement>(stop + ':enabled')
    expect(button).not.toBeNull()
    if (change === 'project') first.threads[0].project = zeta
    else first.threads[0].sessionId = 'different'
    button!.click()
    expect(first.chat.stopReply).not.toHaveBeenCalled()
    first.phase({ kind: 'working' })
    expect(next.root.querySelector(stop)).toBeNull()
    await next.view.onClose()
  })

  test.each(['unavailable', 'corrupt'])('the linked reply can still be stopped when saved messages are %s', async reason => {
    const first = await center('claude')
    first.submit('first')
    await first.view.onClose()
    const saved = first.app.loadLocalStorage(records) as Record<string, ConversationRecord>
    const broken = reason === 'unavailable' ? [] : { [Object.keys(saved)[0]]: null }
    first.app.saveLocalStorage(records, broken)
    const next = await first.mount()
    expect(next.input().readOnly).toBe(true)
    expect(next.root.querySelectorAll(stop + ':enabled')).toHaveLength(1)
    next.click('Stop')
    expect(first.chat.stopReply).toHaveBeenCalledTimes(1)
    expect(first.chat.sendCoordinator).toHaveBeenCalledTimes(1)
    expect(first.app.loadLocalStorage(records)).toEqual(broken)
    await next.view.onClose()
  })
})

test('stopping the center before any output keeps its only prompt unconfirmed without a sidebar copy', async () => {
  const { device, launch } = await throughManager('codex')
  const first = await launch()
  first.submit('no output yet')
  await flush()
  expect(first.agents[0].prompts).toHaveLength(1)
  first.click('Stop')
  await flush()
  await first.view.onClose()
  first.manager.dispose()
  expect([...device.stored].filter(([, value]) => JSON.stringify(value)?.includes('no output yet')).map(([key]) => key))
    .toEqual(['taskchute-plus.conversations.v1'])
  const next = await launch()
  expect(next.root.querySelector('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
  expect(next.root.querySelector('.ai-chat__queued-text')?.textContent).toBe('no output yet')
  expect(next.agents).toHaveLength(0)
  await next.view.onClose()
  next.manager.dispose()
})

test('the project center folds progress, leaving failures and one copy action on the answer', async () => {
  const { root, view, submit, phase, items } = await center('claude')
  submit('Read it')
  const log = root.querySelector('.project-conversation .ai-chat__items')!
  items.push({ kind: 'reply', id: 1, text: 'Checking.' }, { kind: 'thought', id: 2, text: 'Inspect' })
  phase({ kind: 'working' })
  expect(log.hasAttribute('aria-live')).toBe(false)
  const fold = log.querySelector<HTMLDetailsElement>('.ai-chat__work')!
  expect(fold.open).toBe(false)
  fold.open = true
  items.push({ kind: 'plan', id: 5, entries: [{ content: 'Pending plan', priority: 'high', status: 'pending' }] },
    { kind: 'tool', id: 6, callId: 'y', toolKind: 'read', title: 'Read a.md', status: 'completed', content: [] })
  phase({ kind: 'working' })
  expect(log.querySelectorAll('.ai-chat__work')).toHaveLength(1)
  expect(log.textContent).not.toContain('Pending plan')
  items.push({ kind: 'tool', id: 3, callId: 'x', toolKind: 'read', title: 'Read plan.md', status: 'failed', content: [] },
    { kind: 'reply', id: 4, text: 'No access' })
  phase({ kind: 'idle' })
  await flushAsync()
  expect(log.querySelector('.ai-chat__work')).toBe(fold)
  expect(fold.open).toBe(true)
  expect(fold.textContent).toContain('Checking')
  expect(log.querySelector('.ai-chat__work + .ai-chat__failure')?.textContent).toContain('Failed')
  expect(log.querySelector('.ai-chat__reply')?.textContent).toBe('No access')
  expect(log.querySelectorAll('.ai-chat__item-actions button')).toHaveLength(1)
  await view.onClose()
})

test.each(['receipt', 'stop', 'crash', 'reopen'] as const)('the current bubble alone shows the sent text until %s', async how => {
  const { launch, mount } = await throughManager('codex')
  const first = await launch()
  first.submit('One question.')
  await flush()
  const text = '.ai-chat__user-text, .ai-chat__queued-text'
  const copies = (root: HTMLElement) => Array.from(root.querySelectorAll(text), el => el.textContent)
  expect(copies(first.root)).toEqual(['One question.'])
  if (how === 'reopen') {
    await first.view.onClose()
    const next = await mount()
    expect(copies(next.root)).toContain('One question.')
    await next.view.onClose()
  } else {
    if (how === 'crash') first.agents[0].die()
    else if (how === 'stop') first.click('Stop')
    else first.agents[0].finish()
    await flush()
    const row = first.root.querySelector('.ai-chat__queued')
    if (how === 'receipt') expect(row).toBeNull()
    else {
      expect(row?.textContent).toContain('Delivery unconfirmed')
      expect(row?.textContent).toContain('Resend')
      expect(row?.textContent).toContain('Discard')
    }
    await first.view.onClose()
  }
  first.manager.dispose()
})

test('a matching older unconfirmed message is not the current bubble', async () => {
  const { submit, phase, items, root, view } = await center('claude')
  submit('Same')
  submit('Same')
  expect(Array.from(root.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)).toEqual(['Same'])
  phase({ kind: 'idle' })
  items.push({ kind: 'user', id: 4, text: 'Same', attachments: [] })
  phase({ kind: 'working' })
  expect(Array.from(root.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)).toEqual(['Same', 'Same'])
  await view.onClose()
})

test.each(['send', 'permission', 'reading'] as const)('the project center follows after opening work: %s', async action => {
  const { launch } = await throughManager('claude')
  const first = await launch()
  first.submit('Read')
  await flush()
  const agent = first.agents[0]
  agent.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'Read', status: 'completed' })
  await flush()
  const pane = first.root.querySelector<HTMLElement>('.project-conversation .ai-chat__messages')!
  const group = pane.querySelector<HTMLDetailsElement>('.ai-chat__work')!
  let height = 600
  let top = action === 'reading' ? 80 : 300
  Object.defineProperties(pane, {
    clientHeight: { value: 300 }, scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 300) } },
  })
  jest.spyOn(pane, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
  jest.spyOn(group, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 400 } as DOMRect)
  pane.dispatchEvent(new Event('scroll'))
  group.open = true
  group.dispatchEvent(new Event('toggle'))
  height = 1000
  if (action === 'send') {
    agent.finish()
    await flush()
    first.submit('Continue')
  } else {
    void agent.events.onPermission({
      sessionId: 'session-1', toolCall: { toolCallId: 'edit', title: 'Edit Brief.md' },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
    }, new AbortController().signal)
  }
  await flush()
  if (action === 'send') expect(pane.querySelectorAll('.ai-chat__user-text')[1]?.textContent).toBe('Continue')
  else expect(pane.querySelector('.ai-chat__permission')).not.toBeNull()
  expect(top).toBe(action === 'reading' ? 80 : 700)
  await first.view.onClose()
  first.manager.dispose()
})

test('composer resizing keeps the project at the end only when following', async () => {
  const Observer = window.ResizeObserver
  const callbacks: (() => void)[] = []
  window.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(el: Element) {
      if (el.matches('.project-conversation .ai-chat__composer')) callbacks.push(() => this.callback([], this))
    }
    disconnect() {}
    unobserve() {}
  }
  try {
    const { root, view } = await center('claude')
    const pane = root.querySelector<HTMLElement>('.project-conversation .ai-chat__messages')!
    let height = 300
    let top = 700
    Object.defineProperties(pane, {
      clientHeight: { get: () => height }, scrollHeight: { value: 1000 },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, 1000 - height) } },
    })
    expect(callbacks.length).toBeGreaterThan(0)
    pane.dispatchEvent(new Event('scroll'))
    height = 200
    callbacks.forEach(notify => notify())
    expect(top).toBe(800)
    height = 300
    callbacks.forEach(notify => notify())
    expect(top).toBe(700)
    pane.scrollTop = 80
    pane.dispatchEvent(new Event('scroll'))
    height = 200
    callbacks.forEach(notify => notify())
    expect(top).toBe(80)
    await view.onClose()
  } finally {
    window.ResizeObserver = Observer
  }
})

test('the sent row returns if its current bubble disappears during the same turn', async () => {
  const { submit, phase, items, chat, root, view } = await center('claude')
  submit('Keep visible')
  expect(root.querySelector('.ai-chat__queued')).toBeNull()
  items.length = 0
  phase(chat.phase)
  expect(root.querySelector('.ai-chat__user-text')).toBeNull()
  expect(root.querySelector('.ai-chat__queued-text')?.textContent).toBe('Keep visible')
  await view.onClose()
})

test.each([
  ['permission', false],
  ['plan', false],
  ['permission', true],
  ['plan', true],
] as const)('the project center follows %s when an open fold splits across two progress notes (reading=%s)', async (kind, reading) => {
  const { launch } = await throughManager('claude')
  const first = await launch()
  first.submit('Check')
  await flush()
  const agent = first.agents[0]
  for (const [index, note] of ['確認します。', '次にテストを見ます。'].entries()) {
    agent.say(note)
    agent.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: `t${index}`, title: 'Read', kind: 'read', status: 'completed' })
  }
  await flush()
  await flush()
  const pane = first.root.querySelector<HTMLElement>('.project-conversation .ai-chat__messages')!
  const height = () => 600 +
    pane.querySelectorAll('.ai-chat__items > *').length * 50 +
    pane.querySelectorAll('.ai-chat__items .markdown-rendered').length * 60
  let top = 0
  Object.defineProperties(pane, {
    clientHeight: { configurable: true, value: 300 },
    scrollHeight: { configurable: true, get: height },
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height() - 300)) } },
  })
  const rectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this === pane ? { top: 0, bottom: 300, height: 300 } : { top: 100, bottom: 290, height: 190 }) as DOMRect
  })
  try {
    const group = pane.querySelector<HTMLDetailsElement>('.ai-chat__work')!
    group.open = true
    group.dispatchEvent(new Event('toggle'))
    top = reading ? 80 : height() - 300
    pane.dispatchEvent(new Event('scroll'))
    const title = kind === 'plan' ? 'Approve Plan' : 'Edit Brief.md'
    const options = kind === 'plan'
      ? [
          { optionId: 'exit-plan-default', name: 'Manual', kind: 'allow_once' as const },
          { optionId: 'exit-plan-auto', name: 'Auto', kind: 'allow_always' as const },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
        ]
      : [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' as const }]
    void agent.events.onPermission({
      sessionId: 'session-1',
      toolCall: { toolCallId: 'q', title, content: [{ type: 'content', content: { type: 'text', text: '# Plan' } }] },
      options,
    }, new AbortController().signal)
    await flush()
    await flush()
    await flush()
    const folds = Array.from(pane.querySelectorAll<HTMLDetailsElement>('.ai-chat__work'))
    expect(folds).toHaveLength(2)
    expect(folds.every(fold => fold.open)).toBe(true)
    expect(pane.querySelector('.ai-chat__permission')).not.toBeNull()
    expect(top).toBe(reading ? 80 : height() - 300)
  } finally {
    rectSpy.mockRestore()
    await first.view.onClose()
    first.manager.dispose()
  }
})

test('opening a previous project conversation keeps the reading position when the composer grows and styles error notices', async () => {
  const Observer = window.ResizeObserver
  const callbacks: (() => void)[] = []
  window.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(el: Element) {
      if (el.matches('.project-conversation .ai-chat__composer')) callbacks.push(() => this.callback([], this))
    }
    disconnect() {}
    unobserve() {}
  }
  try {
    const { submit, receipts, phase, view, app, manager, mount } = await center('claude')
    submit('before restart')
    receipts[0]()
    phase({ kind: 'idle' })
    await view.onClose()
    await app.fileManager.trashFile(app.vault.getFileByPath(alpha)!)
    await app.vault.create(alpha, '')
    Object.assign(manager, {
      getConversation: () => undefined,
      getSessionHistory: () => ({ history: { refresh: jest.fn(), page: () => ({ items: [{ host: 'claude', id: 'session' }] }) } }),
      readPastChat: () => ({
        items: [
          { kind: 'reply', id: 1, text: 'from history' },
          { kind: 'notice', id: 2, tone: 'error', text: 'API failed' },
        ],
      }),
    })
    const next = await mount()
    next.click('Start a new conversation')
    await flushAsync()

    const pane = next.root.querySelector<HTMLElement>('.project-conversation .ai-chat__messages')!
    let clientHeight = 300
    let scrollHeight = 300
    let top = 0
    Object.defineProperties(pane, {
      clientHeight: { get: () => clientHeight },
      scrollHeight: { get: () => scrollHeight },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, scrollHeight - clientHeight) } },
    })
    const old = next.root.querySelector<HTMLDetailsElement>('.project-conversation details')!
    scrollHeight = 2000
    old.open = true
    old.dispatchEvent(new Event('toggle'))
    await flushAsync()

    clientHeight = 200
    callbacks.forEach(notify => notify())
    expect(top).toBe(0)
    expect(old.querySelector('.ai-chat__notice')?.classList.contains('is-error')).toBe(true)
    await next.view.onClose()
  } finally {
    window.ResizeObserver = Observer
  }
})

test('the project on screen stays open with its draft when it is taken off the list', async () => {
  const { root, view, input, write, plugin } = await center('claude')
  jest.spyOn(confirmations, 'showConfirmModal').mockResolvedValue(true)
  write('Half written')
  const shown = input()
  root.querySelector<HTMLElement>(`[data-project="${alpha}"] .bot-view__more`)!.click()
  document.querySelector<HTMLElement>('.menu-item[data-icon="eye-off"]')!.click()
  await flushAsync()
  expect(plugin.settings.hiddenProjects).toEqual([alpha])
  const toggle = root.querySelector<HTMLElement>('.bot-view__hidden-projects')!
  expect(document.activeElement).toBe(toggle)
  expect(view.getState().project).toBe(alpha)
  expect(input()).toBe(shown)
  expect(shown.value).toBe('Half written')
  // Chosen again from among those off the list, it opens and stays off.
  toggle.click()
  root.querySelector<HTMLElement>(`[data-project="${alpha}"] .bot-view__open`)!.click()
  await flushAsync()
  expect(input().value).toBe('Half written')
  expect(plugin.settings.hiddenProjects).toEqual([alpha])
  await view.onClose()
})
