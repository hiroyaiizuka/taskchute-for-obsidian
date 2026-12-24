import { type Page, expect, test } from "@playwright/test"
import { copyThenSave, heldInDevice, reload, sleep, withPlace } from "./lev715-copy-obsidian"
import { KEY, save } from "./lev715-copy-probe"

// Scenes 4 and 5: two vaults on one user-data-dir, and how much the device storage takes.

/** The names under which the copy really is in the window's storage, which every vault shares. */
const rawKeys = (page: Page): Promise<string[]> =>
  page.evaluate((key) => Object.keys(localStorage).filter((name) => name.includes(key)).sort(), KEY)

test("two vaults", async ({}, info) => {
  test.setTimeout(120_000)
  await withPlace(info, ["vault-one", "vault-two"], async (place) => {
    const seen: { when: string; one: unknown; two: unknown; keys: string[] }[] = []
    const look = async (when: string) => {
      const [one, two] = place.windows
      seen.push({ when, one: await heldInDevice(one.page), two: await heldInDevice(two.page), keys: await rawKeys(one.page) })
      save("vaults", { ids: place.vaults.map(({ id }) => id), seen, console: [...new Set(place.console)].slice(0, 5) })
    }
    await look("nothing kept yet")
    await copyThenSave(place.windows[0].page, 1, 1_000, "LF")
    await look("1 kept in the first")
    await copyThenSave(place.windows[1].page, 2, 1_000, "LF")
    await look("2 kept in the second")
    await copyThenSave(place.windows[0].page, 3, 1_000, "LF")
    await look("3 kept in the first")
    for (const { page } of place.windows) await reload(page)
    await look("both windows loaded again")
    await sleep(1_000)
    await place.close()
    await place.open()
    await look("closed and opened again")
    expect(seen.length).toBe(6)
  })
})

interface Size {
  name: string
  /** One character of the made-up text, and how many of them. */
  char: string
  count: number
}

const SIZES: Size[] = [
  { name: "1 KB", char: "a", count: 1_000 },
  { name: "20 KB", char: "a", count: 20_000 },
  { name: "400 KB", char: "a", count: 400_000 },
  { name: "400 KB, Japanese", char: "あ", count: 133_333 },
  // Larger than any settings, to see what becomes of something that does not fit.
  { name: "2 MB", char: "a", count: 2_000_000 },
  { name: "12 MB", char: "a", count: 12_000_000 },
]

const keyOf = (index: number) => `${KEY}-size-${index}`

/** Whether the storage holds the text, the small one that was there before, or something else. */
const heldSize = (page: Page, index: number): Promise<string> =>
  page.evaluate(
    ({ key, char, count }) => {
      const value = window.app.loadLocalStorage(key) as { text?: unknown } | null | undefined
      if (value === null || value === undefined) return "nothing"
      if (value.text === "before") return "the one from before"
      return value.text === char.repeat(count) ? "all of it" : "something else"
    },
    { key: keyOf(index), ...SIZES[index] },
  )

test("sizes", async ({}, info) => {
  test.setTimeout(120_000)
  await withPlace(info, ["vault"], async (place) => {
    const rows: Record<string, unknown>[] = []
    for (const [index, size] of SIZES.entries()) {
      const consoleBefore = place.console.length
      const result = await place.page.evaluate(
        ({ key, char, count }) => {
          const app = window.app as unknown as { saveLocalStorage(key: string, data: unknown): void }
          app.saveLocalStorage(key, { text: "before" })
          const data = { text: char.repeat(count) }
          const from = performance.now()
          let threw: string | null = null
          try {
            app.saveLocalStorage(key, data)
          } catch (error) {
            threw = error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : String(error)
          }
          return { bytes: new Blob([JSON.stringify(data)]).size, threw, ms: Number((performance.now() - from).toFixed(1)) }
        },
        { key: keyOf(index), ...size },
      )
      await sleep(200)
      rows.push({
        name: size.name,
        ...result,
        console: place.console.slice(consoleBefore, consoleBefore + 3),
        atOnce: await heldSize(place.page, index),
      })
      save("sizes", { rows })
    }
    await reload(place.page)
    for (const index of SIZES.keys()) rows[index].afterReload = await heldSize(place.page, index)
    const { quitMs } = await place.close()
    await place.open()
    for (const index of SIZES.keys()) rows[index].afterClose = await heldSize(place.page, index)
    save("sizes", { rows, quitMs })
    expect(rows.length).toBe(SIZES.length)
  })
})
