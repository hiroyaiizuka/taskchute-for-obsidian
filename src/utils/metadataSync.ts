import type { App, EventRef, TFile } from 'obsidian'

/**
 * Edits a note's frontmatter and resolves once the metadata cache has read
 * the note again.
 *
 * `processFrontMatter` resolves before Obsidian re-parses the note, and while
 * it re-parses, `getFileCache(file).frontmatter` is briefly null. A list
 * reloaded in that window sees no `tags: task` and drops the task until the
 * next reload. Waiting for the cache's `changed` event avoids that. When the
 * write left the file as it was, nothing is re-parsed and this resolves at
 * once; `timeoutMs` bounds the wait either way.
 */
export async function processFrontMatterAndWaitForCache(
  app: App,
  file: TFile,
  edit: (frontmatter: Record<string, unknown>) => void,
  timeoutMs = 2000,
): Promise<void> {
  let modified = false
  let parsed = false
  let wake: (() => void) | null = null
  const modifyRef: EventRef = app.vault.on('modify', (changed) => {
    if (changed.path === file.path) modified = true
  })
  const changedRef: EventRef = app.metadataCache.on('changed', (changed) => {
    if (changed.path !== file.path) return
    parsed = true
    wake?.()
  })

  try {
    await app.fileManager.processFrontMatter(file, edit)
    if (!modified || parsed) return
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, timeoutMs)
      wake = () => {
        window.clearTimeout(timer)
        resolve()
      }
    })
  } finally {
    app.vault.offref(modifyRef)
    app.metadataCache.offref(changedRef)
  }
}
