import fs from "node:fs"

const RETRY_FOR_MS = 2_000
const RETRY_EVERY_MS = 25

/**
 * A JSON file the plugin writes through Obsidian, read from outside Obsidian.
 * Obsidian rewrites a file in place, so a read can land mid-write and see it
 * empty or cut short; that is read again until it parses (LEV-550).
 */
export async function readJsonFile<T = unknown>(file: string): Promise<T> {
  const deadline = Date.now() + RETRY_FOR_MS
  for (;;) {
    const raw = fs.readFileSync(file, "utf8")
    try {
      return JSON.parse(raw) as T
    } catch (error) {
      if (Date.now() >= deadline) {
        throw new Error(`${file} is not whole JSON after ${RETRY_FOR_MS} ms (${String(error)}). ${file} held:\n${raw}`)
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_EVERY_MS))
  }
}
