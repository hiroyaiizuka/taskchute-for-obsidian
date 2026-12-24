import fs from "node:fs"
import path from "node:path"
import { expect, test } from "@playwright/test"
import { withPlace } from "./lev715-fix-place"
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

test("a configuration folder with another name", async ({}, info) => {
  test.setTimeout(180_000)
  await withPlace(info, [own("Elsewhere")], ".config-example", async (place) => {
    await place.open()
    const how = await place.page.evaluate((id) => {
      const vault = window.app.vault as unknown as { setConfigDir?: (dir: string) => void }
      if (typeof vault.setConfigDir === "function") vault.setConfigDir(".config-example")
      else localStorage.setItem(`${id}-config`, ".config-example")
      return typeof vault.setConfigDir
    }, place.vaults[0].id)
    await place.page.reload()
    await place.loaded()
    await sleep(1_500)
    const used = await place.page.evaluate(() => ({
      configDir: (window.app.vault as unknown as { configDir: string }).configDir,
      pluginDir: (window.app.plugins.plugins["taskchute-plus"] as { manifest: { dir?: string } }).manifest.dir,
    }))
    const first = { running: await place.running(), files: place.onDisk() }
    save("config-folder", { how, used, first })
    expect(used.configDir).toBe(".config-example")

    fs.writeFileSync(place.pathOf(FILE), "")
    await place.page.reload()
    await place.loaded()
    const back = await place.running()
    const after = await place.settled()
    const inDefault = fs.readdirSync(path.join(place.vaultDir, ".obsidian", "plugins", "taskchute-plus"))
    save("config-folder", { how, used, first, back, after, inDefault, console: [...new Set(place.console)].slice(0, 5) })
    expect([first.running.is, first.files.copyIs]).toEqual(["Elsewhere", "Elsewhere"])
    expect([back.is, back.restored]).toEqual(["Elsewhere", true])
    expect([after.fileIs, after.copyIs]).toEqual(["Elsewhere", "Elsewhere"])
  })
})
