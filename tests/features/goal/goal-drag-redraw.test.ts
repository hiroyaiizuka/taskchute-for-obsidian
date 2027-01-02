import { Notice, TFile, TFolder } from 'obsidian'
import { GoalsView } from '@/features/goal/ui/GoalsView'
import { GoalTreeView } from '@/features/goal/ui/GoalTreeView'

// LEV-866: a note that changed while a goal was held (a sync, an AI, another
// screen) drew the rows again, and the goal fell out of the hand.

type Frontmatter = Record<string, unknown>

const ROW_PX = 40
const REDRAW_MS = 250
const ROWS = '.goals-view__item, .goal-tree__row'

const basenameOf = (path: string) => path.replace(/^.*\/|\.md$/g, '')

/** Notes that say when they change, as Obsidian's do. */
class Notes {
  private readonly folders = ['Goals', 'Projects', 'Tasks'].map((path) => ({ folder: Object.assign(new TFolder(), { path }), files: [] as TFile[] }))
  private readonly frontmatter = new Map<TFile, Frontmatter>()
  private readonly listeners: Array<() => void> = []
  /** The notes the plugin wrote to. */
  readonly written: string[] = []

  constructor(notes: Record<string, Frontmatter>) {
    for (const [path, frontmatter] of Object.entries(notes)) this.add(path, frontmatter)
  }

  private file(path: string): TFile | undefined {
    return [...this.frontmatter.keys()].find((file) => file.path === path)
  }

  read(path: string): Frontmatter {
    return this.frontmatter.get(this.file(path)!)!
  }

  private changed(): void {
    for (const { folder, files } of this.folders) {
      files.splice(0, files.length, ...[...this.frontmatter.keys()].filter((file) => file.path.startsWith(`${folder.path}/`)))
      folder.children = files
    }
    this.listeners.forEach((listener) => listener())
  }

  add(path: string, frontmatter: Frontmatter): void {
    const file = Object.assign(new TFile(), { path, basename: basenameOf(path), extension: 'md', stat: { ctime: 0, mtime: 0, size: 0 } })
    this.frontmatter.set(file, frontmatter)
    this.changed()
  }

  edit(path: string, change: Frontmatter): void {
    Object.assign(this.read(path), change)
    this.changed()
  }

  remove(path: string): void {
    this.frontmatter.delete(this.file(path)!)
    this.changed()
  }

  rename(path: string, to: string): void {
    Object.assign(this.file(path)!, { path: to, basename: basenameOf(to) })
    this.changed()
  }

  readonly app = {
    vault: {
      getAbstractFileByPath: (path: string) => this.folders.find(({ folder }) => folder.path === path)?.folder ?? this.file(path) ?? null,
      getFileByPath: (path: string) => this.file(path) ?? null,
      cachedRead: () => Promise.resolve(''),
      on: jest.fn(),
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: this.frontmatter.get(file) }),
      getFirstLinkpathDest: (link: string) => [...this.frontmatter.keys()].find(({ basename }) => basename === link) ?? null,
      fileToLinktext: (file: TFile) => file.basename,
      on: (_event: string, listener: () => void) => this.listeners.push(listener),
    },
    fileManager: {
      processFrontMatter: async (file: TFile, change: (frontmatter: Frontmatter) => void) => {
        await Promise.resolve()
        this.written.push(file.path)
        change(this.frontmatter.get(file)!)
        this.changed()
      },
    },
    workspace: { onLayoutReady: jest.fn(), on: jest.fn(), trigger: jest.fn(), getLeavesOfType: () => [] as unknown[] },
  }
}

const SCREENS = { 'the goals': GoalsView, 'the tree': GoalTreeView }

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
const wait = async (ms: number) => {
  jest.advanceTimersByTime(ms)
  await settle()
}

async function open(screen: keyof typeof SCREENS, notes: Notes) {
  const { app } = notes
  const plugin = {
    app,
    settings: { goalsFolder: 'Goals', goalFeatureEnabled: true, goalTreeFilter: { states: ['todo', 'in-progress', 'done'], due: [], kind: [] } },
    pathManager: { getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects' },
  }
  const View = SCREENS[screen]
  const view = new View({ app } as never, plugin as never)
  const root = document.body.createDiv()
  Object.assign(view, {
    app, containerEl: root, contentEl: root.createDiv(), registerEvent: jest.fn(), registerDomEvent: jest.fn(), loadTaskStates: jest.fn(),
  })
  await View.prototype.onOpen.call(view)
  await settle()
  return { close: () => View.prototype.onClose.call(view) }
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>(ROWS))
const nameOf = (row: HTMLElement) => (row.querySelector('.goals-view__item-name, .goal-tree__name')?.textContent ?? '').replace(/^[^A-Za-z]+/, '')
const names = () => rows().map(nameOf)
const row = (name: string) => rows().find((candidate) => nameOf(candidate) === name)!
const heightOf = (name: string, at: number) => (rows().indexOf(row(name)) + at) * ROW_PX

function point(target: EventTarget, type: string, clientY: number, init: PointerEventInit = {}): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 20, clientY, ...init }))
}

/** Takes `name` and holds it over `onto`, `at` of its height from its top. */
function hold(name: string, onto: string, at: number): HTMLElement {
  const held = row(name)
  point(held, 'pointerdown', heightOf(name, 0.5))
  point(document, 'pointermove', heightOf(onto, at))
  expect(held.classList).toContain('is-dragging')
  return held
}

const letGo = () => point(document, 'pointerup', 0, { buttons: 0 })

const order = (notes: Notes, ...goals: string[]) => goals.map((name) => notes.read(`Goals/${name}.md`).order)

const four = () =>
  new Notes({ 'Goals/Alpha.md': { order: 1 }, 'Goals/Bravo.md': { order: 2 }, 'Goals/Charlie.md': { order: 3 }, 'Goals/Delta.md': { order: 4 } })
const three = () => new Notes({ 'Goals/Alpha.md': { order: 1 }, 'Goals/Bravo.md': { order: 2 }, 'Goals/Charlie.md': { order: 3 } })

describe.each(Object.keys(SCREENS) as Array<keyof typeof SCREENS>)('a note changes while a goal is held on %s', (screen) => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.mocked(Notice).mockClear()
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const index = rows().indexOf(this as HTMLElement)
      const [top, height] = index < 0 ? [-1000, 3000] : [index * ROW_PX, ROW_PX]
      return { top, height, bottom: top + height, left: 0, right: 200, width: 200, x: 0, y: top } as DOMRect
    })
    jest.spyOn(document, 'elementFromPoint').mockImplementation((_x, y) => rows()[Math.floor(y / ROW_PX)] ?? null)
  })
  afterEach(() => {
    document.body.replaceChildren()
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  test('it stays in the hand, lands where it is dropped, and the rows are drawn once after that', async () => {
    const notes = three()
    await open(screen, notes)
    const held = hold('Alpha', 'Charlie', 0.9)

    notes.add('Goals/Delta.md', { order: 4 })
    await wait(REDRAW_MS * 2)
    expect(held.isConnected).toBe(true)
    expect(held.classList).toContain('is-dragging')
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie'])

    letGo()
    await settle()
    expect(held.isConnected).toBe(true)
    await wait(REDRAW_MS)
    // The goal that came in meanwhile keeps its place after Charlie.
    expect(names()).toEqual(['Bravo', 'Charlie', 'Alpha', 'Delta'])
    expect(order(notes, 'Bravo', 'Charlie', 'Alpha', 'Delta')).toEqual([1, 2, 3, 4])
    const [drawn] = rows()
    await wait(REDRAW_MS * 4)
    expect(rows()[0]).toBe(drawn)
  })

  test('by its grip with a finger, as on an iPhone, it stays in the hand too', async () => {
    const notes = three()
    await open(screen, notes)
    const finger = { pointerType: 'touch', pointerId: 7 }
    const held = row('Alpha')
    point(held.querySelector('.goal-tree__grip')!, 'pointerdown', heightOf('Alpha', 0.5), finger)
    point(document, 'pointermove', heightOf('Charlie', 0.9), finger)
    notes.add('Goals/Delta.md', { order: 4 })
    await wait(REDRAW_MS * 2)
    expect(held.classList).toContain('is-dragging')
    // A second finger on the screen is not the next press.
    point(document.body, 'pointerdown', 0, { pointerType: 'touch', pointerId: 8, isPrimary: false })
    point(document, 'pointerup', 0, { ...finger, buttons: 0 })
    await settle()
    await wait(REDRAW_MS)
    expect(names()).toEqual(['Bravo', 'Charlie', 'Alpha', 'Delta'])
  })

  test('an order changed elsewhere is not written back', async () => {
    const notes = four()
    await open(screen, notes)
    hold('Delta', 'Alpha', 0.1)
    notes.edit('Goals/Bravo.md', { order: 3 })
    notes.edit('Goals/Charlie.md', { order: 2 })
    letGo()
    await settle()
    await wait(REDRAW_MS)
    expect(names()).toEqual(['Delta', 'Alpha', 'Charlie', 'Bravo'])
  })

  test.each<[string, (notes: Notes) => void]>([
    ['the held goal went under another one', (notes) => notes.edit('Goals/Alpha.md', { parent_goal: '[[Bravo]]' })],
    ['the goal beside the drop went under another one', (notes) => notes.edit('Goals/Charlie.md', { parent_goal: '[[Bravo]]' })],
    ['the held goal was deleted', (notes) => notes.remove('Goals/Alpha.md')],
    ['the goal beside the drop was deleted', (notes) => notes.remove('Goals/Charlie.md')],
    ['the held goal was renamed', (notes) => notes.rename('Goals/Alpha.md', 'Goals/Renamed.md')],
  ])('%s: the drop writes nothing and says so', async (_what, change) => {
    const notes = three()
    await open(screen, notes)
    hold('Alpha', 'Charlie', 0.9)
    change(notes)
    letGo()
    await settle()
    expect(notes.written).toEqual([])
    expect(Notice).toHaveBeenCalledTimes(1)
    await wait(REDRAW_MS)
    expect(document.querySelector('.is-dragging')).toBeNull()
  })

  test('a goal taken right after another was dropped lands too, by where that one is now', async () => {
    const notes = three()
    await open(screen, notes)
    hold('Alpha', 'Charlie', 0.9)
    letGo()
    await settle()
    const held = hold('Bravo', 'Charlie', 0.5)
    await wait(REDRAW_MS * 2)
    expect(held.isConnected).toBe(true)
    point(document, 'pointermove', heightOf('Charlie', 0.9))
    letGo()
    await settle()
    await wait(REDRAW_MS)
    expect(names()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    expect(order(notes, 'Charlie', 'Bravo', 'Alpha')).toEqual([1, 2, 3])
  })

  // The line was drawn at the top, above Alpha. Alpha is the last one by now.
  test('a goal is not put beside one that was moved among its siblings meanwhile, away from where the line was', async () => {
    const notes = four()
    await open(screen, notes)
    hold('Alpha', 'Delta', 0.9)
    letGo()
    await settle()
    expect(order(notes, 'Bravo', 'Charlie', 'Delta', 'Alpha')).toEqual([1, 2, 3, 4])
    notes.written.length = 0

    hold('Charlie', 'Bravo', 0.5)
    await wait(REDRAW_MS)
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta'])
    point(document, 'pointermove', heightOf('Alpha', 0.1))
    letGo()
    await settle()
    expect(notes.written).toEqual([])
    expect(Notice).toHaveBeenCalledTimes(1)
    await wait(REDRAW_MS)
    expect(names()).toEqual(['Bravo', 'Charlie', 'Delta', 'Alpha'])
  })

  test('between two goals that changed places meanwhile there is no place left to land', async () => {
    const notes = three()
    await open(screen, notes)
    hold('Alpha', 'Bravo', 0.9)
    letGo()
    await settle()
    notes.written.length = 0
    hold('Charlie', 'Alpha', 0.5)
    await wait(REDRAW_MS)
    point(document, 'pointermove', heightOf('Bravo', 0.1))
    letGo()
    await settle()
    expect(notes.written).toEqual([])
    expect(Notice).toHaveBeenCalledTimes(1)
  })

  test.each<[string, string, string, number, string[]]>([
    ['beside one that stayed', 'Bravo', 'Charlie', 0.9, ['Charlie', 'Bravo', 'Delta', 'Alpha']],
    ['after the last one shown, which another went behind', 'Bravo', 'Delta', 0.9, ['Charlie', 'Delta', 'Bravo', 'Alpha']],
    ['back to where the same goal was', 'Alpha', 'Bravo', 0.1, ['Alpha', 'Bravo', 'Charlie', 'Delta']],
  ])('right after Alpha went to the end, a goal still lands %s', async (_where, name, onto, at, expected) => {
    const notes = four()
    await open(screen, notes)
    hold('Alpha', 'Delta', 0.9)
    letGo()
    await settle()
    hold(name, 'Charlie', 0.5)
    await wait(REDRAW_MS)
    point(document, 'pointermove', heightOf(onto, at))
    letGo()
    await settle()
    await wait(REDRAW_MS)
    expect(names()).toEqual(expected)
    expect(Notice).not.toHaveBeenCalled()
  })

  test('back in the window, letting go on the same row is not a click; the next press is', async () => {
    const notes = three()
    await open(screen, notes)
    const held = hold('Alpha', 'Charlie', 0.9)
    const clicked = jest.fn()
    held.addEventListener('click', clicked)
    const click = () => held.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    window.dispatchEvent(new Event('blur'))
    letGo()
    click()
    expect(clicked).not.toHaveBeenCalled()

    // Let go in the other window this time: no click came of it.
    hold('Alpha', 'Charlie', 0.9)
    window.dispatchEvent(new Event('blur'))
    point(held, 'pointerdown', heightOf('Alpha', 0.5))
    letGo()
    click()
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  test('a goal dropped inside one that went elsewhere goes with it', async () => {
    const notes = three()
    await open(screen, notes)
    hold('Alpha', 'Charlie', 0.5)
    notes.edit('Goals/Charlie.md', { parent_goal: '[[Bravo]]' })
    letGo()
    await settle()
    expect(notes.read('Goals/Alpha.md').parent_goal).toBe('[[Charlie]]')
    expect(notes.read('Goals/Charlie.md').parent_goal).toBe('[[Bravo]]')
  })

  test('a press that was no drag keeps its row for the click, and then the rows are drawn', async () => {
    const notes = three()
    await open(screen, notes)
    const pressed = row('Bravo')
    point(pressed, 'pointerdown', heightOf('Bravo', 0.5))
    notes.add('Goals/Delta.md', { order: 4 })
    await wait(REDRAW_MS)
    letGo()
    expect(pressed.isConnected).toBe(true)
    await wait(REDRAW_MS)
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta'])
    expect(notes.written).toEqual([])
  })

  // Let go where no screen hears it, a drag must not keep the old rows for good.
  test.each<[string, () => void]>([
    ['the system takes the pointer', () => point(document, 'pointercancel', 0, { buttons: 0 })],
    ['the window is left', () => window.dispatchEvent(new Event('blur'))],
    ['the mouse comes back with no button down', () => point(document, 'pointermove', heightOf('Bravo', 0.5), { buttons: 0 })],
    ['the next press comes', () => point(document.body, 'pointerdown', 0)],
  ])('%s: nothing moves, and the rows are drawn', async (_what, end) => {
    const notes = three()
    await open(screen, notes)
    const held = hold('Alpha', 'Charlie', 0.9)
    notes.add('Goals/Delta.md', { order: 4 })
    await wait(REDRAW_MS)
    expect(held.classList).toContain('is-dragging')
    end()
    expect(held.classList).not.toContain('is-dragging')
    await wait(REDRAW_MS)
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta'])
    letGo()
    await wait(REDRAW_MS)
    expect(notes.written).toEqual([])
  })

  test('the screen closes: the drag ends with it, and nothing is drawn or written', async () => {
    const notes = three()
    const { close } = await open(screen, notes)
    hold('Alpha', 'Charlie', 0.9)
    notes.add('Goals/Delta.md', { order: 4 })
    await wait(REDRAW_MS)
    await close()
    letGo()
    await wait(REDRAW_MS * 2)
    expect(rows()).toEqual([])
    expect(document.querySelector('.goal-tree__drop-line')).toBeNull()
    expect(notes.written).toEqual([])
  })

  if (screen === 'the tree') {
    const under = (folder: string) =>
      new Notes({
        'Goals/Goal.md': { order: 1 },
        ...Object.fromEntries(['One', 'Two', 'Three', 'Four'].map((name, at) => [`${folder}/${name}.md`, { goal: '[[Goal]]', goal_order: at + 1 }])),
      })

    test.each(['Projects', 'Tasks'])('%s land where they are dropped, and an order changed elsewhere stays', async (folder) => {
      const notes = under(folder)
      await open(screen, notes)
      expect(names()).toEqual(['Goal', 'One', 'Two', 'Three', 'Four'])
      hold('Four', 'One', 0.1)
      notes.edit(`${folder}/Two.md`, { goal_order: 3 })
      notes.edit(`${folder}/Three.md`, { goal_order: 2 })
      await wait(REDRAW_MS)
      letGo()
      await settle()
      await wait(REDRAW_MS)
      expect(names()).toEqual(['Goal', 'Four', 'One', 'Three', 'Two'])
      expect(['Four', 'One', 'Three', 'Two'].map((name) => notes.read(`${folder}/${name}.md`).goal_order)).toEqual([1, 2, 3, 4])
    })

    test.each(['Projects', 'Tasks'])('%s are not put beside one that was moved among its siblings meanwhile', async (folder) => {
      const notes = under(folder)
      await open(screen, notes)
      hold('Three', 'One', 0.1)
      notes.edit(`${folder}/One.md`, { goal_order: 5 })
      letGo()
      await settle()
      expect(notes.written).toEqual([])
      expect(Notice).toHaveBeenCalledTimes(1)
    })

    test('a project that went to another goal meanwhile stays there', async () => {
      const notes = new Notes({
        'Goals/Alpha.md': { order: 1 },
        'Goals/Bravo.md': { order: 2 },
        'Goals/Charlie.md': { order: 3 },
        'Projects/Site.md': { goal: '[[Alpha]]' },
      })
      await open(screen, notes)
      hold('Site', 'Bravo', 0.5)
      notes.edit('Projects/Site.md', { goal: '[[Charlie]]' })
      letGo()
      await settle()
      expect(notes.read('Projects/Site.md').goal).toBe('[[Charlie]]')
      expect(notes.written).toEqual([])
      expect(Notice).toHaveBeenCalledTimes(1)
    })
  }
})
