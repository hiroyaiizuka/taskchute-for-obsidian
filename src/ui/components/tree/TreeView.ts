import { applyIcon } from '@/ui/icons'
import { t } from '@/i18n'

/** One node of a tree to draw; `data` is whatever the row shows. */
export interface TreeViewNode<T> {
  id: string
  data: T
  children: readonly TreeViewNode<T>[]
}

export interface TreeViewOptions<T> {
  nodes: readonly TreeViewNode<T>[]
  /** Fills a row after its toggle. */
  renderRow: (row: HTMLElement, node: TreeViewNode<T>) => void
  /**
   * Whether a node with children is open. Without `onToggle` every node is
   * open and no toggle is drawn (a fixed tree, such as a goal path).
   */
  isExpanded?: (id: string) => boolean
  onToggle?: (id: string) => void
  /** Classes and attributes the caller adds to each item and row. */
  itemClass?: (node: TreeViewNode<T>) => string
  itemAttrs?: (node: TreeViewNode<T>) => Record<string, string>
  rowClass?: (node: TreeViewNode<T>) => string
  /** Classes added to the toggle button (tests and callers address it by these). */
  toggleClass?: string
  /** Keeps the toggle out of the Tab order (when the rows handle the keys). */
  toggleTabbable?: boolean
  /** Classes added to the tree's root element. */
  className?: string
}

/**
 * Draws a tree with the lines that join a parent to its children (LEV-421).
 * Shared by the goal field, the goal path, and the goal tree screen: each
 * fills the rows, the lines and folding are drawn here.
 *
 *   .taskchute-tree
 *     .taskchute-tree__item (.is-leaf)          one node
 *       .taskchute-tree__row                    toggle (or space) + the caller's content
 *       .taskchute-tree__children               the node's children, when open
 */
export function renderTreeView<T>(parent: HTMLElement, options: TreeViewOptions<T>): HTMLElement {
  const root = parent.createDiv({
    cls: ['taskchute-tree', options.onToggle ? '' : 'is-fixed', options.className ?? ''].filter(Boolean).join(' '),
    attr: { role: 'tree' },
  })
  renderLevel(root, options.nodes, options, new Set())
  return root
}

function renderLevel<T>(
  container: HTMLElement,
  nodes: readonly TreeViewNode<T>[],
  options: TreeViewOptions<T>,
  ancestors: ReadonlySet<string>,
): void {
  for (const node of nodes) {
    // A loop written by hand would never end; a node never appears inside itself.
    const children = node.children.filter((child) => !ancestors.has(child.id) && child.id !== node.id)
    const hasChildren = children.length > 0
    const foldable = !!options.onToggle
    const open = hasChildren && (!foldable || (options.isExpanded?.(node.id) ?? false))
    const item = container.createDiv({
      cls: ['taskchute-tree__item', hasChildren ? '' : 'is-leaf', options.itemClass?.(node) ?? '']
        .filter(Boolean)
        .join(' '),
      attr: {
        role: 'treeitem',
        'data-tree-id': node.id,
        ...(hasChildren ? { 'aria-expanded': String(open) } : {}),
        ...(options.itemAttrs?.(node) ?? {}),
      },
    })
    const row = item.createDiv({
      cls: ['taskchute-tree__row', options.rowClass?.(node) ?? ''].filter(Boolean).join(' '),
    })
    if (foldable) {
      if (hasChildren) {
        const toggle = row.createEl('button', {
          cls: ['clickable-icon', 'taskchute-tree__toggle', options.toggleClass ?? ''].filter(Boolean).join(' '),
          attr: {
            type: 'button',
            'aria-expanded': String(open),
            'aria-label': open ? t('common.collapse', 'Collapse') : t('common.expand', 'Expand'),
            ...(options.toggleTabbable === false ? { tabindex: '-1' } : {}),
          },
        })
        // A Lucide chevron, not a ▸ / ▾ glyph: the glyph is drawn at the text's size and reads too small.
        applyIcon(toggle, open ? 'chevron-down' : 'chevron-right')
        toggle.addEventListener('click', (event) => {
          event.stopPropagation()
          options.onToggle?.(node.id)
        })
      } else {
        row.createSpan({ cls: 'taskchute-tree__spacer' })
      }
    }
    options.renderRow(row, node)
    if (!open) continue
    const next = new Set(ancestors).add(node.id)
    renderLevel(item.createDiv({ cls: 'taskchute-tree__children', attr: { role: 'group' } }), children, options, next)
  }
}
