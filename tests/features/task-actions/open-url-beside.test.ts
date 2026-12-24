/** LEV-676: a URL set to open in a split to the right, so the task list stays in view. */
import { Platform, type App, type WorkspaceLeaf } from 'obsidian'
import type { TaskAction } from '@/features/task-actions/TaskActionsConfig'
import type { TaskActionAiTaskStarter } from '@/features/task-actions/TaskActionAiTaskStarter'
import { createTaskActionRunner } from '@/features/task-actions/createTaskActionRunner'
import { FakeWorkspace, Split, Tabs } from './fakeWorkspace'

const mockNotices: string[] = []
jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  Notice: jest.fn((message: string) => mockNotices.push(message)),
}))

const A = 'https://a.example/'
const B = 'https://b.example/'
const C = 'https://c.example/'
const right = (url: string): TaskAction => ({ type: 'open_url', url, openIn: 'right' })

type WebViewer = { enabled: boolean } | null

function setup(webViewer: WebViewer = { enabled: true }) {
  const workspace = new FakeWorkspace()
  const list = workspace.leaf('list')
  const app = { workspace, internalPlugins: { getPluginById: () => webViewer } }
  const startAiTask = jest.fn(async () => undefined)
  const runner = createTaskActionRunner({
    app: app as unknown as App,
    leaf: list as unknown as WorkspaceLeaf,
    canRunAiTasks: () => true,
    starter: { start: startAiTask } as unknown as TaskActionAiTaskStarter,
  })
  workspace.activeLeaf = list
  const start = async (...actions: TaskAction[]) => {
    await runner.run(actions)
    await workspace.settled()
  }
  return { workspace, list, startAiTask, start }
}

/** The list alone in the main area. */
function listAlone(webViewer?: WebViewer) {
  const made = setup(webViewer)
  made.workspace.rootSplit.insert(0, new Tabs([made.list]))
  return made
}

describe('opening a URL to the right of the task list', () => {
  let open: jest.SpyInstance

  beforeEach(() => {
    mockNotices.length = 0
    open = jest.spyOn(window, 'open').mockImplementation(() => null)
  })

  afterEach(() => {
    open.mockRestore()
  })

  test('splits once, and the next URL joins that split as a tab', async () => {
    const { workspace, start } = listAlone()
    await start(right(A))
    expect(workspace.shown()).toBe(`list* | ${A}*`)
    await start(right(B))
    expect(workspace.shown()).toBe(`list* | ${A} ${B}*`)
    expect(workspace.visits).toEqual([A, B])
    expect(workspace.activeLeaf?.label).toBe('list')
    expect(open).not.toHaveBeenCalled()
  })

  test('uses the tab group already to the right, whatever it holds', async () => {
    const { workspace, list, start } = setup()
    const note = workspace.leaf('note')
    workspace.rootSplit.insert(0, new Split('horizontal', [new Tabs([list]), new Tabs([workspace.leaf('log')])]))
    workspace.rootSplit.insert(1, new Split('horizontal', [new Tabs([note]), new Tabs([workspace.leaf('tree')])]))
    await start(right(A))
    expect(workspace.shown()).toBe(`(list* / log*) | (note ${A}* / tree*)`)
  })

  test('a tab group to the left or below is not to the right', async () => {
    const { workspace, list, start } = setup()
    workspace.rootSplit.insert(0, new Tabs([workspace.leaf('note')]))
    workspace.rootSplit.insert(1, new Split('horizontal', [new Tabs([list]), new Tabs([workspace.leaf('log')])]))
    await start(right(A))
    expect(workspace.shown()).toBe(`note* | ((list* | ${A}*) / log*)`)
  })

  test('the person stays where they were, in the list or not', async () => {
    const { workspace, list, start } = setup()
    const [note, log] = [workspace.leaf('note'), workspace.leaf('log')]
    workspace.rootSplit.insert(0, new Tabs([note]))
    workspace.rootSplit.insert(1, new Tabs([list]))
    workspace.leftSplit.insert(0, new Tabs([log]))
    for (const [index, here] of [list, note, log].entries()) {
      workspace.activeLeaf = here
      await start(right(`https://new.example/${index}`), right(`https://new.example/${index}/b`))
      expect(workspace.activeLeaf?.label).toBe(here.label)
    }
  })

  test('a person who goes elsewhere while the page opens is not taken back', async () => {
    const { workspace, start } = listAlone()
    const note = workspace.leaf('note')
    workspace.rootSplit.insert(0, new Tabs([note]))
    let load = () => {}
    workspace.waitsFor.set(A, new Promise((resolve) => (load = resolve)))
    const started = start(right(A))
    await new Promise((resolve) => setTimeout(resolve, 0))
    workspace.setActiveLeaf(note)
    load()
    await started
    expect(workspace.shown()).toBe(`note* | list* | ${A}*`)
    expect(workspace.activeLeaf?.label).toBe('note')
  })

  test('started from another screen in the tab group to the right, the page still comes to the front', async () => {
    const { workspace, start } = listAlone()
    const board = workspace.leaf('board')
    workspace.rootSplit.insert(1, new Tabs([board]))
    workspace.activeLeaf = board
    await start(right(A), right(B))
    expect(workspace.shown()).toBe(`list* | board ${A}* ${B}`)
    expect([...workspace.visits].sort()).toEqual([A, B])
  })

  test.each([
    ['the page is there already, behind that screen', [['board', A]], [A], `list* | board ${A}*`],
    ['two pages are new', [['board']], [A, B], `list* | board ${A}* ${B}`],
    ['one page is there already and one opens nearer the list', [['note'], ['board', A]], [A, B], `list* | note ${B}* | board ${A}*`],
  ])('started from another screen to the right, the person is on the page in front when %s', async (_when, columns, urls, shown) => {
    const { workspace, start } = listAlone()
    for (const [index, labels] of columns.entries()) {
      const leaves = labels.map((label) => (label === A ? workspace.leaf('webviewer', A) : workspace.leaf(label)))
      workspace.rootSplit.insert(index + 1, new Tabs(leaves))
      workspace.activeLeaf = leaves[0]
    }
    await start(...urls.map(right))
    expect(workspace.shown()).toBe(shown)
    expect(workspace.activeLeaf?.label).toBe(A)
    expect((workspace.activeLeaf?.parent as Tabs).front === workspace.activeLeaf).toBe(true)
  })

  test('a person who leaves that screen while the page opens is not taken to the page', async () => {
    const { workspace, start } = listAlone()
    const board = workspace.leaf('board')
    const note = workspace.leaf('note')
    workspace.rootSplit.insert(0, new Tabs([note]))
    workspace.rootSplit.insert(2, new Tabs([board]))
    workspace.activeLeaf = board
    let load = () => {}
    workspace.waitsFor.set(A, new Promise((resolve) => (load = resolve)))
    const started = start(right(A))
    await new Promise((resolve) => setTimeout(resolve, 0))
    workspace.setActiveLeaf(note)
    load()
    await started
    expect(workspace.shown()).toBe(`note* | list* | board ${A}*`)
    expect(workspace.activeLeaf?.label).toBe('note')
  })

  test('brings a tab to the right that already shows the URL to the front, however far', async () => {
    const { workspace, start } = listAlone()
    workspace.rootSplit.insert(1, new Tabs([workspace.leaf('note')]))
    workspace.rootSplit.insert(
      2,
      new Split('horizontal', [new Tabs([workspace.leaf('tree')]), new Tabs([workspace.leaf('log'), workspace.leaf('webviewer', A)])]),
    )
    await start(right('https://a.example'))
    expect(workspace.shown()).toBe(`list* | note* | (tree* / log ${A}*)`)
    expect(workspace.visits).toEqual([])
    expect(workspace.activeLeaf?.label).toBe('list')
  })

  test('opens to the right when the URL is only to the left, in a sidebar or in another window', async () => {
    const { workspace, list, start } = setup()
    const page = () => new Tabs([workspace.leaf('webviewer', A)])
    workspace.rootSplit.insert(0, page())
    workspace.rootSplit.insert(1, new Tabs([list]))
    workspace.leftSplit.insert(0, page())
    workspace.rightSplit.insert(0, page())
    workspace.popout([page()])
    await start(right(A))
    expect(workspace.shown()).toBe(`${A}* | list* | ${A}*`)
    expect(workspace.visits).toEqual([A])
  })

  test('finds the tab it opened after a redirect', async () => {
    const { workspace, start } = listAlone()
    workspace.redirects.set(A, 'https://a.example/login')
    await start(right(A))
    await start(right(B))
    await start(right(A))
    expect(workspace.shown()).toBe(`list* | https://a.example/login* ${B}`)
  })

  test('takes a tab that moved on back to the page asked for', async () => {
    const { workspace, start } = listAlone()
    await start(right(A))
    workspace.getLeavesOfType('webviewer')[0].goTo(C)
    await start(right(A))
    expect(workspace.shown()).toBe(`list* | ${A}*`)
  })

  test('prefers the tab that shows the URL now to the one it opened for it', async () => {
    const { workspace, start } = listAlone()
    await start(right(A), right(B))
    const [first, second] = workspace.getLeavesOfType('webviewer')
    first.goTo(C)
    second.goTo(A)
    await start(right(A))
    expect(workspace.shown()).toBe(`list* | ${C} ${A}*`)
    expect(workspace.visits).toHaveLength(2)
  })

  test.each([
    ['first', [A, C]],
    ['last', [C, A]],
  ])('one tab never has to show two pages of a task: the page it moved on to comes %s', async (_when, urls) => {
    const { workspace, start } = listAlone()
    await start(right(C))
    workspace.getLeavesOfType('webviewer')[0].goTo(A)
    await start(...urls.map(right))
    expect(workspace.getLeavesOfType('webviewer').map((leaf) => leaf.label).sort()).toEqual([A, C])
  })

  test('the same URL twice in one task is one tab, asked for once', async () => {
    const { workspace, start } = listAlone()
    workspace.rootSplit.insert(1, new Tabs([workspace.leaf('note')]))
    await start(right(A), right(A))
    expect(workspace.shown()).toBe(`list* | note ${A}*`)
    expect(workspace.visits).toEqual([A])
  })

  test('a tab with the URL behind the list itself is left there, and the page opens to the right', async () => {
    const { workspace, list, start } = setup()
    workspace.rootSplit.insert(0, new Tabs([list, workspace.leaf('webviewer', A)]))
    await start(right(A))
    expect(workspace.shown()).toBe(`list* ${A} | ${A}*`)
  })

  test('several URLs make one split, in order, with the topmost in front', async () => {
    const { workspace, start } = listAlone()
    await start(right(A), right(B), right(C))
    expect(workspace.shown()).toBe(`list* | ${A}* ${B} ${C}`)
    expect([...workspace.visits].sort()).toEqual([A, B, C])
    await start(right(B))
    await start(right(A), right(B), right(C))
    expect(workspace.shown()).toBe(`list* | ${A}* ${B} ${C}`)
  })

  test('two tasks started at once share one split and one tab per URL', async () => {
    const { workspace, start } = listAlone()
    await Promise.all([start(right(A)), start(right(A)), start(right(B))])
    // B came to the front before A could start to load. Shown, A loads.
    expect(workspace.shown()).toBe(`list* | webviewer ${B}*`)
    await start(right(A))
    expect(workspace.shown()).toBe(`list* | ${A}* ${B}`)
    expect(workspace.visits).toEqual([B, A])
  })

  test('one that cannot be opened is reported, leaves no empty tab, and the next opens in front', async () => {
    const { workspace, start } = listAlone()
    workspace.rootSplit.insert(0, new Tabs([workspace.leaf('note')]))
    workspace.failsToOpen.add(A)
    await start(right(A), right('https://'), right(B))
    expect(workspace.shown()).toBe(`note* | list* | ${B}*`)
    expect(workspace.activeLeaf?.label).toBe('list')
    expect(mockNotices).toEqual([`Could not open ${A}`, 'Could not open https://'])
  })

  test.each(['leftSplit', 'rightSplit'] as const)(
    'with the list in a sidebar (%s), opens in the main area and leaves the sidebar whole',
    async (side) => {
      const { workspace, list, start } = setup()
      workspace[side].insert(0, new Tabs([list]))
      workspace.rootSplit.insert(0, new Tabs([workspace.leaf('note')]))
      await start(right(A), right(B))
      expect(workspace.shown()).toBe(`note ${A}* ${B}`)
      expect(workspace.activeLeaf?.label).toBe('list')
      // A page the person moved to a column of its own there is still used again.
      workspace.rootSplit.insert(1, new Tabs([workspace.leaf('webviewer', C)]))
      await start(right(C))
      expect(workspace.shown()).toBe(`note ${A}* ${B} | ${C}*`)
      expect(workspace.shown(workspace[side])).toBe('list*')
    },
  )

  test('with the list in a window of its own, opens in that window', async () => {
    const { workspace, list, start } = setup()
    workspace.rootSplit.insert(0, new Tabs([workspace.leaf('note')]))
    const popout = workspace.popout([new Tabs([list])])
    await start(right(A))
    expect(workspace.shown(popout)).toBe(`list* | ${A}*`)
    // The same page in the main window too: the one next to the list comes to the front.
    workspace.rootSplit.insert(1, new Tabs([workspace.leaf('webviewer', A)]))
    await start(right(B))
    await start(right(A))
    expect(workspace.shown(popout)).toBe(`list* | ${A}* ${B}`)
  })

  test.each<[string, WebViewer, boolean]>([
    ['the Web viewer is off', { enabled: false }, true],
    ['there is no Web viewer', null, true],
    ['on a phone', { enabled: true }, false],
  ])('opens as "Open in Obsidian" does when %s', async (_when, webViewer, isDesktop) => {
    const { workspace, start } = listAlone(webViewer)
    const platform = jest.replaceProperty(Platform, 'isDesktop', isDesktop)
    await start(right(A))
    platform.restore()
    expect(workspace.shown()).toBe('list*')
    expect(open.mock.calls).toEqual([[A]])
  })

  test('app links go where they always went, and do not take the front from the topmost page', async () => {
    const { workspace, start } = listAlone()
    await start(right('obsidian://open?vault=v&file=f'), right('zoommtg://zoom.us/join?confno=1'), right(A), right(B))
    expect(workspace.shown()).toBe(`list* | ${A}* ${B}`)
    // Without Electron, a link for the OS falls back to window.open.
    expect(open.mock.calls).toEqual([['obsidian://open?vault=v&file=f'], ['zoommtg://zoom.us/join?confno=1']])
  })

  test('other actions do not wait for the page to the right', async () => {
    const { workspace, startAiTask, start } = listAlone()
    let load = () => {}
    workspace.waitsFor.set(C, new Promise((resolve) => (load = resolve)))
    const started = start(
      right(C),
      { type: 'run_ai_task', taskId: 'tc-1' },
      { type: 'open_url', url: B, openIn: 'obsidian' },
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(startAiTask).toHaveBeenCalledWith('tc-1')
    expect(open.mock.calls).toEqual([[B]])
    load()
    await started
    expect(workspace.shown()).toBe(`list* | ${C}*`)
  })
})
