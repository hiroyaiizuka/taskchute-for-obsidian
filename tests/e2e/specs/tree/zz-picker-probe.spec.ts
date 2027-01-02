import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { menuRow } from "../../helpers/aiLaunchMenu"
import { type FakeAgent, writeFakeAgent } from "../../helpers/fakeAgent"
import { closeMenu } from "../../helpers/menu"
import { createNotes } from "../../helpers/vault"

// A probe, not a test of behaviour: why the "AI ▾" menu is gone on Windows
// after an effort is chosen, and whether a request goes out once there. It
// writes what it sees as `[probe]` lines and expects only its own setup.

const AIS = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" } as const
type Ai = keyof typeof AIS
type Log = { at: number; what: string }[]
type Watched = typeof window & { pickerLog?: Log }

const say = (text: string): void => console.log(`[probe] ${process.platform} ${text}`)

/** Writes down every press, loss of focus and menu that goes, with who took it away. */
async function watch(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const log: Log = ((window as Watched).pickerLog = [])
    const note = (what: string): void => void log.push({ at: Math.round(performance.now()), what })
    const name = (target: EventTarget | null): string => {
      if (target === window) return "window"
      if (!(target instanceof Element)) return "document"
      const row = target.closest(".menu-item")
      return row ? `row "${row.textContent ?? ""}"${row.classList.contains("is-disabled") ? " off" : ""}` : `${target.tagName}.${target.className}`
    }
    for (const type of ["pointerdown", "mousedown", "mouseup", "click", "auxclick", "contextmenu", "keydown", "wheel"]) {
      window.addEventListener(type, (event) => {
        const { clientX, clientY, isTrusted } = event as MouseEvent
        note(`${type} on ${name(event.target)} at ${clientX},${clientY} trusted=${isTrusted}`)
      }, true)
      window.addEventListener(type, (event) => note(`${type} reached window from ${name(event.target)}`))
    }
    let under: string | null = null
    window.addEventListener("mousemove", (event) => {
      const now = name(event.target)
      if (now !== under) note(`mouse over ${now} at ${event.clientX},${event.clientY}`)
      under = now
    }, true)
    for (const type of ["blur", "focus", "resize"]) window.addEventListener(type, (event) => {
      if (event.target === window) note(`window ${type} focused=${document.hasFocus()}`)
    })
    const callers = (): string => (new Error().stack ?? "").split("\n").slice(3, 12).map((line) => line.trim()).join(" < ")
    const isMenu = (node: unknown): node is Element => node instanceof Element && node.classList.contains("menu")
    const first = (menu: Element): string => menu.querySelector(".menu-item")?.textContent ?? ""
    const remove = Reflect.get(Element.prototype, "remove")
    Element.prototype.remove = function (this: Element) {
      if (isMenu(this) && this.isConnected) note(`menu of "${first(this)}" goes: ${callers()}`)
      remove.call(this)
    }
    const removeChild = Reflect.get(Node.prototype, "removeChild")
    Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
      if (isMenu(child) && child.isConnected) note(`menu of "${first(child)}" goes: ${callers()}`)
      return removeChild.call(this, child) as T
    }
    new MutationObserver((records) => {
      for (const node of records.flatMap((record) => Array.from(record.addedNodes))) {
        if (!isMenu(node)) continue
        const { left, top, width, height } = node.getBoundingClientRect()
        note(`menu of "${first(node)}" comes at ${Math.round(left)},${Math.round(top)} ${Math.round(width)}x${Math.round(height)}`)
      }
    }).observe(document.body, { childList: true })
    const { aiTaskManager } = window.app.plugins.plugins[id] as {
      aiTaskManager: {
        getModelCatalog(): {
          subscribe(listener: (host: string) => void): void
          state(host: string): { models: readonly { id: string }[]; fetching: boolean; failed: boolean }
        }
      }
    }
    const catalog = aiTaskManager.getModelCatalog()
    catalog.subscribe((host) => {
      const { models, fetching, failed } = catalog.state(host)
      note(`models of ${host}: ${models.length} fetching=${fetching} failed=${failed}`)
    })
    note(`window ${window.innerWidth}x${window.innerHeight} focused=${document.hasFocus()}`)
  }, PLUGIN_ID)
}

const readLog = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const log = (window as Watched).pickerLog?.splice(0) ?? []
    return log.map(({ at, what }) => `${at}ms (+${at - log[0].at}) ${what}`)
  })

/** The Obsidian that runs, which is not the same on every system of the suite. */
const obsidianVersion = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const host = window as unknown as { require(id: "electron"): { ipcRenderer: { sendSync(channel: "version"): string } } }
    return host.require("electron").ipcRenderer.sendSync("version")
  })

/** `asFailing`: the AIs and defaults of the test that fails, where only Antigravity takes an effort. */
async function setUp(page: Page, home: string, asFailing = false): Promise<Record<Ai, FakeAgent>> {
  const agents = {
    claude: writeFakeAgent(home),
    codex: writeFakeAgent(home, { host: "codex", models: ["gpt-5.6-sol", "gpt-5.6-terra"] }),
    antigravity: writeFakeAgent(home, { host: "antigravity", models: ["gemini-4-carbon", "gemini-4-neon"] }),
  }
  await enableAiTasks(page, agents.claude.cli)
  await page.evaluate(
    ([id, codex, antigravity, two]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      Object.assign(plugin.settings, {
        goalFeatureEnabled: true,
        goalsFolder: "Goals",
        aiTaskEnabledHosts: two ? ["claude", "antigravity"] : ["claude", "codex", "antigravity"],
        aiTaskDefaultHost: "claude",
        aiTaskCodexPath: codex,
        aiTaskAntigravityPath: antigravity,
        aiTaskAgentDefaults: {
          ...(two ? {} : { claude: { modelId: "opus", effort: "high" }, codex: { modelId: "gpt-5.6-terra", effort: "high" } }),
          antigravity: { modelId: "gemini-4-neon", effort: "high" },
        },
      })
    },
    [PLUGIN_ID, agents.codex.cli, agents.antigravity.cli, asFailing] as const,
  )
  await createNotes(page, { "Goals/Publish.md": "---\nstatus: in-progress\n---\n" })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root .taskchute-screen-buttons [data-screen="tree"]').click()
  await expect(page.locator(".goal-tree-view")).toBeVisible()
  await watch(page)
  say(`Obsidian ${await obsidianVersion(page)}`)
  return agents
}

/** Opens "AI ▾" of the goal and its Brainstorm list. */
async function openList(page: Page): Promise<void> {
  const row = page.locator('.goal-tree__item[data-goal-path="Goals/Publish.md"] > .goal-tree__row')
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  await menuRow(page, "Brainstorm").click()
}

interface Pace {
  /** Waits until the AI's row is on, as the failing test does. */
  found: boolean
  /** From the list's opening (or the AI being found) to the press on Effort. */
  before: number
  /** From Effort to the press on the level. */
  between: number
}

/** Chooses Low at this pace; whether the menu is still there, and what its row says. */
async function chooseLow(page: Page, { found, before, between }: Pace): Promise<string> {
  if (found) await expect(menuRow(page, AIS.antigravity)).not.toHaveClass(/is-disabled/)
  await page.waitForTimeout(before)
  await menuRow(page, "Effort").click()
  await page.waitForTimeout(between)
  await menuRow(page, "Low").click({ timeout: 3_000 })
  await page.waitForTimeout(400)
  const row = menuRow(page, "Effort")
  return (await row.count()) ? `open, "${(await row.textContent()) ?? ""}"` : "closed"
}

test("the pace at which the menu closes", async ({ obsidian: { page }, home }) => {
  test.setTimeout(240_000)
  await setUp(page, home!, true)
  const paces: Pace[] = [{ found: true, before: 0, between: 0 }]
  for (const before of [0, 1_000]) for (const between of [0, 250, 1_000]) paces.push({ found: false, before, between })
  paces.push({ found: true, before: 0, between: 0 }, { found: true, before: 1_500, between: 1_000 })
  for (const pace of paces) {
    await openList(page)
    const result = await chooseLow(page, pace).catch((error: unknown) => `stopped: ${String(error).split("\n")[0]}`)
    say(`pace ${JSON.stringify(pace)} -> ${result}`)
    for (const line of await readLog(page)) say(`    ${line}`)
    if (await page.locator(".menu").count()) {
      const again = await chooseLow(page, { found: false, before: 0, between: 300 }).catch(String)
      say(`    chosen again in the same menu -> ${again.split("\n")[0]}, menus: ${await page.locator(".menu").count()}`)
      await closeMenu(page)
    }
    for (const line of await readLog(page)) say(`    again ${line}`)
  }
})

for (const ai of Object.keys(AIS) as Ai[]) {
  for (const withEffort of [false, true]) {
    test(`${ai} is asked ${withEffort ? "with an effort" : "as it is"}`, async ({ obsidian: { page }, home }) => {
      test.setTimeout(120_000)
      const agents = await setUp(page, home!)
      await openList(page)
      await expect(menuRow(page, AIS[ai])).not.toHaveClass(/is-disabled/)
      if (withEffort) say(`${ai}: effort at a slow pace -> ${await chooseLow(page, { found: false, before: 1_500, between: 1_000 })}`)
      const row = menuRow(page, AIS[ai])
      if (await row.count()) await row.click()
      const agent = agents[ai]
      await expect.poll(() => agent.messages().length, { timeout: 25_000 }).toBeGreaterThan(0).catch(() => undefined)
      // Only waiting can show that no second one follows.
      await page.waitForTimeout(4_000)
      say(`${ai} effort=${withEffort}: messages=${agent.messages().length} starts=${agent.starts().length} model=${agent.chosen("model").join()} effort=${agent.chosen("effort").join()} mode=${agent.chosen("mode").join()}`)
      for (const other of Object.keys(AIS) as Ai[]) {
        if (other !== ai) say(`    ${other}: messages=${agents[other].messages().length} starts=${agents[other].starts().length}`)
      }
      say(`    first message: ${JSON.stringify(agent.messages()[0]?.slice(0, 120))} notices: ${JSON.stringify(await page.locator(".notice").allTextContents())}`)
      for (const line of await readLog(page)) say(`    ${line}`)
    })
  }
}
