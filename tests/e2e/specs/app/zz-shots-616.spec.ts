import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// Pictures of #616 (LEV-757, LEV-866), taken with the same steps before and
// after it. Not a test of behaviour: what differs between the two is never
// expected here, only written next to each picture as a `[shot]` line.

test.use({ language: "ja" })

const TODAY = "taskchute-view"
const NOTE = "メモ/読書メモ.md"
const GOALS = "Goals"
const [COURSE, BOOK, RUN, ROOM] = ["講座を公開する", "本を書き上げる", "毎朝30分走る", "部屋を片づける"]

const goalPath = (name: string): string => `${GOALS}/${name}.md`
const goalRow = (page: Page, name: string) => page.locator(`.goals-view__item[data-goal-path="${goalPath(name)}"]`)
const command = (page: Page, id: string): Promise<unknown> => page.evaluate((full) => window.app.commands.executeCommandById(full), id)

/** What is on the screen now, in words. */
async function describeScreen(page: Page): Promise<string> {
  return page.evaluate(() => {
    interface Leaf {
      containerEl: HTMLElement
      view: { getDisplayText(): string }
    }
    const workspace = window.app.workspace as unknown as { iterateRootLeaves(each: (leaf: Leaf) => void): void }
    const front: string[] = []
    workspace.iterateRootLeaves(({ containerEl, view }) => {
      if (containerEl.getClientRects().length > 0) front.push(view.getDisplayText())
    })
    const isShown = (el: Element): boolean => el.getClientRects().length > 0
    const texts = (selector: string): string[] =>
      Array.from(document.querySelectorAll(selector))
        .filter(isShown)
        .map((el) => (el.textContent ?? "").trim())
    const tops = (selector: string): string[] =>
      Array.from(document.querySelectorAll(selector))
        .filter(isShown)
        .map((el) => `${Math.round(el.getBoundingClientRect().top)}px`)
    const rows = Array.from(document.querySelectorAll(".goals-view__item"))
      .filter(isShown)
      .map((el) => `${el.querySelector(".goals-view__item-name")?.textContent ?? ""}(${Math.round(el.getBoundingClientRect().top)}px)`)
    const list = (items: string[], separator = " / "): string => items.join(separator) || "なし"
    return [
      `前にある画面=${list(front)}`,
      `並び=${list(rows, " > ")}`,
      `タブ=${list(texts(".mod-root .workspace-tab-header"))}`,
      `つかんだ行=${list(texts(".goals-view__item.is-dragging .goals-view__item-name"))}`,
      `線=${list(tops(".goal-tree__drop-line"))}`,
      `知らせ=${list(texts(".notice"))}`,
    ].join(" ")
  })
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const before = await describeScreen(page)
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
  console.log(`[shot] ${name} ${before}`)
  // The words are of the picture only if nothing moved while it was taken.
  const after = await describeScreen(page)
  if (after !== before) console.log(`[shot] ${name} 撮る間に変わった: ${after}`)
}

/** A light 1280×800 window without side panes, and the goals on. */
async function prepare(page: Page, notes: Record<string, string>): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ colorScheme: "light" })
  await page.evaluate(
    ([id, goalsFolder]) => {
      const app = window.app as unknown as {
        changeTheme?: (theme: string) => void
        workspace: Record<"leftSplit" | "rightSplit", { collapse(): void }>
      }
      app.changeTheme?.("moonstone")
      app.workspace.leftSplit.collapse()
      app.workspace.rightSplit.collapse()
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder })
    },
    [PLUGIN_ID, GOALS] as const,
  )
  await createNotes(page, notes)
}

/**
 * A ring where the mouse is, filled while its button is down: a picture has no
 * pointer in it. The test draws it, not the plugin.
 */
async function showMouse(page: Page): Promise<void> {
  await page.addStyleTag({
    content: `
      #shot-mouse { position: fixed; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px; border: 3px solid #e8590c;
        border-radius: 50%; pointer-events: none; z-index: 99999; }
      #shot-mouse.is-down { background: rgba(232, 89, 12, 0.45); }
    `,
  })
  await page.evaluate(() => {
    const ring = document.body.appendChild(document.createElement("div"))
    ring.id = "shot-mouse"
    const follow = (event: PointerEvent): void => {
      ring.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`
      ring.classList.toggle("is-down", event.buttons !== 0)
    }
    for (const type of ["pointermove", "pointerdown", "pointerup"] as const) window.addEventListener(type, follow, true)
  })
}

interface Loading {
  /** Lets the view finish, and waits for what opening it still does. */
  finish(): Promise<void>
  began(): boolean
}
type WithLoading = typeof window & { tabLoading?: Loading }

/** The next view of `type` takes as long to load as the test wants (as in keep-tab-in-front.spec.ts). */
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

/** Changes a note as a sync or an AI would, and returns once Obsidian has read it again. */
async function changeElsewhere(page: Page, path: string, from: string, to: string): Promise<void> {
  await page.evaluate(
    async ([target, old, next]) => {
      const { metadataCache, vault } = window.app as unknown as {
        metadataCache: { on(name: "changed", callback: (file: { path: string }) => void): unknown; offref(ref: unknown): void }
        vault: {
          getAbstractFileByPath(path: string): unknown
          process(file: unknown, change: (text: string) => string): Promise<string>
        }
      }
      await new Promise<void>((resolve, reject) => {
        const ref = metadataCache.on("changed", (file) => {
          if (file.path !== target) return
          metadataCache.offref(ref)
          resolve()
        })
        vault.process(vault.getAbstractFileByPath(target), (text) => text.replace(old, next)).catch(reject)
      })
    },
    [path, from, to] as const,
  )
}

const goalNotes = (): Record<string, string> =>
  Object.fromEntries([COURSE, BOOK, RUN, ROOM].map((name, index) => [goalPath(name), `---\norder: ${index + 1}\n---\n`]))

async function openGoals(page: Page): Promise<void> {
  await command(page, `${PLUGIN_ID}:open-goals`)
  await expect(page.locator(".goals-view__item-name")).toHaveText([COURSE, BOOK, RUN, ROOM].map((name) => new RegExp(name)))
  // The list is drawn again 250 ms after the notes were made: a drag must not start before that.
  await page.waitForTimeout(600)
  await showMouse(page)
}

/** Takes the goal `name` and holds it over `onto`, at `at` of its height (0 its top edge, 1 its bottom edge). */
async function hold(page: Page, name: string, onto: string, at: number): Promise<void> {
  const from = (await goalRow(page, name).locator(".goals-view__item-name").boundingBox())!
  const to = (await goalRow(page, onto).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * at, { steps: 12 })
  await expect(page.locator(".goal-tree__drop-line")).toBeVisible()
}

test("616-tab: today's list is opened, and left for a note while it loads", async ({ obsidian: { page } }, testInfo) => {
  const task = `---\ntags: [task]\ntarget_date: "${await todayKey(page)}"\n---\n`
  await prepare(page, {
    [NOTE]: "---\nkind: memo\n---\n# 読書メモ\n\n今、このノートを読んでいます。\n\n- 第1章：朝の時間の使い方\n- 第2章：小さく始める\n",
    ...Object.fromEntries(["企画書の下書き", "メールの返信", "買い物リストを作る"].map((name) => [`${TASK_FOLDER}/${name}.md`, task])),
  })
  await page.evaluate(async (path) => {
    const { vault, workspace } = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(newLeaf: boolean): { openFile(file: unknown): Promise<void> } }
    }
    await workspace.getLeaf(false).openFile(vault.getAbstractFileByPath(path))
  }, NOTE)
  // Today's list opens in the tab the user is on.
  await command(page, "workspace:new-tab")

  await holdLoading(page, TODAY)
  await command(page, `${PLUGIN_ID}:open-taskchute-view`)
  await page.waitForFunction(() => (window as WithLoading).tabLoading?.began())
  await page.waitForTimeout(300)
  await shot(page, testInfo, "616-tab-1")

  await page.locator('.mod-root .workspace-tab-header[data-type="markdown"]').click()
  await page.waitForTimeout(300)
  await shot(page, testInfo, "616-tab-2")

  await page.evaluate(() => (window as WithLoading).tabLoading?.finish())
  await page.waitForTimeout(500)
  await shot(page, testInfo, "616-tab-3")
})

test("616-drag: a goal is held while another note changes, and then let go", async ({ obsidian: { page } }, testInfo) => {
  await prepare(page, { ...goalNotes(), [NOTE]: "---\nkind: memo\n---\n# 読書メモ\n\n書きかけ\n" })
  await openGoals(page)

  await hold(page, COURSE, RUN, 0.9)
  await shot(page, testInfo, "616-drag-1")

  await changeElsewhere(page, NOTE, "書きかけ", "ほかの端末で書き足した")
  await page.waitForTimeout(600)
  await shot(page, testInfo, "616-drag-2")

  await page.mouse.up()
  await page.waitForTimeout(1_000)
  await shot(page, testInfo, "616-drag-3")
})

test("616-notice: the goal it is dropped on is moved elsewhere while it is held", async ({ obsidian: { page } }, testInfo) => {
  await prepare(page, goalNotes())
  await openGoals(page)

  await hold(page, RUN, COURSE, 0.1)
  console.log(`[shot] 616-notice-1 の前（つかんでいる） ${await describeScreen(page)}`)
  // Let go at once, before the list is drawn again (250 ms): the line is still where that goal was.
  await changeElsewhere(page, goalPath(COURSE), "order: 1", "order: 5")
  const changed = Date.now()
  await page.mouse.up()
  console.log(`[shot] 616-notice-1 の前（${COURSE} を最後へ変えてから離すまで ${Date.now() - changed}ms）`)
  await page.waitForTimeout(1_000)
  await shot(page, testInfo, "616-notice-1")
})
