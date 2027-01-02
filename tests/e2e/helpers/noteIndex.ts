import type { Page } from "@playwright/test"

// What Obsidian's index (the metadata cache) has of a folder of notes, and, when
// it does not get them all, what there is to see of it. The names inside the
// index are not public API: whatever it has is listed, and nothing is relied on.

interface IndexNow {
  /** False while the window is loading. */
  isUp: boolean
  /** Notes of the folder in the vault's file tree. */
  listed: number
  /** Of those, the ones whose properties the index has as they are on disk. */
  indexed: number
  /** The ones of which it still has what they said before. */
  old: number
}

/** `null` while the page is between two documents. */
async function indexNow(page: Page, folder: string, round: number | undefined): Promise<IndexNow | null> {
  return page
    .evaluate(({ inside, round }) => {
      const app = window.app as unknown as {
        workspace?: { layoutReady?: boolean }
        vault?: { getMarkdownFiles(): { path: string }[] }
        metadataCache?: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
      } | undefined
      if (!app?.workspace?.layoutReady || !app.vault || !app.metadataCache) return { isUp: false, listed: 0, indexed: 0, old: 0 }
      const cache = app.metadataCache
      const notes = app.vault.getMarkdownFiles().filter(({ path }) => path.startsWith(`${inside}/`))
      const entries = notes.map(({ path }) => cache.getCache(path)?.frontmatter).filter((entry) => entry !== undefined)
      const indexed = entries.filter((entry) => round === undefined || entry.made_up_round === round).length
      return { isUp: true, listed: notes.length, indexed, old: entries.length - indexed }
    }, { inside: folder, round })
    .catch((error: unknown) => {
      if (/context was destroyed|navigat/i.test(String(error))) return null
      throw error
    })
}

/** Where things stand, in words, for the report of a failed test. */
async function describeIndex(page: Page, { folder, paths, today, round }: IndexedFolder): Promise<string> {
  const found = await page.evaluate(
    async ({ folder, paths, today, round }) => {
      const app = window.app as unknown as {
        vault: {
          getMarkdownFiles(): { path: string }[]
          getAbstractFileByPath(path: string): { path: string; stat?: { mtime: number; size: number } } | null
          read(file: unknown): Promise<string>
        }
        metadataCache: Record<string, unknown> & { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
        workspace: { getLeavesOfType(type: string): unknown[] }
        plugins: { plugins: Record<string, unknown> }
      }
      const { vault, metadataCache: cache } = app
      const inTree = paths.filter((path) => vault.getAbstractFileByPath(path) !== null)
      const none = inTree.filter((path) => !cache.getCache(path)?.frontmatter)
      const old = inTree.filter((path) => {
        const entry = cache.getCache(path)?.frontmatter
        return entry && round !== undefined && entry.made_up_round !== round
      })
      const missing = [...none, ...old]

      const inside: string[] = []
      for (const key of Object.keys(cache)) {
        const value = cache[key]
        if (value === null || ["string", "number", "boolean", "undefined"].includes(typeof value)) inside.push(`${key}=${String(value)}`)
        else if (Array.isArray(value)) inside.push(`${key}: ${value.length} items`)
        else if (value instanceof Map || value instanceof Set) inside.push(`${key}: ${value.size} items`)
        else if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
          const known = value as Record<string, unknown>
          const of = missing.filter((path) => path in known)
          inside.push(`${key}: ${Object.keys(known).length} keys, ${of.length} of the notes it lacks${of.length ? ` (${JSON.stringify(known[of[0]])})` : ""}`)
        } else if (typeof value === "object") {
          const parts = Object.entries(value).filter(([, part]) => ["string", "number", "boolean"].includes(typeof part) || Array.isArray(part))
          inside.push(`${key} {${parts.map(([name, part]) => `${name}=${Array.isArray(part) ? `${part.length} items` : String(part)}`).join(", ")}}`)
        }
      }

      let reading = "none to read"
      if (missing.length > 0) {
        const started = performance.now()
        reading = await Promise.race([
          vault.read(vault.getAbstractFileByPath(missing[0])).then(
            (text) => `its file was read in ${Math.round(performance.now() - started)} ms, ${text.length} characters`,
            (error: unknown) => `its file could not be read: ${String(error)}`,
          ),
          new Promise<string>((resolve) => window.setTimeout(() => resolve("its file was not read within 5 s"), 5_000)),
        ])
      }
      const list = document.querySelector(".taskchute-view-root .task-list")
      return {
        markdown: vault.getMarkdownFiles().length,
        inFolder: vault.getMarkdownFiles().filter(({ path }) => path.startsWith(`${folder}/`)).length,
        notInTree: paths.length - inTree.length,
        notInTreeToday: today.filter((path) => !inTree.includes(path)).length,
        none,
        noneToday: today.filter((path) => none.includes(path)).length,
        old,
        oldToday: today.filter((path) => old.includes(path)).length,
        stat: missing.length ? JSON.stringify(vault.getAbstractFileByPath(missing[0])?.stat) : "",
        reading,
        inside,
        plugins: Object.keys(app.plugins.plugins).join(", ") || "none",
        lists: app.workspace.getLeavesOfType("taskchute-view").length,
        bar: list?.querySelector(".tc-reading")?.textContent ?? "no line",
        rows: list?.querySelectorAll(".task-item:not(.is-unread)").length ?? 0,
        unread: list?.querySelectorAll(".task-item.is-unread").length ?? 0,
      }
    },
    { folder, paths, today, round },
  )
  return [
    `Without an entry in the index: ${found.none.length} notes, ${found.noneToday} of them of today. First: ${found.none.slice(0, 5).join(" | ") || "-"}`,
    `With an entry from before they changed: ${found.old.length} notes, ${found.oldToday} of them of today. First: ${found.old.slice(0, 5).join(" | ") || "-"}`,
    `On disk but not in the vault's file tree: ${found.notInTree} notes, ${found.notInTreeToday} of them of today`,
    `getMarkdownFiles: ${found.markdown}, ${found.inFolder} of them in ${folder}`,
    `The first of these: ${found.stat || "-"}; ${found.reading}`,
    `The list: ${found.lists} open, ${found.rows} rows, ${found.unread} waiting for their notes, ${found.bar}`,
    `Plugins running: ${found.plugins}`,
    `The index itself: ${found.inside.join("; ")}`,
  ].join("\n")
}

export interface IndexedFolder {
  folder: string
  /** Every note there is on disk. */
  paths: string[]
  /** Those of today. */
  today: string[]
  /** What `made_up_round` says in every note, if the notes have it: the index must have it too. */
  round?: number
}

/**
 * Waits until the index has every note. Says so as soon as nothing has moved
 * for `stillMs`: a slow index goes on, one that stopped does not.
 * Returns how long that took, and what there is to see if it stopped.
 */
export async function watchIndex(
  page: Page,
  notes: IndexedFolder,
  stillMs: number,
): Promise<{ ms: number; stopped: string | null }> {
  const { folder, paths, round } = notes
  const started = Date.now()
  let movedAt = started
  let last = ""
  const steps: string[] = []
  for (;;) {
    const now = await indexNow(page, folder, round)
    if (now?.isUp && now.listed === paths.length && now.indexed === paths.length) return { ms: Date.now() - started, stopped: null }
    const at = JSON.stringify(now)
    if (at !== last) {
      last = at
      movedAt = Date.now()
      steps.push(now?.isUp ? `${movedAt - started} ms: ${now.indexed} of ${now.listed}, ${now.old} old` : `${movedAt - started} ms: loading`)
    }
    if (Date.now() - movedAt > stillMs) {
      const text = now?.isUp ? await describeIndex(page, notes) : "The window did not finish loading."
      return { ms: Date.now() - started, stopped: `${text}\nHow the index went on: ${steps.slice(-12).join("; ")}, then nothing for ${stillMs} ms` }
    }
    await page.waitForTimeout(100)
  }
}
