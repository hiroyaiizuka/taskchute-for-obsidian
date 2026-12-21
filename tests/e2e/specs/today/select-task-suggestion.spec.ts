import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER } from "../../helpers/aiTask"

type TaskChute = { viewController: { activateView(): Promise<void> } }

const SHOTS_DIR = process.env.TASKCHUTE_AUTOCOMPLETE_SHOTS_DIR?.trim() || ""

async function saveShot(page: import("@playwright/test").Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS_DIR, name) })
}

test.describe("Choose a past task while typing a new name", () => {
  test.use({
    isolatedHome: true,
    language: "ja",
    seedVault: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [
      `${TASK_FOLDER}/検証タスク${String(i + 1).padStart(2, "0")}.md`,
      '---\ntags: [task]\ntarget_date: "2020-01-01"\n---\n',
    ])),
  })

  for (const width of [390, 820]) {
    test(`The last suggestion stays readable and tappable with the keyboard open at ${width}px`, async ({ obsidian }) => {
      const { page } = obsidian
      const cdp = await page.context().newCDPSession(page)
      const resize = (height: number) => cdp.send("Emulation.setDeviceMetricsOverride", {
        width, height, deviceScaleFactor: 1, mobile: false,
      })
      await resize(844)
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true })
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true })
      const ready = (mobile: boolean) => page.waitForFunction(({ id, mobile }) =>
        document.body?.classList.contains("is-mobile") === mobile && window.app?.workspace?.layoutReady &&
        !!(window.app.plugins?.plugins[id] as TaskChute | undefined)?.viewController, { id: PLUGIN_ID, mobile })
      await ready(false)
      await page.evaluate(() => (window.app as E2EObsidianApp & { emulateMobile(on: boolean): void }).emulateMobile(true))
      await ready(true)
      // The command returns early. On tablets the leaf takes focus when activation finishes.
      await page.evaluate(async id => {
        const plugin = window.app.plugins.plugins[id] as TaskChute
        await plugin.viewController.activateView()
      }, PLUGIN_ID)
      await page.locator(".taskchute-view-root .add-task-button").click()
      const modal = page.locator(".taskchute-name-modal")
      const input = modal.locator(".task-form input.form-input[type=text]")
      await input.click()
      await expect(input).toBeFocused()
      await page.keyboard.insertText("検証")
      const list = page.locator(".taskchute-autocomplete-suggestions")
      const rows = list.locator(".suggestion-item")
      await expect(rows).toHaveCount(15)
      const listHeight = () => list.evaluate(el => el.getBoundingClientRect().height)
      const initialHeight = await listHeight()
      // Capped at 320px by CSS; allow subpixel rounding but catch a list that shrank.
      expect(initialHeight).toBeGreaterThan(318)
      expect(initialHeight).toBeLessThanOrEqual(320)

      // Both phone and tablet (foldable inner screen) keep the name-entry modal
      // top-aligned instead of centered behind the software keyboard.
      const modalBox = await modal.boundingBox()
      expect(modalBox!.y).toBeLessThan(120)

      if (width === 820) {
        for (const [height, layout] of [[504, /is-phone/], [844, /is-tablet/]] as const) {
          await resize(height)
          await expect(page.locator("body")).toHaveClass(layout)
          await expect(async () => {
            const anchor = await input.boundingBox()
            const popup = await list.boundingBox()
            expect(popup?.x).toBeCloseTo(anchor!.x, 0)
            expect(popup?.width).toBeCloseTo(anchor!.width, 0)
            expect(popup?.y).toBeCloseTo(anchor!.y + anchor!.height + 2, 0)
          }).toPass({ timeout: 5000 })
        }
      }

      // Case 1: Capacitor KeyboardResize.None — visualViewport.height does NOT shrink,
      // but Obsidian sets `--keyboard-height` on body.
      const bottom = () => list.evaluate(el => el.getBoundingClientRect().bottom)
      const setKeyboardCssVar = (px: number) => page.evaluate((value) => {
        document.body.style.setProperty("--keyboard-height", `${value}px`)
      }, px)

      await setKeyboardCssVar(460)
      await expect.poll(bottom).toBeLessThanOrEqual(844 - 460)
      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      await saveShot(page, `obsidian-${width}px-keyboard-var-scrolled.png`)
      const kbVarLast = await rows.last().evaluate(el => {
        const { top, bottom: rowBottom } = el.getBoundingClientRect()
        return { top, bottom: rowBottom }
      })
      expect(kbVarLast.bottom).toBeLessThanOrEqual(844 - 460)
      await setKeyboardCssVar(0)
      await expect.poll(listHeight).toBeCloseTo(initialHeight, 0)

      // Case 2: The keyboard shrinks or pans the visual viewport without resizing the layout.
      const viewport = (height: number, offsetTop = 0) => page.evaluate(([height, offsetTop]) => {
        const viewport = window.visualViewport!
        const event = viewport.height === height ? "scroll" : "resize"
        Object.defineProperties(viewport, {
          height: { value: height, configurable: true },
          offsetTop: { value: offsetTop, configurable: true },
        })
        viewport.dispatchEvent(new Event(event))
      }, [height, offsetTop])

      await viewport(360)
      await expect.poll(bottom).toBeLessThanOrEqual(360)
      const reduced = await bottom()
      await viewport(360, 60)
      await expect.poll(bottom).toBeGreaterThan(reduced)
      expect(await bottom()).toBeLessThanOrEqual(420)
      await viewport(844)
      await expect.poll(listHeight).toBeCloseTo(initialHeight, 0)
      await viewport(380)
      await expect.poll(bottom).toBeLessThanOrEqual(380)

      // Touch-scrolling inside the suggestion list keeps it open and reaches the 15th item.
      const listBox = await list.boundingBox()
      const swipeX = listBox!.x + listBox!.width / 2
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: swipeX, y: listBox!.y + listBox!.height - 12 }],
      })
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: swipeX, y: listBox!.y + 12 }],
      })
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      })
      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      await expect(list).toBeVisible()
      await saveShot(page, `obsidian-${width}px-visual-viewport-scrolled.png`)

      const last = rows.last()
      const expected = await last.innerText()
      const row = await last.evaluate(el => {
        const { top, bottom: rowBottom, left, width: rowWidth, height } = el.getBoundingClientRect()
        return { top, bottom: rowBottom, left, width: rowWidth, height }
      })
      expect(row.bottom).toBeLessThanOrEqual(380)
      expect(row.top).toBeGreaterThanOrEqual(await list.evaluate(el => el.getBoundingClientRect().top))
      await expect(input).toBeFocused()
      const point = { x: row.left + row.width / 2, y: row.top + row.height / 2 }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await expect(input).toHaveValue(expected)
      await expect(list).toBeHidden()
      await saveShot(page, `obsidian-${width}px-selected.png`)
    })
  }
})
