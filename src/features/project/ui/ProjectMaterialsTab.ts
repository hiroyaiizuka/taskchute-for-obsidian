import { Menu, Notice, setIcon, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { agentLabel } from '@/features/ai-task/chat/chatWording'
import { formatDate } from '@/utils/date'
import { isAiTaskLicensed, isAiTaskSettingEnabled } from '@/features/ai-task/availability'
import { readMaterials, setPinned, type Material, type MaterialKind, type MaterialRelation } from '../materials/readMaterials'
import { dayName } from './taskCardText'

const FILTERS = ['all', 'outputs', 'notes', 'files'] as const
type MaterialFilter = (typeof FILTERS)[number]

/** Rows drawn at a time: a project's folder can hold thousands of files. */
const PAGE = 200

const ICONS: Record<MaterialKind, string> = { note: 'file-text', image: 'image', code: 'file-code', file: 'file' }

export interface MaterialsHost {
  plugin: Parameters<typeof readMaterials>[0]
  getProject: () => TFile | null
  /** The notes of the project's tasks, subtasks too. */
  getTaskPaths: () => string[]
  open: (file: TFile) => void
}

/** A project's "Materials": the notes and files that go with it, the pinned ones on top. */
export class ProjectMaterialsTab {
  private filter: MaterialFilter = 'all'
  private limit = PAGE
  /** What the list shows now, so that it is drawn again only when that changed. */
  private drawn = ''
  private paths = new Set<string>()
  private readonly headerEl: HTMLElement
  private readonly countEl: HTMLElement
  private readonly filterButton: HTMLElement
  private readonly listEl: HTMLElement

  constructor(
    root: HTMLElement,
    private readonly host: MaterialsHost,
  ) {
    this.headerEl = root.createDiv({ cls: 'project-materials__header' })
    this.headerEl.createSpan({ cls: 'project-materials__title', text: t('projectScreen.materials.title', 'Materials') })
    this.countEl = this.headerEl.createSpan({ cls: 'project-materials__count' })
    const label = t('projectScreen.materials.filter.label', 'Kind of material')
    this.filterButton = this.headerEl.createEl('button', {
      cls: 'clickable-icon project-screen__icon-button project-screen__filter',
      attr: { type: 'button', 'aria-label': label, title: label },
    })
    setIcon(this.filterButton, 'filter')
    this.filterButton.addEventListener('click', () => this.chooseFilter())
    this.listEl = root.createDiv({ cls: 'project-materials__list' })
  }

  /** Whether a file is among the project's materials. */
  shows(path: string): boolean {
    return this.paths.has(path)
  }

  render(): void {
    const { plugin, getProject, getTaskPaths } = this.host
    const project = getProject()
    const materials = project ? readMaterials(plugin, project, getTaskPaths()) : []
    const shown = materials.filter((material) => passesFilter(material, this.filter))
    this.countEl.setText(t('projectScreen.materials.count', '{count}', { count: shown.length }))
    this.filterButton.classList.toggle('is-narrowed', this.filter !== 'all')
    this.paths = new Set(materials.map(({ file }) => file.path))

    const now = new Date()
    const pinned = shown.filter((material) => material.pinned)
    const rows = [...pinned, ...shown.filter((material) => !material.pinned)].map((material) => ({
      material,
      section: material.pinned
        ? t('projectScreen.materials.pinned', 'Pinned')
        : dayName(formatDate(new Date(material.file.stat.mtime)), now),
    }))
    const drawn = JSON.stringify([
      project?.path,
      this.limit,
      materials.length > 0,
      rows.map(({ material: { file, from, relation, writer }, section }) => [file.path, from?.path, relation, writer?.name, writer?.host, section]),
    ])
    if (drawn === this.drawn) return
    this.drawn = drawn

    const list = this.listEl
    const { scrollTop } = list
    const focused = list.ownerDocument.activeElement
    const focusedPath = focused && list.contains(focused) ? focused.closest<HTMLElement>('[data-path]')?.dataset.path : undefined
    const onPin = focused?.classList.contains('project-materials__pin') === true
    list.empty()
    if (!project || shown.length === 0) {
      list.createDiv({
        cls: 'project-screen__empty',
        text:
          materials.length > 0
            ? t('projectScreen.materials.emptyFilter', 'Nothing of this kind.')
            : t('projectScreen.emptyDone', 'Nothing yet.'),
      })
      return
    }
    let heading = ''
    for (const { material, section } of rows.slice(0, this.limit)) {
      if (section !== heading) {
        heading = section
        list.createDiv({ cls: 'project-materials__day', text: section })
      }
      this.renderRow(list, project, material)
    }
    if (rows.length > this.limit) {
      const more = list.createEl('button', {
        cls: 'project-materials__more',
        attr: { type: 'button' },
        text: t('projectScreen.materials.more', 'Show more'),
      })
      more.addEventListener('click', () => {
        this.limit += PAGE
        this.render()
      })
    }
    list.scrollTop = scrollTop
    if (focusedPath) {
      const row = Array.from(list.querySelectorAll<HTMLElement>('[data-path]')).find((el) => el.dataset.path === focusedPath)
      row?.querySelector<HTMLElement>(onPin ? '.project-materials__pin' : '.project-materials__open')?.focus({ preventScroll: true })
    }
  }

  private renderRow(list: HTMLElement, project: TFile, material: Material): void {
    const { file, kind, pinned } = material
    const row = list.createDiv({ cls: 'project-materials__row', attr: { 'data-path': file.path } })
    const open = row.createEl('button', { cls: 'project-materials__open', attr: { type: 'button', title: file.path } })
    setIcon(open.createSpan({ cls: 'project-materials__icon' }), ICONS[kind])
    const text = open.createSpan({ cls: 'project-materials__text' })
    text.createSpan({ cls: 'project-materials__name', text: kind === 'note' ? file.basename : file.name })
    const folder = file.parent?.path
    if (folder && folder !== '/') text.createSpan({ cls: 'project-materials__folder', text: folder })
    const origin = originText(material, project)
    if (origin) text.createSpan({ cls: 'project-materials__origin', text: origin })
    open.addEventListener('click', () => this.host.open(file))

    const label = pinned ? t('projectScreen.materials.unpin', 'Unpin') : t('projectScreen.materials.pin', 'Pin')
    const pin = row.createEl('button', {
      cls: `clickable-icon project-materials__pin${pinned ? ' is-pinned' : ''}`,
      attr: { type: 'button', 'aria-label': label, title: label, 'aria-pressed': String(pinned) },
    })
    setIcon(pin, 'pin')
    // The list follows when the note's properties are read in again.
    pin.addEventListener('click', () => {
      void setPinned(this.host.plugin.app, project, file, !pinned).catch((error: unknown) => {
        console.error('[ProjectScreen] Could not change a pin', error)
        new Notice(t('projectScreen.materials.pinFailed', 'Could not change the pin.'))
      })
    })
  }

  private chooseFilter(): void {
    const menu = new Menu()
    const { plugin } = this.host
    // A vault without AI has no outputs to choose.
    for (const filter of FILTERS.filter((id) => id !== 'outputs' || (isAiTaskSettingEnabled(plugin) && isAiTaskLicensed(plugin)))) {
      menu.addItem((item) =>
        item
          .setTitle(filterLabel(filter))
          .setChecked(filter === this.filter)
          .onClick(() => {
            this.filter = filter
            this.limit = PAGE
            this.render()
          }),
      )
    }
    const rect = this.filterButton.getBoundingClientRect()
    menu.showAtPosition({ x: rect.left, y: rect.bottom })
  }
}

function passesFilter(material: Material, filter: MaterialFilter): boolean {
  if (filter === 'outputs') return material.writer !== undefined
  return filter === 'all' || (material.kind === 'note') === (filter === 'notes')
}

function filterLabel(filter: MaterialFilter): string {
  switch (filter) {
    case 'all':
      return t('projectScreen.filter.all', 'All')
    case 'outputs':
      return t('projectScreen.materials.filter.outputs', 'Outputs')
    case 'notes':
      return t('projectScreen.materials.filter.notes', 'Notes')
    case 'files':
      return t('projectScreen.materials.filter.files', 'Images and files')
  }
}

/** "Record the first lesson · Embedded": where the file was found, and how. */
function originText({ from, relation, writer }: Material, project: TFile): string {
  if (writer) return `${writer.name} · ${t('projectScreen.materials.madeBy', 'Made by {agent}', { agent: agentLabel(writer.host) })}`
  if (!relation) return ''
  if (!from) return relationLabel(relation)
  const name = from.path === project.path ? t('projectScreen.materials.projectNote', 'Project note') : from.basename
  return `${name} · ${relationLabel(relation)}`
}

function relationLabel(relation: MaterialRelation): string {
  switch (relation) {
    case 'embed':
      return t('projectScreen.materials.relation.embed', 'Embedded')
    case 'link':
      return t('projectScreen.materials.relation.link', 'Link')
    case 'property':
      return t('projectScreen.materials.relation.property', 'Property')
    case 'backlink':
      return t('projectScreen.materials.relation.backlink', 'Links here')
    case 'folder':
      return t('projectScreen.materials.relation.folder', 'In the project folder')
  }
}
