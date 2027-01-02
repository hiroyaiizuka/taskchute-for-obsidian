import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { AI_TASK_MANAGER_API_VERSION } from "@/features/ai-task/services/AiTaskManagerApi"
import { cacheRoot } from "../obsidian/paths"
import { PLUGIN_ID } from "./aiTask"

/**
 * Released betas with AI chats that people update from, and the number their
 * AiTaskManager has. The window reloads only for one whose number is below this
 * build's: a beta of the same number has nothing to let go of, and is not listed.
 */
export const RELEASES_WITH_CHATS = [
  { version: "3.2.0-beta.18", manager: 13 },
  { version: "3.2.0-beta.19", manager: 14 },
] as const

/** The number of this build's AiTaskManager. */
export const THIS_MANAGER = AI_TASK_MANAGER_API_VERSION

/** The main.js users of a release have installed, downloaded once and cached. */
export async function releasedMainJs(version: string): Promise<string> {
  const file = path.join(cacheRoot(), "releases", version, "main.js")
  if (fs.existsSync(file)) return file
  const url = `https://github.com/hiroyaiizuka/taskchute-for-obsidian/releases/download/${version}/main.js`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not download ${url}: ${response.status}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(`${file}.part`, Buffer.from(await response.arrayBuffer()))
  fs.renameSync(`${file}.part`, file)
  return file
}

const watched = new WeakSet<Page>()
const crashCodes = new WeakMap<Page, number>()

/** The exit code of the window of this page, once it has crashed in installAndReload or later. */
export const crashCode = (page: Page): number | undefined => crashCodes.get(page)

/**
 * Says in the output of the run when the window crashes: on Linux it now and then
 * does as it reloads, and the test then fails like one whose window never reloaded.
 */
async function noteCrash(page: Page): Promise<void> {
  if (watched.has(page)) return
  watched.add(page)
  try {
    const cdp = await page.context().browser()!.newBrowserCDPSession()
    cdp.on("Target.targetCrashed", ({ errorCode }) => {
      crashCodes.set(page, errorCode)
      console.log(`page crashed, exit code ${errorCode}`)
    })
    await cdp.send("Target.setDiscoverTargets", { discover: true })
  } catch {
    page.on("crash", () => console.log("page crashed, exit code unknown"))
  }
}

/** Replace the installed main.js and load the plugin again, as an update does. */
export async function installAndReload(page: Page, vaultDir: string, mainJs: string): Promise<void> {
  await noteCrash(page)
  fs.copyFileSync(mainJs, path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "main.js"))
  await page.evaluate(async (id) => {
    const plugins = window.app.plugins as unknown as {
      disablePlugin(id: string): Promise<void>
      enablePlugin(id: string): Promise<void>
    }
    await plugins.disablePlugin(id)
    await plugins.enablePlugin(id)
  }, PLUGIN_ID)
  // An update that reloads the window does so about now. In the new window `app` is not there at
  // first, and a wait that throws for it shows as an error of the page, as if Obsidian had thrown it.
  await page.waitForFunction((id) => Boolean(window.app?.plugins?.plugins?.[id]), PLUGIN_ID)
}
