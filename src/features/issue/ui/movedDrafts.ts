/** Saves what was typed into a card whose note another app renamed (LEV-757), also when that card is not open any more. */
import type { Plugin } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { getIssueFolderPath, isIssueFeatureEnabled } from '../IssueConfig'
import { rememberCopies } from '../IssueMovedNote'
import { IssueRepository } from '../IssueRepository'
import { IssueCardEditor } from './IssueCardEditor'
import { draftsIn } from './issueDrafts'
import { sayRefused } from './issueLabels'

/** A copy and the note it is of can come one after the other: which is which shows once both are there. */
const WAIT_MS = 250

/** The one the cursor is in is saved when it is left, as ever. */
export function followMovedDrafts(repository: IssueRepository, onFailed: (error: unknown) => void): void {
  const drafts = draftsIn(repository.vault)
  for (const { file, field, draft } of drafts.follow((seen) => repository.findMoved(seen))) {
    const open = [...drafts.editors].filter((editor) => editor.file === file)
    if (draft.problem === 'refused' || open.some(({ cursor }) => cursor === field)) continue
    const editor = open[0] ?? new IssueCardEditor(draft.shown, { repository, onFailed, onStale: () => undefined })
    void editor.save(field)
    if (open.length > 0) continue
    // A card that is opened meanwhile waits for it.
    drafts.editors.add(editor)
    void editor.settled().then(() => drafts.editors.delete(editor))
  }
}

/** An open screen does this itself: this is for a note that comes back after it was closed. */
export function registerIssueDrafts(plugin: Pick<TaskChutePluginLike, 'app' | 'settings'> & Pick<Plugin, 'register' | 'registerEvent'>): void {
  const { app } = plugin
  const drafts = draftsIn(app.vault)
  let timer = 0
  const follow = () => {
    const folder = getIssueFolderPath(plugin.settings)
    if (folder && isIssueFeatureEnabled(plugin.settings) && drafts.screens.size === 0) {
      followMovedDrafts(new IssueRepository(app, folder), sayRefused)
    }
  }
  plugin.register(() => window.clearTimeout(timer))
  plugin.registerEvent(
    app.metadataCache.on('changed', () => {
      const folder = getIssueFolderPath(plugin.settings)
      if (!folder || drafts.files().length === 0) return
      rememberCopies(app, folder)
      window.clearTimeout(timer)
      timer = window.setTimeout(follow, WAIT_MS)
    }),
  )
}
