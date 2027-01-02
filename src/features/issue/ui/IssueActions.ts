/** What can be done with the notes of a list, as it is drawn: made anew with every drawing (LEV-757). */
import type { Menu } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { peekTaskFolder } from '@/services/folderNames'
import type { IssueNote } from '../IssueNoteReader'
import type { IssuePlacement } from '../IssuePlacement'
import type { IssueRepository } from '../IssueRepository'
import type { IssueScreenData } from '../IssueScreenData'
import type { IssueNode } from '../IssueTreeModel'
import { planIssueMove, type IssueDropPosition } from '../IssueTreeMove'
import type { IssueCardEditor } from './IssueCardEditor'
import { sayRefused } from './issueLabels'
import { issueMenu } from './issueMenus'
import { MoveIssueModal } from './MoveIssueModal'
import { PlaceIssuesModal } from './PlaceIssuesModal'
import { askAndTrashIssue, askAndTrashLost, type TrashHost } from './trashIssues'

export interface IssueActionsHost {
  plugin: Pick<TaskChutePluginLike, 'app' | 'pathManager'>
  repository: IssueRepository
  data: IssueScreenData
  isVisible: (node: IssueNode) => boolean
  /** Of the open card. */
  editor: () => IssueCardEditor | null
  select: (node: IssueNode) => void
  /** Opens the row of an issue that got something under it. */
  expand: (node: IssueNode) => void
  /** Something may have changed: read and draw again. */
  reload: () => void
}

export class IssueActions {
  /** A move was made on the tree as drawn: the next one waits for the new drawing. */
  private isMoved = false

  constructor(private readonly host: IssueActionsHost) {}

  menu(node: IssueNode, isOnCard = false): Menu {
    const { data, isVisible, select } = this.host
    return issueMenu(node, data.tree, isVisible, {
      select: isOnCard ? undefined : select,
      openNote: ({ issue }) => this.openNote(issue.path),
      setStatus: ({ issue }, status) => {
        const editor = this.host.editor()
        // The open card is told too, and waits for its own writes first.
        if (editor?.file === issue.file) editor.setStatus(status)
        else void this.run(() => this.host.repository.update(issue.file, { status }, this.noteOf(node)))
      },
      moveBeside: (each, target, position) => this.move(each.issue.path, target.issue.path, position),
      moveUnder: (each, targets) =>
        new MoveIssueModal(this.host.plugin.app, each, targets, (target) => this.move(each.issue.path, target.issue.path, 'inside')).open(),
      moveToTop: (each) => this.moveToTop(each),
      trash: (each) => void this.trash((host) => askAndTrashIssue(host, each)),
    })
  }

  openNote(path: string): void {
    const file = this.host.data.notes.get(path)?.file
    if (file) void this.host.plugin.app.workspace.getLeaf('tab').openFile(file)
  }

  canMove(path: string, targetPath: string, position: IssueDropPosition): boolean {
    return !this.isMoved && planIssueMove(this.host.data.tree, path, targetPath, position) !== null
  }

  move(path: string, targetPath: string, position: IssueDropPosition): void {
    const { data, repository, expand } = this.host
    const plan = this.isMoved ? null : planIssueMove(data.tree, path, targetPath, position)
    if (!plan) return
    this.isMoved = true
    const target = data.tree.byPath.get(targetPath)
    void this.run(async () => {
      await repository.move(plan)
      if (position === 'inside' && target) expand(target)
    })
  }

  trashLost(lost: readonly IssueNode[]): void {
    void this.trash((host) => askAndTrashLost(host, lost))
  }

  /** Shows which goes where, and writes only once that is agreed to. */
  place(placements: readonly IssuePlacement[]): void {
    const { plugin, repository, reload } = this.host
    new PlaceIssuesModal(plugin.app, placements, async (agreed) => {
      const result = await repository.place(agreed)
      reload()
      return result
    }).open()
  }

  /** An issue that is at the top only because its parent is not found forgets that one. */
  private moveToTop(node: IssueNode): void {
    const { data, repository } = this.host
    const last = data.tree.roots.at(-1)
    if (node.parent && last) this.move(node.issue.path, last.issue.path, 'after')
    else void this.run(() => repository.clearParent(this.noteOf(node)))
  }

  private async trash(ask: (host: TrashHost) => Promise<void>): Promise<void> {
    const { plugin, repository, reload, editor } = this.host
    // What was just written in the card goes to the trash with its note, and comes back with it.
    await editor()?.settled()
    await ask({ app: plugin.app, repository, taskFolder: peekTaskFolder(plugin.pathManager) ?? '', onChanged: reload })
  }

  private noteOf({ issue }: IssueNode): IssueNote {
    return this.host.data.notes.get(issue.path) as IssueNote
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    try {
      await work()
    } catch (error) {
      sayRefused(error)
    }
    this.host.reload()
  }
}
