import { ItemView, TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_ISSUES, type TaskChutePluginLike } from '@/types'
import { createDragGrip } from '@/features/goal/ui/dragGrip'
import { GoalTreePointerDrag } from '@/features/goal/ui/GoalTreePointerDrag'
import { createAddRowButton } from '@/ui/components/rowButtons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { viewIconId } from '@/ui/viewIcons'
import { openCreateIssue } from '../createIssue'
import { getIssueFolderPath, isIssueFeatureEnabled, type IssueType } from '../IssueConfig'
import { issueTitle } from '../IssueFileName'
import { isGone, rememberCopies } from '../IssueMovedNote'
import { IssueRepository } from '../IssueRepository'
import { readIssueScreen, type IssueScreenData } from '../IssueScreenData'
import { readIssueFilter, type IssueScreenFilter } from '../IssueScreenFilter'
import { filterIssueTree } from '../IssueTreeFilter'
import { ancestors, type IssueNode } from '../IssueTreeModel'
import { renderAddRow, type AddingIssue } from './AddIssueRow'
import { markGone, renderDraftTexts, renderGoneNote, renderUnsavedLine, renderUnsavedNote, renderUnsavedTexts } from './GoneNote'
import { IssueActions } from './IssueActions'
import { renderIssueCard, renderUnreadCard } from './IssueCard'
import { IssueCardEditor } from './IssueCardEditor'
import type { CardField } from './IssueCardFields'
import { draftsIn, type IssueDrafts } from './issueDrafts'
import { renderIssueFilter } from './IssueFilterBar'
import { newNoteOf, sayRefused } from './issueLabels'
import { issueAddMenu } from './issueMenus'
import { renderIssueTree } from './IssueTreeList'
import { followMovedDrafts } from './movedDrafts'
import { lostHypotheses } from './trashIssues'

/** Obsidian tells of a change more than once; the screen is drawn again after the last of them. */
const REDRAW_MS = 250

/** One reading of the folder, and what can be done with the notes in it. */
interface Shown {
  data: IssueScreenData
  repository: IssueRepository
  actions: IssueActions
}

/**
 * The issue screen (LEV-757, ☰ → ❓ Issues): issues and the hypotheses under
 * them on the left, and the card of the chosen one on the right. On a narrow
 * screen one shows at a time.
 */
export class IssuesView extends ItemView {
  private barEl: HTMLElement | null = null
  private bodyEl: HTMLElement | null = null
  private listEl: HTMLElement | null = null
  private cardEl: HTMLElement | null = null
  /** Null while issues are off or have no folder. */
  private shown: Shown | null = null
  private visible: ReadonlySet<string> = new Set()
  private selected: TFile | null = null
  /** The chosen note of a screen that is opened again, until its file is known. */
  private selectedPath: string | null = null
  /** Closed ones; every issue starts open. */
  private readonly collapsed = new Set<TFile>()
  /** Made here, so they stay in sight until the filter is changed. */
  private readonly kept = new Set<TFile>()
  private isFilterOpen = false
  private adding: AddingIssue | null = null
  /** How many are being made: an empty row is no mistake then. */
  private sending = 0
  /** Titles that could not be added, for the row to have back. */
  private returned: string[] = []
  private editor: IssueCardEditor | null = null
  /** How far the list is scrolled: one that is not shown, on a narrow screen, does not know. */
  private listTop = 0
  private redrawTimer = 0
  /** Only the last card asked for is drawn. */
  private cardTurn = 0
  /** The card waits for the field that is written in to be left. */
  private isCardWaiting = false
  private readonly drag = new GoalTreePointerDrag({
    canDrop: (path, target, position) => this.shown?.actions.canMove(path, target, position) ?? false,
    onDrop: (path, target, position) => this.shown?.actions.move(path, target, position),
    selectors: { row: '.issue-row', scroller: '.issues-view__list', clip: '.issues-view__list' },
  })

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: TaskChutePluginLike,
  ) {
    super(leaf)
  }

  getViewType(): string {
    return VIEW_TYPE_ISSUES
  }

  getDisplayText(): string {
    return t('issues.screen.title', 'Issues')
  }

  getIcon(): string {
    return viewIconId('issues')
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), issue: this.selected?.path ?? this.selectedPath ?? undefined }
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const issue = (state as { issue?: unknown } | null)?.issue
    if (typeof issue === 'string') this.showIssue(issue)
    await super.setState(state, result)
  }

  async onOpen(): Promise<void> {
    this.containerEl.addClass('issues-view')
    this.contentEl.empty()
    this.bodyEl = this.contentEl.createDiv({ cls: 'issues-view__main' }).createDiv({ cls: 'issues-view__body' })
    const left = this.bodyEl.createDiv({ cls: 'issues-view__left' })
    this.barEl = left.createDiv({ cls: 'goal-tree-view__header issues-view__bar' })
    this.listEl = left.createDiv({ cls: 'goal-tree-view__tree issues-view__list' })
    this.cardEl = this.bodyEl.createDiv({ cls: 'issues-view__card' })
    this.drafts.screens.add(this)
    const later = () => this.redrawLater()
    this.registerEvent(this.app.metadataCache.on('changed', later))
    this.registerEvent(this.app.vault.on('rename', later))
    this.registerEvent(this.app.vault.on('delete', later))
    this.registerDomEvent(this.listEl, 'scroll', () => {
      if (this.listEl?.clientHeight) this.listTop = this.listEl.scrollTop
    })
    this.registerDomEvent(this.cardEl, 'focusout', (event) => {
      const next = event.relatedTarget as Node | null
      if (this.isCardWaiting && !(next && this.cardEl?.contains(next))) this.redrawLater()
    })
    this.registerDomEvent(this.containerEl.doc, 'click', () => this.openFilter(false))
    this.registerDomEvent(this.containerEl.doc, 'keydown', (event) => {
      if (event.key === 'Escape') this.openFilter(false)
    })
    this.redraw()
    // For the copies that are there already.
    this.redrawLater()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.redrawTimer)
    this.cardTurn += 1
    this.drag.cancel()
    this.saveCard()
    this.useEditor(null)
    this.drafts.screens.delete(this)
    this.shown = null
    this.barEl = this.bodyEl = this.listEl = this.cardEl = null
    this.contentEl.empty()
    await Promise.resolve()
  }

  /** Issues were turned on or off, or have another folder. */
  onIssueSettingsChanged(): void {
    this.redrawLater()
  }

  /** Shows the card of the note at `path`, once there is one. */
  showIssue(path: string): void {
    this.selectedPath = path
    this.selected = null
    this.redraw()
  }

  private redrawLater(): void {
    // A write can end after the screen was closed.
    if (!this.bodyEl) return
    window.clearTimeout(this.redrawTimer)
    this.redrawTimer = window.setTimeout(() => {
      const folder = getIssueFolderPath(this.plugin.settings)
      // Not before the wait: a note that is being renamed is there under both names for a moment.
      if (folder) rememberCopies(this.app, folder)
      this.redraw()
    }, REDRAW_MS)
  }

  /** At once. One that waits still comes: it looks for copies too. */
  private redraw(): void {
    if (!this.bodyEl) return
    this.shown = this.read()
    this.followMoved()
    this.findSelected()
    this.draw()
    void this.drawCard()
  }

  private read(): Shown | null {
    const { settings } = this.plugin
    const folder = isIssueFeatureEnabled(settings) ? getIssueFolderPath(settings) : null
    if (!folder) return null
    const repository = new IssueRepository(this.app, folder)
    const data = readIssueScreen(this.plugin, folder, repository)
    const actions = new IssueActions({
      plugin: this.plugin,
      repository,
      data,
      isVisible: (node) => this.visible.has(node.issue.path),
      editor: () => this.editor,
      select: (node) => this.select(node),
      expand: ({ issue }) => this.collapsed.delete(issue.file),
      reload: () => this.redrawLater(),
    })
    return { data, repository, actions }
  }

  /** A note that got a new file when another app renamed it is the same one: for the open card, for what was typed, and for what is added under it. */
  private followMoved(): void {
    const { shown, adding } = this
    if (!shown) return
    followMovedDrafts(shown.repository, this.sayFailed)
    // Another screen may have been first.
    if (this.selected) this.selected = this.drafts.now(this.selected)
    const under = adding?.parent && shown.repository.findMoved(adding.parent)
    if (adding?.parent && under) adding.parent = { ...adding.parent, file: under }
  }

  /** The list leads to the text from then on. */
  private readonly sayFailed = (error: unknown): void => {
    sayRefused(error)
    // Not at once: the row that is being pressed would be gone before the click.
    this.redrawLater()
  }

  private get drafts(): IssueDrafts {
    return draftsIn(this.app.vault)
  }

  private isGone(file: TFile): boolean {
    return isGone(this.app, file)
  }

  /** A note that is gone, or is in no issue folder any more, has no card, unless it has a text that is not saved. */
  private findSelected(): void {
    const { selected } = this
    if (selected && this.isGone(selected) && this.drafts.of(selected).size > 0) return
    const path = selected?.path ?? this.selectedPath
    const node = path === null ? undefined : this.shown?.data.tree.byPath.get(path)
    if (!node && selected && this.drafts.hasProblem(selected)) return
    // Before the folder is read there is nothing to find it in.
    if (node && this.selectedPath !== null) {
      this.selectedPath = null
      this.expandAbove(node)
    }
    this.selected = node?.issue.file ?? null
  }

  private select(node: IssueNode | null): void {
    this.selectFile(node?.issue.file ?? null)
  }

  private selectFile(file: TFile | null): void {
    this.selected = file
    this.selectedPath = null
    const node = file && !this.isGone(file) && this.shown?.data.tree.byPath.get(file.path)
    if (node) this.expandAbove(node)
    this.drawList()
    void this.drawCard()
  }

  /** Its row may be under a closed one. */
  private expandAbove(node: IssueNode): void {
    for (const { issue } of ancestors(node).slice(1)) this.collapsed.delete(issue.file)
  }

  private filter(): IssueScreenFilter {
    return readIssueFilter(this.plugin.settings.issueTreeFilter)
  }

  /** Saved in the settings, so every screen opens with it. */
  private setFilter(filter: IssueScreenFilter): void {
    this.plugin.settings.issueTreeFilter = filter
    this.kept.clear()
    this.draw()
    this.plugin.saveSettings().catch((error) => console.warn('[Issues] Could not save the filter', error))
  }

  private openFilter(isOpen: boolean): void {
    if (this.isFilterOpen === isOpen) return
    this.isFilterOpen = isOpen
    this.drawBar()
  }

  private draw(): void {
    this.visible = this.findVisible()
    this.drawBar()
    this.drawList()
  }

  private findVisible(): ReadonlySet<string> {
    if (!this.shown) return new Set()
    const { tree, goalOf } = this.shown.data
    const visible = new Set(filterIssueTree(tree, this.filter(), goalOf).visible)
    for (const file of this.kept) {
      const node = tree.byPath.get(file.path)
      if (node) ancestors(node).forEach(({ issue }) => visible.add(issue.path))
    }
    return visible
  }

  private drawBar(): void {
    const bar = this.barEl
    if (!bar) return
    const active = bar.doc.activeElement
    const value = active && bar.contains(active) ? active.getAttribute('data-value') : null
    bar.empty()
    const heading = bar.createDiv({ cls: 'taskchute-screen-heading' })
    createScreenMenuButton(heading, this.plugin, 'issues')
    heading.createEl('h2', { text: t('issues.screen.title', 'Issues') })
    if (!this.shown) return
    const { data, actions } = this.shown
    const right = bar.createDiv({ cls: 'goal-tree-view__actions' })
    if (data.tree.byPath.size > 0) {
      const lost = lostHypotheses(data.tree.byPath.values())
      renderIssueFilter(right, {
        filter: this.filter(),
        hidden: data.tree.byPath.size - this.visible.size,
        isOpen: this.isFilterOpen,
        onChange: (filter) => this.setFilter(filter),
        onOpen: (isOpen) => this.openFilter(isOpen),
        lost: {
          count: lost.length,
          trash: () => {
            this.openFilter(false)
            actions.trashLost(lost)
          },
        },
      })
    }
    const create = right.createEl('button', {
      cls: 'mod-cta goal-tree-view__create',
      attr: { type: 'button' },
      text: t('issues.screen.create', 'Create issue'),
    })
    create.addEventListener('click', () =>
      openCreateIssue(this.plugin, (file) => {
        this.kept.add(file)
        this.showIssue(file.path)
      }),
    )
    if (value) bar.querySelector<HTMLElement>(`[data-value="${value}"]`)?.focus({ preventScroll: true })
  }

  private drawList(): void {
    const list = this.listEl
    // Taking the row away in the middle of a conversion would lose the words.
    if (!list || this.adding?.isConverting) return
    this.drag.cancel()
    const focusAgain = this.focusedPart(list)
    list.empty()
    for (const file of this.unsavedOutOfSight()) renderUnsavedLine(list, issueTitle(file.basename), () => this.selectFile(file))
    if (this.shown) this.drawTree(list, this.shown)
    else {
      const text = isIssueFeatureEnabled(this.plugin.settings)
        ? t('issues.screen.folderUnset', 'Choose a folder for issues in the settings first.')
        : t('issues.screen.disabled', 'Turn on issues in the settings to use this screen.')
      list.createDiv({ cls: 'goal-tree-view__message', text })
    }
    list.scrollTop = this.listTop
    focusAgain?.()
  }

  /** The notes with a text that is not saved, and is not on the card side: a note that is gone is there with every card. */
  private unsavedOutOfSight(): TFile[] {
    return this.drafts
      .files()
      .filter((file) => file !== this.selected && (this.isGone(file) ? this.selected === null : this.drafts.hasProblem(file)))
  }

  private drawTree(list: HTMLElement, { data, repository, actions }: Shown): void {
    const { tree } = data
    const placements = repository.listPlacements()
    if (placements.length > 0) {
      const found = list.createDiv({ cls: 'issues-view__place' })
      found.createSpan({ text: t('issues.place.found', 'Not under their issues yet: {count}', { count: placements.length }) })
      const button = found.createEl('button', { attr: { type: 'button' }, text: t('issues.place.button', 'Put them there') })
      button.addEventListener('click', () => actions.place(placements))
    }
    if (tree.roots.length === 0) {
      const message = list.createDiv({ cls: 'goal-tree-view__message' })
      message.createDiv({ text: t('issues.screen.empty', 'No issues yet.') })
      message.createDiv({
        cls: 'goal-tree-view__hint',
        text: t('issues.screen.emptyHint', 'Start with something you want to find out. Then add what you will try under it.'),
      })
    } else {
      renderIssueTree(list, {
        roots: tree.roots,
        isVisible: ({ issue }) => this.visible.has(issue.path),
        isExpanded: ({ issue }) => !this.collapsed.has(issue.file),
        onToggle: (node) => this.toggle(node),
        selectedPath: this.selected && !this.isGone(this.selected) ? this.selected.path : null,
        data,
        showValues: this.filter().showValues,
        handlers: {
          select: (node) => this.select(node),
          addMenu: (node) => issueAddMenu(node, (type, parent) => this.startAdding(type, parent)),
          menu: (node) => actions.menu(node),
          attach: (row, { issue }) =>
            this.drag.attach(row, issue.path, createDragGrip(row, t('issues.screen.dragHandle', 'Drag to move, or onto an issue to put it under'))),
        },
      })
    }
    this.drawAddRow(list)
    if (this.adding?.parent !== null) {
      const add = createAddRowButton(list, t('issues.add.question', 'Add an issue'))
      add.addClass('issues-view__add')
      add.addEventListener('click', () => this.startAdding('question', null))
    }
  }

  private drawAddRow(list: HTMLElement): void {
    const { adding } = this
    if (!adding) return
    adding.text = [...this.returned, adding.text].filter((text) => text !== '').join(' ')
    this.returned = []
    // Under no row when the filter hides its issue, or it is gone: what was typed stays.
    const item = adding.parent && this.itemAt(list, adding.parent.file.path)
    renderAddRow(list, item, adding, {
      add: (title) => {
        this.followMoved()
        void this.add(adding, title)
      },
      cancel: () => {
        this.adding = null
        this.drawList()
      },
      onConverted: () => this.redrawLater(),
    })
  }

  private itemAt(list: HTMLElement, path: string): HTMLElement | null {
    const items = Array.from(list.querySelectorAll<HTMLElement>('.taskchute-tree__item'))
    return items.find((item) => item.dataset.treeId === path) ?? null
  }

  private startAdding(type: IssueType, under: IssueNode | null): void {
    const parent = (under && this.shown?.data.notes.get(under.issue.path)) ?? null
    if (under) this.collapsed.delete(under.issue.file)
    // What was typed into the row before moves along.
    this.adding = { type, parent, text: this.adding?.text ?? '', isConverting: false }
    this.drawList()
    this.listEl?.querySelector<HTMLElement>('.issue-add__input')?.focus()
  }

  private async add({ type, parent }: AddingIssue, title: string): Promise<void> {
    const repository = this.shown?.repository
    if (!repository || (title.trim() === '' && this.sending > 0)) return
    this.sending += 1
    try {
      this.kept.add(await repository.create({ ...newNoteOf(type), title, parent }))
    } catch (error) {
      this.returned.push(title)
      // Closed meanwhile: it opens again with the title.
      this.adding ??= { type, parent, text: '', isConverting: false }
      sayRefused(error)
    } finally {
      this.sending -= 1
    }
    this.redraw()
  }

  /** How to put the focus back on the same part of the list once its rows are new ones. */
  private focusedPart(list: HTMLElement): (() => void) | null {
    const active = list.doc.activeElement
    if (!active || !list.contains(active)) return null
    if (active.matches('.issue-add__input')) {
      const { selectionStart, selectionEnd, value } = active as HTMLInputElement
      return () => {
        const input = list.querySelector<HTMLInputElement>('.issue-add__input')
        input?.focus({ preventScroll: true })
        if (input?.value === value) input.setSelectionRange(selectionStart, selectionEnd)
      }
    }
    const path = active.closest<HTMLElement>('.taskchute-tree__item')?.dataset.treeId
    if (path === undefined) return null
    const part = ['.taskchute-tree__toggle', '.goal-tree__add-child', '.goal-tree__more'].find((each) => active.matches(each))
    return () =>
      this.itemAt(list, path)
        ?.querySelector<HTMLElement>(`:scope > .taskchute-tree__row ${part ?? '.issue-row__name'}`)
        ?.focus({ preventScroll: true })
  }

  private toggle({ issue }: IssueNode): void {
    if (!this.collapsed.delete(issue.file)) this.collapsed.add(issue.file)
    this.drawList()
  }

  private async drawCard(): Promise<void> {
    const { cardEl, bodyEl, shown, selected: file } = this
    const turn = ++this.cardTurn
    bodyEl?.toggleClass('is-showing-card', file !== null)
    if (!file && this.listEl) this.listEl.scrollTop = this.listTop
    this.isCardWaiting = false
    // A tap on an iPhone can change the card with the cursor still in a field.
    if (this.editor && this.editor.file !== file) this.saveCard()
    if (!cardEl || !file) {
      this.useEditor(null)
      cardEl?.empty()
      return
    }
    if (this.isGone(file)) {
      // Also while the text to copy is being marked.
      const isCopying = cardEl.doc.activeElement?.closest('.issue-gone [data-field]') ?? null
      this.isCardWaiting = isCopying !== null || (this.editor?.file === file && this.writtenField() !== null)
      if (this.isCardWaiting) {
        markGone(cardEl, true)
        this.editor?.refresh()
      } else {
        this.useEditor(null)
        cardEl.empty()
        this.drawGone(cardEl, () => this.select(null))
      }
      return
    }
    // By its file: one that was just renamed here has its old path in what was read.
    if (!shown || ![...shown.data.tree.byPath.values()].some(({ issue }) => issue.file === file)) {
      this.useEditor(null)
      cardEl.empty()
      this.drawGone(cardEl)
      renderUnsavedNote(cardEl, issueTitle(file.basename), this.drafts.of(file), {
        close: () => this.select(null),
        discard: () => {
          this.drafts.clear(file)
          this.select(null)
        },
      })
      return
    }
    const card = await this.readCard(shown.repository, file)
    const node = shown.data.tree.byPath.get(file.path)
    if (turn !== this.cardTurn || !node) return
    if (!card) {
      // One that is open already stays as it is; another note's would take what is typed.
      if (this.editor?.file === file) return
      this.useEditor(null)
      cardEl.empty()
      this.drawGone(cardEl)
      renderDraftTexts(renderUnreadCard(cardEl, node, () => this.select(null)), this.drafts.of(file))
      return
    }

    const isSame = this.editor?.file === file
    const active = cardEl.doc.activeElement
    const focused = isSame && active && cardEl.contains(active) ? active : null
    if (focused?.matches('input, textarea')) {
      this.isCardWaiting = true
      markGone(cardEl, false)
      return
    }
    const status = focused?.getAttribute('data-status')
    const { scrollTop } = cardEl
    const editor: IssueCardEditor = new IssueCardEditor(card, {
      repository: shown.repository,
      onFailed: this.sayFailed,
      onStale: () => {
        if (this.selected === editor.file) void this.drawCard()
      },
      cursor: () => (this.editor === editor ? this.cursor() : null),
    })
    this.useEditor(editor)
    cardEl.empty()
    this.drawGone(cardEl)
    renderIssueCard(cardEl, {
      node,
      card,
      data: shown.data,
      editing: editor,
      handlers: {
        close: () => this.select(null),
        select: (each) => this.select(each),
        openNote: () => shown.actions.openNote(node.issue.path),
        menu: () => shown.actions.menu(node, true),
      },
      afterFields: (root) => this.drawLeftTexts(root, file),
    })
    cardEl.scrollTop = isSame ? scrollTop : 0
    if (status) cardEl.querySelector<HTMLElement>(`[data-status="${status}"]`)?.focus({ preventScroll: true })
  }

  /** What was typed into a field the card does not have in this state, as an idea has no result. */
  private drawLeftTexts(root: HTMLElement, file: TFile): void {
    const left = [...this.drafts.of(file)].filter(([field]) => !root.querySelector(`[data-field="${field}"]`))
    if (left.length === 0) return
    renderUnsavedTexts(root, issueTitle(file.basename), new Map(left), () => {
      for (const [field] of left) this.drafts.delete(file, field)
      void this.drawCard()
    })
  }

  /** What was typed into notes that are not there any more: above every card, until it is thrown away. */
  private drawGone(cardEl: HTMLElement, close?: () => void): void {
    for (const [index, file] of this.drafts.files().filter((each) => this.isGone(each)).entries()) {
      renderGoneNote(cardEl, this.drafts.of(file), {
        close: index === 0 ? close : undefined,
        discard: () => {
          this.drafts.clear(file)
          if (this.selected === file) this.select(null)
          else void this.drawCard()
        },
      })
    }
  }

  private useEditor(editor: IssueCardEditor | null): void {
    const { editor: before, drafts } = this
    this.editor = editor
    if (editor) drafts.editors.add(editor)
    // A card that is opened meanwhile waits for what it still writes.
    void before?.settled().then(() => drafts.editors.delete(before))
  }

  /** The field of the card the cursor is in. It was left when another window or app is used: the cursor is only still there. */
  private cursor(): CardField | null {
    return this.cardEl?.doc.hasFocus() ? this.writtenField() : null
  }

  private writtenField(): CardField | null {
    const active = this.cardEl?.doc.activeElement
    if (!active || !this.cardEl?.contains(active) || active.closest('.issue-gone')) return null
    return active.getAttribute('data-field') as CardField | null
  }

  private saveCard(): void {
    this.followMoved()
    void this.editor?.saveAll()
  }

  /** The note once all that was written in the card before is in it. */
  private async readCard(repository: IssueRepository, file: TFile) {
    const writing = () => [...this.drafts.editors].filter((each) => !each.isSettled && (each === this.editor || each.file === file))
    for (;;) {
      const { editor } = this
      await Promise.all(writing().map((each) => each.settled()))
      const card = await repository.readCard(file).catch(() => null)
      if (editor === this.editor && writing().length === 0) return card
    }
  }
}
