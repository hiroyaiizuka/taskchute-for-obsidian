import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-757: which tab is in front when a screen opens. Obsidian brings a tab
// opened with `active: true` to the front again when its view has loaded, so a
// screen that was left while it loaded came back over the one the user was on.
// A screen that is not left must be in front, current, and take the keyboard.

const TODAY = "taskchute-view"
const ISSUES = "taskchute-issues"
const GOAL = "Goals/Launch the course.md"
const ISSUE = "Issues/Issue - Why do people stop.md"

interface Screen {
  name: string
  type: string
  /** The screen the user is on before, and goes back to. */
  from: string
  /** What the user presses on today's list; the command where there is nothing to press. */
  open: (page: Page) => Promise<void>
  /** Uses the screen by the keyboard, and sees that the keys arrive. */
  useKeys: (page: Page, text: string) => Promise<void>
}

const command = (page: Page, id: string): Promise<unknown> => page.evaluate((full) => window.app.commands.executeCommandById(full), id)

const fromDrawer = (section: string) => async (page: Page) => {
  const today = page.locator(".taskchute-view-root")
  await today.locator(".drawer-toggle").click()
  await today.locator(`.navigation-nav-item[data-section="${section}"]`).click()
}

const fromButton = (screen: string) => async (page: Page) => {
  await page.locator(`.taskchute-view-root .taskchute-screen-buttons [data-screen="${screen}"]`).click()
}

/** Types into `field` of the note chosen in a list, which a narrow screen hides once one is chosen. */
const intoCard = (row: string, field: string) => async (page: Page, text: string) => {
  const input = page.locator(field)
  if (!(await input.isVisible())) await page.locator(row).first().click()
  await input.click()
  await page.keyboard.type(text)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue(new RegExp(text))
}

const SCREENS: Screen[] = [
  {
    name: "today's list",
    type: TODAY,
    from: ISSUES,
    open: async (page) => void (await command(page, `${PLUGIN_ID}:open-taskchute-view`)),
    // It has no text field of its own: Enter on ☰ opens the menu, and closes it.
    useKeys: async (page) => {
      const today = page.locator(".taskchute-view-root")
      const item = today.locator('.navigation-nav-item[data-section="projects"]')
      await today.locator(".drawer-toggle").focus()
      await page.keyboard.press("Enter")
      await expect(item).toBeVisible()
      await today.locator(".drawer-toggle").focus()
      await page.keyboard.press("Enter")
      await expect(item).toBeHidden()
    },
  },
  {
    name: "the goals",
    type: "taskchute-goals",
    from: TODAY,
    open: fromDrawer("goals"),
    useKeys: intoCard(".goals-view__item", ".goals-view__text--purpose"),
  },
  {
    name: "the tree",
    type: "taskchute-goal-tree",
    from: TODAY,
    open: fromButton("tree"),
    // No text field either: Enter opens the filter, and Escape, which the screen hears wherever the keyboard is, closes it.
    useKeys: async (page) => {
      const tree = page.locator(".goal-tree-view")
      await tree.locator(".goal-tree-filter__button").focus()
      await page.keyboard.press("Enter")
      await expect(tree.locator(".goal-tree-filter__panel")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(tree.locator(".goal-tree-filter__panel")).toHaveCount(0)
    },
  },
  {
    name: "the command center",
    type: "taskchute-bot",
    from: TODAY,
    open: fromButton("bots"),
    useKeys: intoCard(".bot-view__row[data-bot] .bot-view__open", ".bot-view .ai-chat__input"),
  },
  {
    name: "the issues",
    type: ISSUES,
    from: TODAY,
    open: fromDrawer("issues"),
    useKeys: intoCard(".issue-row", '.issue-card textarea[data-field="background"]'),
  },
]

/** The screens in front, the current one, and how many tabs `type` has. */
async function tabs(page: Page, type: string): Promise<{ front: string[]; current: string | undefined; count: number }> {
  return page.evaluate((wanted) => {
    interface Leaf {
      containerEl: HTMLElement
      view: { getViewType(): string }
    }
    const workspace = window.app.workspace as unknown as { activeLeaf: Leaf | null; iterateRootLeaves(each: (leaf: Leaf) => void): void }
    const leaves: Leaf[] = []
    workspace.iterateRootLeaves((leaf) => void leaves.push(leaf))
    return {
      front: leaves.filter(({ containerEl }) => containerEl.getClientRects().length > 0).map(({ view }) => view.getViewType()),
      current: workspace.activeLeaf?.view.getViewType(),
      count: leaves.filter(({ view }) => view.getViewType() === wanted).length,
    }
  }, type)
}

const inFront = (type: string) => ({ front: [type], current: type, count: 1 })

/** Everything that is on, one note for each, and the screen the user starts from. */
async function prepare(page: Page, home: string, screen: Screen): Promise<void> {
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: "Goals", issueFeatureEnabled: true, issuesFolder: "Issues" })
    const { leftSplit, rightSplit } = window.app.workspace as unknown as Record<string, { collapse(): void }>
    leftSplit.collapse()
    rightSplit.collapse()
  }, PLUGIN_ID)
  await createNotes(page, { [GOAL]: "---\nstatus: in-progress\n---\n", [ISSUE]: "---\nissue_type: question\n---\n" })
  if (screen.type === "taskchute-bot") {
    await enableAiTasks(page, writeFakeAgent(home, {}).cli)
    await makeBot(page)
    await page.evaluate((type) => window.app.workspace.detachLeavesOfType(type), screen.type)
  }
  if (screen.from === TODAY) {
    await openTaskChute(page)
  } else {
    await command(page, `${PLUGIN_ID}:open-issues`)
    await expect(page.locator(".issues-view")).toBeVisible()
    // Today's list opens in the tab the user is on.
    await command(page, "workspace:new-tab")
  }
  await expect.poll(async () => (await tabs(page, screen.type)).count).toBe(0)
}

/** Opens the screen and uses it, goes back, and does it again with the tab that is open. */
async function openTwice(page: Page, screen: Screen): Promise<void> {
  await screen.open(page)
  await expect.poll(() => tabs(page, screen.type)).toEqual(inFront(screen.type))
  await screen.useKeys(page, "first")
  expect(await tabs(page, screen.type)).toEqual(inFront(screen.type))

  await command(page, `${PLUGIN_ID}:${screen.from === TODAY ? "open-taskchute-view" : "open-issues"}`)
  await expect.poll(() => tabs(page, screen.from)).toEqual(inFront(screen.from))

  await screen.open(page)
  await expect.poll(() => tabs(page, screen.type)).toEqual(inFront(screen.type))
  await screen.useKeys(page, "second")
  expect(await tabs(page, screen.type)).toEqual(inFront(screen.type))
}

/**
 * About a second after each start Obsidian saves its own settings, and empties each file before it writes it. Loaded
 * again in between, it cannot read that file. So what it has booked is saved now, and read back: Obsidian takes one
 * file operation at a time, so the reads also wait for a save under way. The next one takes half a second to begin.
 */
async function finishSettingsSaves(page: Page): Promise<void> {
  // Saved before the plugin is in Obsidian's list, that list would leave it off.
  await page.waitForFunction((id) => (window.app.plugins as unknown as { enabledPlugins: Set<string> }).enabledPlugins.has(id), PLUGIN_ID)
  await page.evaluate(async () => {
    interface Store {
      requestSaveConfig: { run(): Promise<void> | undefined }
    }
    const { internalPlugins, plugins, vault } = window.app as unknown as Record<"internalPlugins" | "plugins" | "vault", Store>
    await Promise.all([internalPlugins, plugins, vault].map(async (store) => store.requestSaveConfig.run()))
    const { adapter, configDir } = window.app.vault as unknown as {
      adapter: { exists(file: string): Promise<boolean>; read(file: string): Promise<string> }
      configDir: string
    }
    for (const name of ["app", "appearance", "core-plugins", "community-plugins"]) {
      const file = `${configDir}/${name}.json`
      if (await adapter.exists(file)) JSON.parse(await adapter.read(file))
    }
  })
}

interface Loading {
  /** Lets the view finish, and waits for what opening it still does. */
  finish(): Promise<void>
  began(): boolean
}
type WithLoading = typeof window & { tabLoading?: Loading }

/** The next view of `type` takes as long to load as the test wants. */
async function holdLoading(page: Page, type: string): Promise<void> {
  await page.evaluate((wanted) => {
    interface View {
      onOpen(): Promise<void>
    }
    interface Leaf {
      setViewState(state: { type: string }, ...rest: unknown[]): Promise<void>
    }
    const { viewRegistry, workspace } = window.app as unknown as {
      viewRegistry: { viewByType: Record<string, (leaf: Leaf) => View> }
      workspace: { activeLeaf: Leaf }
    }
    let release = (): void => undefined
    const released = new Promise<void>((resolve) => (release = resolve))
    let isLoading = false
    const create = viewRegistry.viewByType[wanted]
    viewRegistry.viewByType[wanted] = (leaf) => {
      const view = create(leaf)
      const open = view.onOpen.bind(view)
      view.onOpen = async () => {
        await open()
        isLoading = true
        await released
      }
      return view
    }
    let opening: Promise<void> | undefined
    const leaves = Object.getPrototypeOf(workspace.activeLeaf) as Leaf
    const setViewState = Reflect.get(leaves, "setViewState")
    leaves.setViewState = function (this: Leaf, state, ...rest) {
      const done = setViewState.call(this, state, ...rest)
      if (state.type === wanted) opening = done
      return done
    }
    ;(window as WithLoading).tabLoading = {
      began: () => isLoading,
      finish: async () => {
        release()
        await opening
        await new Promise((next) => window.setTimeout(next, 100))
      },
    }
  }, type)
}

for (const screen of SCREENS) {
  test.describe(`opening ${screen.name}`, () => {
    test("left while it loads, it stays behind", async ({ obsidian: { page }, home }) => {
      await prepare(page, home!, screen)
      await holdLoading(page, screen.type)
      await screen.open(page)
      await page.waitForFunction(() => (window as WithLoading).tabLoading?.began())
      await expect.poll(() => tabs(page, screen.type)).toEqual(inFront(screen.type))

      await page.locator(`.mod-root .workspace-tab-header[data-type="${screen.from}"]`).click()
      await expect.poll(() => tabs(page, screen.from)).toEqual(inFront(screen.from))
      await page.evaluate(() => (window as WithLoading).tabLoading?.finish())

      expect(await tabs(page, screen.from)).toEqual(inFront(screen.from))
      expect((await tabs(page, screen.type)).count).toBe(1)
    })

    test("not left, it is in front and takes the keyboard, and again from its open tab", async ({ obsidian: { page }, home }) => {
      await prepare(page, home!, screen)
      await openTwice(page, screen)
    })

    test("at the width of a phone it is in front and takes the keyboard, and again from its open tab", async ({ obsidian: { page, errors }, home }) => {
      // The mobile app has no local AI, and so no command center: that one is only made narrow.
      const isPhone = screen.type !== "taskchute-bot"
      if (isPhone) {
        await page.setViewportSize({ width: 400, height: 844 })
        await finishSettingsSaves(page)
        // Said before the window is loaded again, it is not about that.
        expect(errors, "errors while Obsidian started").toEqual([])
        await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
        // That loads the window again: the plugin has its settings before Obsidian has the side panes prepare() closes.
        await page.waitForFunction(
          (id) =>
            document.body?.classList.contains("is-mobile") &&
            window.app?.workspace?.layoutReady &&
            !!(window.app.plugins?.plugins?.[id] as { settings?: unknown } | undefined)?.settings,
          PLUGIN_ID,
        )
      }
      await prepare(page, home!, screen)
      if (!isPhone) await page.setViewportSize({ width: 400, height: 844 })
      await openTwice(page, screen)
    })
  })
}
