import type { Page } from "@playwright/test"

// Files that take long to read, made by the vault's `read`; the plugin has no switch for it.

type Slow = Window & { slowFiles?: Map<string, (() => void)[]> }

/** From now on these files take until `letIn`, as a file does that a cloud drive has yet to fetch. */
export async function makeSlow(page: Page, paths: string[]): Promise<void> {
  await page.evaluate((slow) => {
    const vault = window.app.vault as unknown as { read(file: { path: string }): Promise<string> }
    const read = vault.read.bind(vault)
    const files = new Map(slow.map((path) => [path, [] as (() => void)[]]))
    ;(window as Slow).slowFiles = files
    vault.read = async (file) => {
      const waiting = files.get(file.path)
      if (waiting) await new Promise<void>((resolve) => waiting.push(resolve))
      return read(file)
    }
  }, paths)
}

export async function letIn(page: Page, path: string): Promise<void> {
  await page.evaluate((wanted) => {
    const files = (window as Slow).slowFiles
    const waiting = files?.get(wanted) ?? []
    files?.delete(wanted)
    waiting.forEach((go) => go())
  }, path)
}
