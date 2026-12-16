import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER } from "../../helpers/aiTask"

type TaskChute = { viewController: { activateView(): Promise<void> } }

test.describe("Choose a past task while typing a new name", () => {
  test.use({
    isolatedHome: true,
    language: "ja",
    seedVault: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [
      `${TASK_FOLDER}/検証タスク${i + 1}.md`,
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
      const input = page.locator(".taskchute-name-modal .task-form input.form-input[type=text]")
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

      // The keyboard can shrink or pan the visual viewport without resizing the layout.
      const viewport = (height: number, offsetTop = 0) => page.evaluate(([height, offsetTop]) => {
        const viewport = window.visualViewport!
        const event = viewport.height === height ? "scroll" : "resize"
        Object.defineProperties(viewport, {
          height: { value: height, configurable: true },
          offsetTop: { value: offsetTop, configurable: true },
        })
        viewport.dispatchEvent(new Event(event))
      }, [height, offsetTop])
      const bottom = () => list.evaluate(el => el.getBoundingClientRect().bottom)
      await viewport(504)
      await expect.poll(bottom).toBeLessThanOrEqual(504)
      const reduced = await bottom()
      await viewport(504, 60)
      await expect.poll(bottom).toBeGreaterThan(reduced)
      expect(await bottom()).toBeLessThanOrEqual(564)
      await viewport(844)
      await expect.poll(listHeight).toBeCloseTo(initialHeight, 0)
      await viewport(504)
      await expect.poll(bottom).toBeLessThanOrEqual(504)

      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      const last = rows.last()
      const expected = await last.innerText()
      const row = await last.evaluate(el => {
        const { top, bottom, left, width, height } = el.getBoundingClientRect()
        return { top, bottom, left, width, height }
      })
      expect(row.bottom).toBeLessThanOrEqual(504)
      expect(row.top).toBeGreaterThanOrEqual(await list.evaluate(el => el.getBoundingClientRect().top))
      await expect(input).toBeFocused()
      const point = { x: row.left + row.width / 2, y: row.top + row.height / 2 }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await expect(input).toHaveValue(expected)
      await expect(list).toBeHidden()
    })
  }
})
