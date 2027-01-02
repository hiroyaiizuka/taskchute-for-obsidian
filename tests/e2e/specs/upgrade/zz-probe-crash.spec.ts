import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { pluginArtifactsDir } from "../../obsidian/paths"

// Not to be merged. The window crashes in one of three updates from beta.19
// (zz-probe-update-reload.spec.ts). Each test here is one condition, run with
// `-g "<condition>:" --repeat-each=40`. Nothing is put into the page: a crash is
// only counted from outside. With TASKCHUTE_E2E_STDERR=1 what Obsidian wrote to
// its standard error is printed after a crash (obsidian/launch.ts).

const OLD = "3.2.0-beta.19"
const WAIT_MS = 30_000
/** The crashes came up to 2.6 seconds after the page was left. */
const AFTER_RELOAD_MS = 4_000

test.use({ isolatedHome: true })

const chat = (page: Page): Locator => botView(page).locator(".ai-chat")
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A Bot in a window that runs the released bundle, or with no version this build. */
async function startOn(page: Page, vaultDir: string, agent: FakeAgent, version?: string): Promise<void> {
  if (version) await installAndReload(page, vaultDir, await releasedMainJs(version))
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
    await plugin.bots.runner.stopHere()
  }, PLUGIN_ID)
  await page.setViewportSize({ width: 1920, height: 900 })
}

async function talkInHome(page: Page): Promise<void> {
  await chat(page).locator(".ai-chat__tab.is-home").getByRole("tab").click()
  const input = chat(page).locator("textarea.ai-chat__input")
  await input.fill("How are things?")
  await input.press("Enter")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("The build has started", { timeout: 20_000 })
  await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
}

interface Watched {
  begun: number
  reloadedAt?: number
  crashedAt?: number
}

function watchFromOutside(page: Page): Watched {
  const watched: Watched = { begun: Date.now() }
  page.on("domcontentloaded", () => {
    watched.reloadedAt ??= Date.now()
  })
  page.on("crash", () => {
    watched.crashedAt ??= Date.now()
  })
  return watched
}

/** Waits for the reload or the crash, prints one line, and says which it was. */
async function outcomeOf(condition: string, watched: Watched, testInfo: TestInfo): Promise<string> {
  while (!watched.reloadedAt && !watched.crashedAt && Date.now() - watched.begun < WAIT_MS) await sleep(50)
  const until = Date.now() + AFTER_RELOAD_MS
  while (watched.reloadedAt && !watched.crashedAt && Date.now() < until) await sleep(50)
  let outcome = "neither"
  if (watched.crashedAt) outcome = watched.reloadedAt ? "crashed after the reload" : "crashed"
  else if (watched.reloadedAt) outcome = "reloaded"
  const since = (at: number | undefined) => (at === undefined ? "-" : at - watched.begun)
  console.log(`[crash-probe] condition=${condition} repeat=${testInfo.repeatEachIndex} outcome="${outcome}" ms: reloaded=${since(watched.reloadedAt)} crashed=${since(watched.crashedAt)}`)
  const stderr = testInfo.outputPath("obsidian-stderr.txt")
  if (watched.crashedAt && fs.existsSync(stderr)) console.log(`[crash-probe] stderr of repeat=${testInfo.repeatEachIndex}\n${fs.readFileSync(stderr, "utf8").slice(-12_000)}`)
  return outcome
}

test("bare: update with a Home chat, with nothing put into the page", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, { readable: true, turns: [[reply("The build has started")]] })
  await startOn(page, vaultDir, agent, OLD)
  await talkInHome(page)

  const watched = watchFromOutside(page)
  await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js")).catch(() => undefined)
  await activateProLicense(page).catch(() => undefined)
  expect(await outcomeOf("bare", watched, testInfo)).toBe("reloaded")
})

const askForReload = (page: Page): Promise<unknown> => page.evaluate(() => window.app.commands.executeCommandById("app:reload")).catch(() => undefined)

async function updateToThisBuild(page: Page, vaultDir: string): Promise<void> {
  await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js")).catch(() => undefined)
  await activateProLicense(page).catch(() => undefined)
}

test("no-plugin: the reload command in an Obsidian without the plugin", async ({ obsidian }, testInfo) => {
  test.setTimeout(120_000)
  const { page } = obsidian
  await page.evaluate((id) => (window.app.plugins as unknown as { disablePluginAndSave(id: string): Promise<unknown> }).disablePluginAndSave(id), PLUGIN_ID)
  await sleep(2_000)
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 })
  await sleep(2_000)
  expect(await page.evaluate((id) => id in window.app.plugins.plugins, PLUGIN_ID)).toBe(false)

  const watched = watchFromOutside(page)
  await askForReload(page)
  expect(await outcomeOf("no-plugin", watched, testInfo)).toBe("reloaded")
})

interface Condition {
  name: string
  title: string
  /** The version it starts on; this build when left out. */
  from?: string
  talks: boolean
  /** Done once all is set up, before the window is left. */
  before?: (agent: FakeAgent) => Promise<void>
  leave: (page: Page, vaultDir: string) => Promise<unknown>
}

/** The AI is ended from outside and its end is over and done with before the update. */
async function endAgent(agent: FakeAgent): Promise<void> {
  const pids = agent.received().filter(({ method }) => method === "started").map(({ params }) => params.pid as number)
  expect(pids).not.toEqual([])
  for (const pid of pids) process.kill(pid, "SIGKILL")
  await sleep(3_000)
}

/** The update, with the reload held back until the plugin has started and has been still for a while. */
async function updateAndReloadLater(page: Page, vaultDir: string): Promise<void> {
  await page.evaluate(() => {
    const held = window as unknown as { __heldReload?: number }
    const commands = window.app.commands
    const run = commands.executeCommandById.bind(commands)
    commands.executeCommandById = (id) => {
      if (id !== "app:reload" || held.__heldReload) return run(id)
      held.__heldReload = Date.now()
      return true
    }
  })
  await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js"))
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { __heldReload?: number }).__heldReload))).toBe(true)
  await sleep(5_000)
  await askForReload(page)
}

const CONDITIONS: Condition[] = [
  { name: "same-quiet", title: "the reload command with this build, and no chat so far", talks: false, leave: askForReload },
  { name: "same-talk", title: "the reload command with this build and a Home chat", talks: true, leave: askForReload },
  { name: "old-talk", title: "the reload command with the release and a Home chat", from: OLD, talks: true, leave: askForReload },
  { name: "update-quiet", title: "update, and no chat so far", from: OLD, talks: false, leave: updateToThisBuild },
  { name: "update-waited", title: "update ten seconds after the last reply", from: OLD, talks: true, before: () => sleep(10_000), leave: updateToThisBuild },
  { name: "update-agent-gone", title: "update after the process of the AI ended", from: OLD, talks: true, before: endAgent, leave: updateToThisBuild },
  { name: "update-late", title: "update, and reload once the plugin has started", from: OLD, talks: true, leave: updateAndReloadLater },
]

for (const { name, title, from, talks, before, leave } of CONDITIONS) {
  test(`${name}: ${title}`, async ({ obsidian, home }, testInfo) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { readable: true, turns: [[reply("The build has started")]] })
    await startOn(page, vaultDir, agent, from)
    if (talks) await talkInHome(page)
    // With no chat, no process of an AI may have been there either.
    expect(agent.starts().length > 0).toBe(talks)
    await before?.(agent)

    const watched = watchFromOutside(page)
    await leave(page, vaultDir)
    expect(await outcomeOf(name, watched, testInfo)).toBe("reloaded")
  })
}
