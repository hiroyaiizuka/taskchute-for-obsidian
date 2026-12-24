import fs from "node:fs"
import path from "node:path"
import { expect, test } from "@playwright/test"
import { type Place, withPlace } from "./lev715-fix-place"
import { FILE, save, sleep } from "./lev715-fix-shared"

// Scene (d): two vaults of one Obsidian, opened one after the other. Scene (f): a vault whose configuration folder has another name.

const own = (name: string) => ({
  projectTitlePrefix: name,
  customSections: [{ hour: 0, minute: 0 }, { hour: 9, minute: 0 }, { hour: 13, minute: 0 }],
  folderNames: { task: "Tasks", log: "Logs", review: "Reviews" },
})

test("two vaults get their own settings back", async ({}, info) => {
  test.setTimeout(240_000)
  await withPlace(info, [own("One"), own("Two")], ".obsidian", async (place) => {
    const seen: Record<string, unknown> = {}
    for (const vault of [0, 1]) {
      await place.open(vault)
      await sleep(1_500)
      seen[`copies after vault ${vault + 1}`] = [place.onDisk(0), place.onDisk(1)]
      await place.end()
    }
    for (const vault of [0, 1]) fs.writeFileSync(place.pathOf(FILE, vault), "")
    const back = []
    const after = []
    for (const vault of [0, 1]) {
      await place.open(vault)
      back.push(await place.running())
      after.push(await place.settled())
      await place.end()
    }
    save("two-vaults", { seen, back, after, console: [...new Set(place.console)].slice(0, 5) })
    expect(back.map(({ is, restored }) => [is, restored])).toEqual([["One", true], ["Two", true]])
    expect(after.map(({ fileIs, copyIs }) => [fileIs, copyIs])).toEqual([["One", "One"], ["Two", "Two"]])
  })
})

const FOLDER = ".config-example"

/**
 * The ways to give the folder another name, from what is public: the setting itself (Settings, Files and links,
 * "Override config folder", which asks for a relaunch), and the storage, where the forum says that it is kept under
 * "<vault id>-config". Whether the storage holds bare text or JSON is not known, so both are tried.
 */
const WAYS: Record<string, (place: Place) => Promise<unknown>> = {
  setting: (place) => place.page.evaluate(async (folder) => {
    const { setting } = window.app as unknown as {
      setting: { open(): void; close(): void; openTabById(id: string): void; settingTabs: { id: string }[]; activeTab?: { containerEl: HTMLElement } }
    }
    setting.open()
    const looked: string[] = []
    for (const { id } of setting.settingTabs) {
      setting.openTabById(id)
      await new Promise((resolve) => window.setTimeout(resolve, 100))
      const items = Array.from(document.querySelectorAll<HTMLElement>(".modal-container .setting-item"))
      const item = items.find((one) => /config(uration)? folder/i.test(one.querySelector(".setting-item-name")?.textContent ?? ""))
      looked.push(`${id}: ${items.length}`)
      const input = item?.querySelector<HTMLInputElement>("input")
      if (!item || !input) continue
      input.focus()
      input.value = folder
      for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }))
      input.blur()
      await new Promise((resolve) => window.setTimeout(resolve, 500))
      const text = item.textContent
      const buttons = Array.from(item.querySelectorAll("button")).map((button) => button.textContent)
      setting.close()
      return { tab: id, text, buttons }
    }
    setting.close()
    return { looked }
  }, FOLDER),
  "storage, text": (place) => place.page.evaluate(([id, folder]) => localStorage.setItem(`${id}-config`, folder), [place.vaults[0].id, FOLDER] as const),
  "storage, JSON": (place) => place.page.evaluate(([id, folder]) => localStorage.setItem(`${id}-config`, JSON.stringify(folder)), [place.vaults[0].id, FOLDER] as const),
  "saveLocalStorage": (place) => place.page.evaluate((folder) =>
    (window.app as unknown as { saveLocalStorage(key: string, value: unknown): void }).saveLocalStorage("config", folder), FOLDER),
}

const used = (place: Place) => place.page.evaluate(() => ({
  configDir: (window.app.vault as unknown as { configDir: string }).configDir,
  pluginDir: (window.app.plugins.plugins["taskchute-plus"] as { manifest: { dir?: string } }).manifest.dir,
}))
/** The names in the storage of this window that have to do with it. Everything in it is made up. */
const storage = (place: Place) => place.page.evaluate((folder) =>
  Object.fromEntries(Object.entries({ ...localStorage }).filter(([key, value]) => /config/i.test(key) || String(value).includes(folder))), FOLDER)

/** Starts Obsidian again, in one way or the other, and does something while the plugin does not run. */
type Again = (meanwhile?: () => void) => Promise<void>

async function restoresThere(place: Place, again: Again) {
  await sleep(1_500)
  const first = { running: await place.running(), files: await place.settled() }
  await again(() => fs.writeFileSync(place.pathOf(FILE), ""))
  const back = { used: await used(place), running: await place.running(), files: await place.settled() }
  const files = (folder: string) => fs.readdirSync(path.join(place.vaultDir, folder, "plugins", "taskchute-plus")).sort()
  return { first, back, inFolder: files(FOLDER), inDefault: files(".obsidian") }
}

test("a configuration folder with another name", async ({}, info) => {
  test.setTimeout(400_000)
  const tried: Record<string, unknown>[] = []
  let result: Awaited<ReturnType<typeof restoresThere>> | null = null
  const keep = () => save("config-folder", { worked: tried.find((one) => one.worked) ?? null, tried, result })

  // Each way on folders of its own, so that none meets what another has left. The first that works is the one used.
  for (const [way, change] of Object.entries(WAYS)) {
    const one: Record<string, unknown> = { way }
    tried.push(one)
    const root = info.outputPath(way.replace(/\W+/g, "-"))
    try {
      await withPlace({ outputPath: () => root }, [own("Elsewhere")], FOLDER, async (place) => {
        await place.open()
        one.answer = (await change(place)) ?? null
        one.storage = await storage(place)
        const reload: Again = async (meanwhile) => {
          meanwhile?.()
          await place.page.reload()
          await place.loaded()
        }
        const reopen: Again = async (meanwhile) => {
          await place.close()
          meanwhile?.()
          await place.open()
        }
        for (const [name, again] of [["reload", reload], ["close and open", reopen]] as const) {
          await again()
          const now = await used(place)
          one[name] = now
          if (now.configDir !== FOLDER) continue
          one.worked = name
          keep()
          result = await restoresThere(place, again)
          break
        }
      })
    } catch (error) {
      one.error = error instanceof Error ? error.message.slice(0, 500) : String(error)
    }
    keep()
    if (one.worked) break
  }

  expect(tried.filter((one) => one.worked)).toHaveLength(1)
  expect(result).toMatchObject({
    first: { running: { is: "Elsewhere", restored: false }, files: { fileIs: "Elsewhere", copyIs: "Elsewhere" } },
    back: {
      used: { configDir: FOLDER, pluginDir: `${FOLDER}/plugins/taskchute-plus` },
      running: { is: "Elsewhere", restored: true },
      files: { fileIs: "Elsewhere", copyIs: "Elsewhere" },
    },
    inFolder: expect.arrayContaining(["data-backup.json", "data.json"]) as string[],
  })
})
