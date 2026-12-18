import type { Page } from "@playwright/test"

// Internal members of Obsidian's vault adapter, typed here because only these
// helpers reach them.
interface AdapterInternals {
  files: Record<string, unknown>
  list(folder: string): Promise<{ folders: string[]; files: string[] }>
  reconcileFolderCreation(realPath: string, path: string): Promise<void>
}

/**
 * Makes sure every top-level folder on disk is in the vault's file tree.
 *
 * On macOS (Obsidian 1.14.4) a fresh vault leaves out the `TaskChute` folder
 * the plugin creates while loading: the adapter knows it, the tree does not,
 * and notes created under it never reach the task list. Dropping the adapter's
 * entries and reconciling the folder again indexes it. A no-op where the tree
 * is already complete.
 */
export async function reindexVault(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const vault = window.app.vault as unknown as {
      adapter: AdapterInternals
      getAbstractFileByPath(path: string): unknown
    }
    const { adapter } = vault
    const listed = await adapter.list("/")
    for (const folder of listed.folders) {
      if (folder.startsWith(".") || vault.getAbstractFileByPath(folder)) continue
      for (const key of Object.keys(adapter.files)) {
        if (key === folder || key.startsWith(`${folder}/`)) delete adapter.files[key]
      }
      await adapter.reconcileFolderCreation(folder, folder)
    }
  })
}

/** Creates notes through the vault and waits until their frontmatter is read. */
export async function createNotes(page: Page, notes: Record<string, string>): Promise<void> {
  await reindexVault(page)
  await page.evaluate(async (entries) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      createFolder(path: string): Promise<unknown>
      create(path: string, data: string): Promise<unknown>
    }
    for (const [file, content] of entries) {
      const folder = file.slice(0, file.lastIndexOf("/"))
      // The plugin may make the same folder (its projects or goals folder) at
      // this very moment; one that already exists is fine.
      if (folder && !vault.getAbstractFileByPath(folder)) {
        await vault.createFolder(folder).catch((error: unknown) => {
          if (!/already exists/i.test(String(error))) throw error
        })
      }
      await vault.create(file, content)
    }
  }, Object.entries(notes))
  await page.waitForFunction((paths) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: unknown } | null }
    }
    return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
  }, Object.keys(notes))
}
