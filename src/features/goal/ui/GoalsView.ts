import { ChangedElsewhereError, changedElsewhereText, settleEdit } from '@/utils/changedElsewhere'
import { GoalBoundaryError } from '../proposal/AiProposalApplier'
import { dropUnsavedText, keepUnsavedText, unsavedText } from '@/ui/components/unsavedText'
import { chatScreenChanged, type ChatScope } from '@/features/ai-task/chat/chatScreen'
import { viewIconId } from '@/ui/viewIcons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { ItemView, Menu, Notice, TFile, setIcon, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOALS, type TaskChutePluginLike } from '@/types'
import { getGoalFolderPath, goalName, isGoalFeatureEnabled } from '../GoalConfig'
import { GoalNameTakenError, GoalRepository, type GoalNote } from '../GoalRepository'
import { buildGoalTree, formatDue, type GoalTreeNode} from '../GoalTreeModel'
import { readGoalTreeInputs } from '../GoalTreeData'
import { planGoalMove, type GoalDropPosition } from '../GoalTreeMove'
import { readGoalSections, writeGoalSection, type GoalSectionKey } from '../GoalNoteSections'
import { goalTemplateHeadings, openCreateGoal, openGoalTree } from '../registerGoalCommands'
import { aiPickerWithin, deferPickerRedraw, pickAiLaunch } from './AiLaunchPicker'
import { capturePickedReferences } from '../pickedReferences'
import { notifyPickChanged } from '../pickedLaunchSupport'
import { startGoalSession } from '../goalSession'
import { GoalSectionEdits } from './GoalSectionEdits'
import { renderGoalDetail } from './GoalDetailPanel'
import { goalNoteCandidates } from '@/ui/task/aiTaskLinkCandidates'
import { GoalTreePointerDrag } from './GoalTreePointerDrag'
import { confirmAndDeleteGoal } from './deleteGoal'
import { createDragGrip } from './dragGrip'


interface GoalsViewState {
  goal?: string
}

/**
 * The goal screen (LEV-504, ☰ → 🎯 Goals): the goals themselves, apart from
 * the tree of their projects and tasks, after 飯塚さん's prototype. On the
 * left every goal as a card in a tree that opens and closes, and that a drag
 * rearranges (as in the tree: beside a goal, or inside it); on the right the
 * chosen one's name, parent, due date, purpose, success line and notes,
 * saved to its note as they are changed. The two scroll apart; on a narrow
 * screen one shows at a time. "Brainstorm with AI" opens the session in a
 * terminal under the screen.
 */
export class GoalsView extends ItemView {
  private selectedPath: string | null = null
  private refreshTimer = 0
  /** A redraw waits while a field is being typed in, and runs when it is left. */
  private refreshPending = false
  /** Keep a confirmed pick attached to this detail until its own saves complete. */
  private awaitingDetailSave = false
  private renderToken = 0
  /** The goal shown on the right when the screen was last drawn. */
  private drawnPath: string | null = null
  private bodyEl: HTMLElement | null = null
  private detailEl: HTMLElement | null = null
  private readonly disposers = new Set<() => void>()
  private closed = false
  /** Goals closed in the list; every goal starts open. */
  private readonly collapsed = new Set<string>()
  /** On a narrow screen: the chosen goal instead of the list. */
  private showingDetail = false
  /** Where the list was scrolled to, kept while a phone shows a goal in its place. */
  private listScrollTop = 0
  private tree: GoalTreeNode[] = []
  /** A drop was made: no other until the list is drawn again from the notes. */
  private moving = false
  /** A drop is being written: no other until it is done, whatever redraws meanwhile. */
  private saving = false
  private readonly drag = new GoalTreePointerDrag({
    canDrop: (source, target, position) => !this.moving && !this.saving && planGoalMove(this.tree, source, target, position) !== null,
    onDrop: (source, target, position) => void this.moveGoal(source, target, position),
    selectors: {
      row: '.goals-view__item',
      item: '.goals-view__node',
      scroller: '.goals-view__list',
      clip: '.goals-view__list',
    },
  })

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: TaskChutePluginLike,
  ) {
    super(leaf)
  }

  getViewType(): string {
    return VIEW_TYPE_GOALS
  }

  getDisplayText(): string {
    return t('goals.screen.title', 'Goals')
  }

  getIcon(): string {
    return viewIconId('goals')
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), goal: this.selectedPath ?? undefined }
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const goal = (state as GoalsViewState | null)?.goal
    if (typeof goal === 'string') this.select(goal)
    await super.setState(state, result)
  }

  /** Shows `path` on the right (the tree's "Goal details" comes here). */
  select(path: string): void {
    this.selectedPath = path
    this.showingDetail = true
    this.revealInList(path)
    this.refresh(true)
  }

  /** Opens the goals above `path` in the list, so it shows. */
  private revealInList(path: string): void {
    const folder = getGoalFolderPath(this.plugin.settings)
    if (!folder) return
    const goals = new GoalRepository(this.app, folder).list()
    const byPath = new Map(goals.map((goal) => [goal.file.path, goal]))
    const seen = new Set<string>()
    let parent = byPath.get(path)?.parent ?? null
    while (parent && !seen.has(parent.path)) {
      seen.add(parent.path)
      this.collapsed.delete(parent.path)
      parent = byPath.get(parent.path)?.parent ?? null
    }
  }

  async onOpen(): Promise<void> {
    this.closed = false
    this.containerEl.addClass('goals-view')
    this.contentEl.empty()
    this.bodyEl = this.contentEl.createDiv({ cls: 'goals-view__main' })
    const schedule = () => this.scheduleRefresh()
    this.registerEvent(this.app.metadataCache.on('changed', schedule))
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (oldPath === this.selectedPath) this.selectedPath = file.path
        schedule()
      }),
    )
    this.registerEvent(this.app.vault.on('delete', schedule))
    this.registerDomEvent(this.contentEl, 'focusout', (event) => {
      const next = event.relatedTarget as Node | null
      if (!this.refreshPending || (next !== null && this.detailEl?.contains(next))) return
      if (next === null || !this.contentEl.contains(next)) {
        this.refresh()
        return
      }
      // Focus went to a goal or a button on the screen: redraw after its click
      // lands, or the row or button would be gone before it is clicked.
      const doc = this.contentEl.doc
      const later = () => {
        doc.removeEventListener('pointerup', later)
        doc.removeEventListener('keyup', later)
        window.setTimeout(() => {
          if (this.refreshPending && !this.closed) this.refresh()
        }, 0)
      }
      doc.addEventListener('pointerup', later)
      doc.addEventListener('keyup', later)
    })
    this.refresh()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    this.closed = true
    aiPickerWithin(this.contentEl)?.()
    window.clearTimeout(this.refreshTimer)
    this.drag.cancel()
    for (const dispose of [...this.disposers]) dispose()
    this.disposers.clear()
    this.containerEl.empty()
    await Promise.resolve()
  }

  /** The chats about the goal shown. */
  chatScope(): ChatScope {
    const goal = this.drawnPath === null ? null : this.app.vault.getFileByPath(this.drawnPath)
    return {
      title: goal ? `🎯 ${goalName(goal.basename)}` : this.getDisplayText(),
      has: ({ goal }) => goal !== undefined && goal === this.drawnPath,
    }
  }

  /** Called when the goal setting changes (viewNotifications). */
  onGoalFeatureSettingsChanged(): void {
    this.scheduleRefresh()
  }

  private scheduleRefresh(): void {
    window.clearTimeout(this.refreshTimer)
    this.refreshTimer = window.setTimeout(() => this.refresh(), 250)
  }

  /** Redraws the screen; `force` even while a field is being typed in (another goal was chosen). */
  private refresh(force = false): void {
    const root = this.bodyEl
    if (!root) return
    const active = this.containerEl.doc.activeElement
    if (!force && deferPickerRedraw(root, () => {
      if (this.closed || !root.isConnected) return
      if (root.contains(root.ownerDocument.activeElement) && root.ownerDocument.activeElement?.classList.contains('goals-view__brainstorm')) {
        this.refresh()
      } else this.scheduleRefresh()
    })) return
    if (!force && this.awaitingDetailSave) {
      this.refreshPending = true
      return
    }
    if (!force && active?.instanceOf(Node) && this.detailEl?.contains(active)
      && !active.classList.contains('goals-view__brainstorm')) {
      this.refreshPending = true
      return
    }
    this.refreshPending = false
    const token = ++this.renderToken
    // Opening a goal or a drop redraws the screen: each pane keeps its place, and the list its focus.
    // On a phone the list is hidden while a goal is shown, and reads 0: keep where it was.
    const shownList = root.querySelector<HTMLElement>('.goals-view__list')
    if (shownList && shownList.getClientRects().length > 0) this.listScrollTop = shownList.scrollTop
    const listScroll = this.listScrollTop
    const detailScroll = root.querySelector('.goals-view__detail')?.scrollTop ?? 0
    const focused = active?.instanceOf(HTMLElement) ? active : null
    const focusBrainstorm = focused?.classList.contains('goals-view__brainstorm') && root.contains(focused) ? this.drawnPath : null
    const focusedRow = focused?.closest<HTMLElement>('.goals-view__list .goals-view__item')
    const focus = focusedRow
      ? { path: focusedRow.dataset.goalPath ?? '', toggle: focused?.hasClass('goals-view__toggle') ?? false }
      : null
    root.empty()
    this.detailEl = null
    const settings = this.plugin.settings
    const folder = getGoalFolderPath(settings)
    this.renderHeader(root, isGoalFeatureEnabled(settings) && folder !== null)
    if (!isGoalFeatureEnabled(settings) || !folder) {
      root.createDiv({
        cls: 'goals-view__message',
        text: !isGoalFeatureEnabled(settings)
          ? t('goals.tree.disabled', 'Turn on the goal feature in the settings to see your goals.')
          : t('goals.notices.folderUnset', 'Choose a folder for goal notes in the settings first.'),
      })
      return
    }
    const repository = new GoalRepository(this.app, folder)
    const goals = repository.list()
    if (goals.length === 0) {
      root.createDiv({ cls: 'goals-view__message', text: t('goals.tree.empty', 'No goals yet.') })
      return
    }
    const inputs = readGoalTreeInputs(
      this.app,
      this.plugin.pathManager,
      folder,
      new Date(),
      this.plugin.settings.projectTitlePrefix ?? '',
    )
    this.drag.cancel()
    this.tree = buildGoalTree(inputs)
    this.moving = false
    const selected = goals.find((goal) => goal.file.path === this.selectedPath) ?? goals[0]
    this.selectedPath = selected.file.path
    const body = root.createDiv({ cls: `goals-view__body${this.showingDetail ? ' is-showing-detail' : ''}` })
    const list = body.createDiv({ cls: 'goals-view__list' })
    this.renderList(list, goals, selected)
    list.scrollTop = listScroll
    if (focus) {
      const row = list.querySelector<HTMLElement>(`.goals-view__item[data-goal-path="${CSS.escape(focus.path)}"]`)
      ;((focus.toggle ? row?.querySelector<HTMLElement>('.goals-view__toggle') : null) ?? row)?.focus({ preventScroll: true })
    }
    const detail = body.createDiv({ cls: 'goals-view__detail' })
    this.detailEl = detail
    // The same goal keeps its place on the right; another starts at its top.
    const keepDetail = selected.file.path === this.drawnPath ? detailScroll : 0
    if (this.drawnPath !== selected.file.path) {
      this.drawnPath = selected.file.path
      chatScreenChanged(this.app)
    }
    void this.renderDetail(detail, repository, goals, selected, token).then(() => {
      if (token !== this.renderToken || this.closed) return
      detail.scrollTop = keepDetail
      if (focusBrainstorm === selected.file.path && root.ownerDocument.activeElement === root.ownerDocument.body) {
        detail.querySelector<HTMLElement>('.goals-view__brainstorm')?.focus({ preventScroll: true })
      }
    })
  }

  private renderHeader(root: HTMLElement, canCreate: boolean): void {
    const header = root.createDiv({ cls: `goals-view__header${this.showingDetail ? ' is-showing-detail' : ''}` })
    const heading = header.createDiv({ cls: 'taskchute-screen-heading' })
    createScreenMenuButton(heading, this.plugin, 'goals')
    heading.createEl('h2', { cls: 'goals-view__title', text: t('goals.screen.title', 'Goals') })
    if (!canCreate) return
    const actions = header.createDiv({ cls: 'goals-view__actions' })
    const create = actions.createEl('button', {
      cls: 'mod-cta goals-view__create',
      attr: { type: 'button' },
      text: t('goals.screen.create', 'Create goal'),
    })
    create.addEventListener('click', (event) => {
      event.preventDefault()
      openCreateGoal(this.plugin, (file) => this.select(file.path))
    })
  }

  private renderList(list: HTMLElement, goals: readonly GoalNote[], selected: GoalNote): void {
    list.createDiv({
      cls: 'goals-view__list-head',
      text: t('goals.screen.count', '{count} goals', { count: goals.length }),
    })
    const byPath = new Map(goals.map((goal) => [goal.file.path, goal]))
    const tree = list.createDiv({ cls: 'goals-view__tree', attr: { role: 'tree' } })
    const today = new Date()
    const renderNode = (parent: HTMLElement, node: GoalTreeNode, depth: number): void => {
      const goal = byPath.get(node.goal.path)
      if (!goal) return
      const path = goal.file.path
      const isSelected = goal.file === selected.file
      const hasChildren = node.children.length > 0
      const open = hasChildren && !this.collapsed.has(path)
      const item = parent.createDiv({ cls: 'goals-view__node' })
      const row = item.createDiv({
        cls: `goals-view__item${isSelected ? ' is-selected' : ''}`,
        attr: {
          role: 'treeitem',
          tabindex: '0',
          'aria-level': String(depth + 1),
          'aria-selected': String(isSelected),
          ...(hasChildren ? { 'aria-expanded': String(open) } : {}),
          'data-goal-path': path,
        },
      })
      row.style.setProperty('--goals-view-depth', String(depth))
      if (hasChildren) {
        const toggle = row.createEl('button', {
          cls: 'clickable-icon goals-view__toggle',
          attr: {
            type: 'button',
            'aria-label': open ? t('goals.tree.collapse', 'Collapse') : t('goals.tree.expand', 'Expand'),
          },
        })
        setIcon(toggle, open ? 'chevron-down' : 'chevron-right')
        toggle.addEventListener('click', (event) => {
          event.stopPropagation()
          if (open) this.collapsed.add(path)
          else this.collapsed.delete(path)
          this.refresh(true)
        })
      } else {
        row.createSpan({ cls: 'goals-view__toggle-space' })
      }
      // Dragged by its grip, as every row in the plugin (createDragGrip).
      const grip = createDragGrip(row, t('goals.tree.dragHandle', 'Drag to reorder, or onto a goal to move under it'))
      grip.addClass('goals-view__grip')
      const main = row.createDiv({ cls: 'goals-view__item-main' })
      main.createDiv({ cls: 'goals-view__item-name', text: `🎯 ${goal.name}` })
      if (goal.due) {
        main.createDiv({ cls: 'goals-view__item-meta' }).createSpan({
          cls: 'goals-view__chip',
          text: t('goals.tree.due', 'Due {date}', { date: formatDue(goal.due, today) }),
        })
      }
      const choose = () => {
        this.showingDetail = true
        if (path !== this.selectedPath) this.select(path)
        else this.refresh(true)
      }
      row.addEventListener('click', choose)
      row.addEventListener('keydown', (event) => {
        if (event.target !== row) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          choose()
        } else if (hasChildren && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
          event.preventDefault()
          if (event.key === 'ArrowLeft') this.collapsed.add(path)
          else this.collapsed.delete(path)
          this.refresh(true)
        }
      })
      // ⋯ and right-click: the same menu as the details' ⋯ (open the note, delete).
      const moreLabel = t('goals.tree.moreButton', 'More for "{name}"', { name: goal.name })
      const more = row.createEl('button', {
        cls: 'clickable-icon goals-view__item-more',
        attr: { type: 'button', 'aria-label': moreLabel, title: moreLabel, 'aria-haspopup': 'menu' },
      })
      setIcon(more, 'more-horizontal')
      more.addEventListener('click', (event) => {
        event.stopPropagation()
        const rect = more.getBoundingClientRect()
        this.goalMenu(path).showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, more.doc)
      })
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        this.goalMenu(path).showAtMouseEvent(event)
      })
      this.drag.attach(row, path, grip)
      if (!open) return
      const children = item.createDiv({ cls: 'goals-view__children', attr: { role: 'group' } })
      for (const child of node.children) renderNode(children, child, depth + 1)
    }
    for (const node of this.tree) renderNode(tree, node, 0)
  }

  /** A goal's menu in the list, as the details' ⋯: open the note, delete. */
  private goalMenu(path: string): Menu {
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('goals.screen.openNote', 'Open the note'))
        .setIcon('file-text')
        .onClick(() => {
          const file = this.app.vault.getAbstractFileByPath(path)
          if (file instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(file)
        }),
    )
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => void this.deleteGoal(path)),
    )
    return menu
  }

  /** Deletes a goal after asking, as the tree does; the screen then shows another goal. */
  private async deleteGoal(path: string): Promise<void> {
    const folder = getGoalFolderPath(this.plugin.settings)
    if (!folder) return
    const deleted = await confirmAndDeleteGoal(this.app, { folder, tree: this.tree, path })
    if (!deleted) return
    if (path === this.selectedPath) {
      this.selectedPath = null
      this.showingDetail = false
    }
    // Forced: the focus may still be on the details' delete button, which holds an ordinary redraw back.
    this.refresh(true)
  }

  /** Saves a drop in the list: the goal's parent and its place among its new siblings. */
  private async moveGoal(sourcePath: string, targetPath: string, position: GoalDropPosition): Promise<void> {
    const folder = getGoalFolderPath(this.plugin.settings)
    const plan = planGoalMove(this.tree, sourcePath, targetPath, position)
    if (this.moving || this.saving || !folder || !plan) return
    const fileAt = (path: string) => {
      const file = this.app.vault.getAbstractFileByPath(path)
      return file instanceof TFile ? file : null
    }
    const goal = fileAt(sourcePath)
    const parent = plan.parentPath ? fileAt(plan.parentPath) : null
    const siblings = plan.siblingPaths.map(fileAt).filter((file): file is TFile => file !== null)
    if (!goal || (plan.parentPath && !parent)) return
    this.moving = true
    this.saving = true
    try {
      await new GoalRepository(this.app, folder).move(goal, parent, siblings)
      if (plan.parentPath) this.collapsed.delete(plan.parentPath)
    } catch (error) {
      console.warn('[Goals] Could not move the goal', error)
      new Notice(t('goals.tree.moveFailed', 'Could not move the goal.'))
    } finally {
      this.saving = false
    }
    this.scheduleRefresh()
  }

  private async renderDetail(
    detail: HTMLElement,
    repository: GoalRepository,
    goals: readonly GoalNote[],
    goal: GoalNote,
    token: number,
  ): Promise<void> {
    const file = goal.file
    let version = file.stat?.mtime
    let content: string
    try {
      content = await this.app.vault.cachedRead(file)
    } catch (error) {
      console.error('[Goals] Could not read the goal note', error)
      content = ''
    }
    // Another goal was chosen (or the screen redrawn) while the note was read.
    if (token !== this.renderToken) return
    let path = file.path
    let pendingPath: string | undefined
    const saves = new Set<Promise<void>>()
    const sections = readGoalSections(content)
    const edits = new Map<GoalSectionKey, GoalSectionEdits>()
    const sameGoal = () => token === this.renderToken && this.selectedPath === file.path
      && (file.path === path || file.path === pendingPath) && this.app.vault.getAbstractFileByPath(file.path) === file
    // Blur saves and a rename can still be in flight when the picker opens.
    // Only accept a new revision if it reflects the sections this editor saved.
    const saveDetail = (run: () => Promise<void>, describe?: (error: unknown) => string | null) => {
      const startedCurrent = version === file.stat?.mtime && sameGoal()
      const saving = this.save(async () => {
        await run()
        const written = file.stat?.mtime
        if (!startedCurrent || !sameGoal() || written === version) return
        // A failed verification must not undo the field after a successful save.
        const verified = await this.app.vault.cachedRead(file).catch(() => null)
        if (verified === null) return
        const actual = readGoalSections(verified)
        if (actual.purpose === sections.purpose && actual.successLine === sections.successLine && actual.notes === sections.notes) {
          version = written
        }
      }, describe).finally(() => { saves.delete(saving) })
      saves.add(saving)
      return saving
    }
    // In the list's order.
    const order = goalOrder(this.tree)
    renderGoalDetail(
      detail,
      {
        app: this.app,
        goal,
        sections,
        unsaved: (key) => {
          const draft = unsavedText(file, key)
          edits.set(key, GoalSectionEdits.open(file, key, draft?.shown ?? sections[key], saves))
          return draft?.text
        },
        parents: goalNoteCandidates(
          goals,
          repository
            .selectableParents(file, goals)
            .sort((a, b) => order.indexOf(a.file.path) - order.indexOf(b.file.path)),
        ),
      },
      {
        rename: (name) => {
          return saveDetail(async () => {
            if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) throw new Error('Goal changed')
            pendingPath = repository.planRename(file, name).path
            await repository.rename(file, name)
            if (file.path === pendingPath && sameGoal()) {
              path = file.path
              this.drawnPath = path
            }
          }, (error) =>
            error instanceof GoalNameTakenError
              ? t('goals.screen.nameTaken', 'A note named "{name}" already exists.', { name: error.goalName })
              : null,
          ).finally(() => {
            pendingPath = undefined
          })
        },
        setParent: (path) => {
          const parent = path ? this.app.vault.getAbstractFileByPath(path) : null
          return saveDetail(() => repository.setParent(file, parent instanceof TFile ? parent : null))
        },
        setDue: (due) => saveDetail(() => repository.setDue(file, due)),
        setSection: async (key, value) => {
          // A second panel shares the edit it displayed, never this panel's later edits.
          const prior = edits.get(key)!, before = prior.shown
          const field = new GoalSectionEdits(file, key, before)
          edits.set(key, field)
          const previous = unsavedText(file, key)
          const draft = { text: value, get shown() { return field.shown } }
          keepUnsavedText(file, key, draft)
          try {
            await saveDetail(() => field.run(async () => {
              if (prior.shown !== before) field.recordWrite(prior.shown)
              if (unsavedText(file, key) !== draft) return
              if (value.trim() === field.shown) {
                sections[key] = readGoalSections(await this.app.vault.cachedRead(file))[key]
                // Only advance the comparison if this panel will actually show the read.
                const area = detail.querySelector<HTMLTextAreaElement>(`[data-section="${key}"]`)
                if (token === this.renderToken && unsavedText(file, key) === draft && area?.value === value) field.shown = sections[key]
              } else {
                const written = await this.writeSection(file, key, value, field.shown)
                if (written !== undefined) {
                  field.recordWrite(written)
                  sections[key] = written
                }
              }
              if (unsavedText(file, key) === draft) dropUnsavedText(file, key)
            }), (error) => (error instanceof ChangedElsewhereError ? changedElsewhereText() : null))
          } catch (error) {
            if (!(error instanceof ChangedElsewhereError) && unsavedText(file, key) === draft) {
              // saveDetail already reported the failure. Keep the newest text on a retry.
              if (previous) throw Object.assign(new ChangedElsewhereError(), { cause: error })
              dropUnsavedText(file, key)
            }
            throw error
          }
          return sections[key]
        },
        showLatest: (key) => {
          dropUnsavedText(file, key)
          this.refresh(true)
        },
        brainstorm: (button) => {
          const folder = getGoalFolderPath(this.plugin.settings)
          const current = () => !this.closed && sameGoal() && (saves.size > 0 || file.stat?.mtime === version)
            && isGoalFeatureEnabled(this.plugin.settings) && getGoalFolderPath(this.plugin.settings) === folder
          if (!current()) {
            notifyPickChanged()
            this.scheduleRefresh()
            return
          }
          const referencesCurrent = capturePickedReferences(this.app, this.plugin.settings, 'goal', file)
          void pickAiLaunch(button, this.plugin, 'goal', true, { current }).then(async choice => {
            if (!choice) return
            if (saves.size) {
              this.awaitingDetailSave = true
              try {
                await Promise.all(saves)
              } catch {
                return // The field already reported the failed save.
              } finally {
                this.awaitingDetailSave = false
                if (this.refreshPending && !this.closed) this.scheduleRefresh()
              }
            }
            if (current() && !saves.size && referencesCurrent()) {
              void startGoalSession(this.plugin, file, 'brainstorm', { hostView: VIEW_TYPE_GOALS, choice: { ...choice, referencesCurrent } })
            } else if (!this.closed && sameGoal()) {
              notifyPickChanged()
              this.scheduleRefresh()
            }
          })
        },
        openNote: () => void this.app.workspace.getLeaf('tab').openFile(file),
        remove: () => void this.deleteGoal(file.path),
        openInTree: () => void openGoalTree(this.plugin, file.path),
        back: () => {
          this.showingDetail = false
          this.refresh(true)
        },
      },
    )
  }

  /** Resolves to the section as the note has it now. Throws when it is no longer the `shown` one. */
  private async writeSection(file: TFile, key: GoalSectionKey, value: string, shown: string): Promise<string | undefined> {
    const heading = goalTemplateHeadings()[key]
    const draft = unsavedText(file, key)
    let written: string | undefined
    await this.app.vault.process(file, (content) => {
      if (this.app.vault.getAbstractFileByPath(file.path) !== file) throw new Error('Goal changed')
      if (unsavedText(file, key) !== draft) return content
      const next = writeGoalSection(content, key, settleEdit({ shown, entered: value.trim(), now: readGoalSections(content)[key] }), heading)
      written = readGoalSections(next)[key]
      return next
    })
    return written
  }

  /** Runs a save; on failure says so (with `describe`'s words when it has some) and rejects. */
  private async save(run: () => Promise<void>, describe?: (error: unknown) => string | null): Promise<void> {
    try {
      await run()
    } catch (error) {
      if (!(error instanceof ChangedElsewhereError)) console.error('[Goals] Could not save the goal', error)
      if (error instanceof GoalBoundaryError) {
        new Notice(t('goals.notices.unsafeSection', undefined, {
          openNote: t('goals.screen.openNote'), discard: t('common.showLatest'),
        }), 15000)
      } else {
        new Notice(describe?.(error) ?? t('goals.notices.editFailed', 'Could not save the goal.'))
      }
      throw error
    }
  }
}

/** The goals' paths in the tree's order (each goal, then the goals under it). */
function goalOrder(roots: readonly GoalTreeNode[]): string[] {
  const order: string[] = []
  const visit = (node: GoalTreeNode) => {
    order.push(node.goal.path)
    node.children.forEach(visit)
  }
  roots.forEach(visit)
  return order
}
