import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { BotTask, DUE, chatsBegun, taskRuns } from "../../helpers/botTasks"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-848: with more than one window on a vault, a schedule that does the work starts once for each time.

/** The window that comes up because of `open`; null when none does. */
async function windowFrom(page: Page, open: () => Promise<unknown>): Promise<Page | null> {
  const opened = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await open()
  return opened
}

const focus = (shown: Page): Promise<unknown> => shown.evaluate(() => window.dispatchEvent(new Event("focus")))

test.describe("A Bot does the work of a schedule once, whatever windows are open", () => {
  test("opening the same vault again does not start it twice", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [[reply("Tidied up.")]] })
    const task = await BotTask.make(page, agent, "auto")

    // What the list of vaults does when one is chosen there.
    const second = await windowFrom(page, () =>
      page.evaluate((dir) => {
        const { ipcRenderer } = (window as unknown as {
          require(name: "electron"): { ipcRenderer: { sendSync(channel: string, ...args: unknown[]): unknown } }
        }).require("electron")
        ipcRenderer.sendSync("vault-open", dir, false)
      }, vaultDir),
    )
    test.info().annotations.push({
      type: "same vault opened again",
      description: second ? "Obsidian opened a second window" : "Obsidian opened no second window",
    })
    if (second) {
      await second.waitForFunction((id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
      await task.clock.set(second, { minutes: DUE - 1 })
      await enableAiTasks(second, agent.cli)
      await focus(second)
      await task.clock.set(second, { minutes: DUE + 1 })
    }

    await task.clock.set(page, { minutes: DUE + 1 })
    await Promise.all([task.look(), ...(second ? [focus(second)] : [])])
    await expect.poll(() => taskRuns(vaultDir), { timeout: 20_000 }).toEqual(["done"])

    if (second) {
      await task.clock.set(second, { minutes: DUE + 3 })
      await focus(second)
    }
    expect(await task.lookAt(DUE + 3)).toBeNull()
    expect(agent.messages()).toHaveLength(1)
    expect(chatsBegun(agent)).toBe(1)
    expect(taskRuns(vaultDir)).toEqual(["done"])
  })

  test("with a tab of it in a window of its own, it starts once", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [[reply("Tidied up.")]] })
    const task = await BotTask.make(page, agent, "auto")
    const popout = await windowFrom(page, () =>
      page.evaluate(async () => {
        const { workspace } = window.app as unknown as {
          workspace: { openPopoutLeaf(): { setViewState(state: { type: string; active: boolean }): Promise<void> } }
        }
        await workspace.openPopoutLeaf().setViewState({ type: "taskchute-bot", active: true })
      }),
    )
    if (!popout) throw new Error("no window of its own came up")
    await expect(popout.locator(".bot-view")).toBeVisible()

    await task.clock.set(page, { minutes: DUE + 1 })
    await Promise.all([task.look(), focus(popout)])
    await expect.poll(() => taskRuns(vaultDir), { timeout: 20_000 }).toEqual(["done"])
    await focus(popout)
    expect(await task.lookAt(DUE + 3)).toBeNull()
    expect(agent.messages()).toHaveLength(1)
    expect(chatsBegun(agent)).toBe(1)
  })

  test("while another window is at it nothing starts here, and its time comes once that one is gone", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [[reply("Tidied up.")]] })
    const task = await BotTask.make(page, agent, "auto")
    // A lock has one holder, whichever window of the vault that is.
    await page.evaluate(
      (name) =>
        new Promise<void>((isHeld) => {
          void navigator.locks.request(
            name,
            () =>
              new Promise<void>((letGo) => {
                Object.assign(window, { letGoOfTask: letGo })
                isHeld()
              }),
          )
        }),
      `taskchute-plus.bot-task:${task.botId}:${task.jobId}`,
    )

    await task.lookAt(DUE + 1)
    await expect.poll(() => task.state()).toBeNull()
    expect(chatsBegun(agent)).toBe(0)
    expect(taskRuns(vaultDir)).toEqual([])

    await page.evaluate(() => (window as unknown as { letGoOfTask(): void }).letGoOfTask())
    await task.lookAt(DUE + 3)
    await expect.poll(() => taskRuns(vaultDir), { timeout: 20_000 }).toEqual(["done"])
    expect(await task.lookAt(DUE + 5)).toBeNull()
    expect(agent.messages()).toHaveLength(1)
    expect(chatsBegun(agent)).toBe(1)
  })
})
