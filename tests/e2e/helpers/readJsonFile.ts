import fs from "node:fs"

/** A JSON file the plugin writes through Obsidian, read from outside Obsidian. */
export function readJsonFile<T = unknown>(file: string): Promise<T> {
  return new Promise((resolve) => resolve(JSON.parse(fs.readFileSync(file, "utf8")) as T))
}
