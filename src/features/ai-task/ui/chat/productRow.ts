import { Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import type { ChatProduct } from '@/features/ai-task/chat/chatProducts'
import { createIconSpan } from '@/ui/icons'

/** What an AI made, as a row that opens it: its name, and `detail` below. */
export function productRow(parent: HTMLElement, app: App, product: ChatProduct, detail: string): HTMLElement {
  const isFile = product.kind === 'file'
  const row = parent.createEl('button', {
    cls: 'ai-product',
    attr: { type: 'button', title: isFile ? product.path : product.url },
  })
  createIconSpan(row, isFile ? 'file-text' : 'panels-top-left')
  const text = row.createSpan({ cls: 'ai-product__text' })
  text.createSpan({ cls: 'ai-product__name', text: productName(product) })
  if (detail) text.createSpan({ cls: 'ai-product__detail', text: detail })
  createIconSpan(row, isFile ? 'arrow-right' : 'external-link', 'ai-product__open')
  row.addEventListener('click', () => {
    if (!isFile) {
      activeWindow.open(product.url, '_blank', 'noopener')
      return
    }
    const file = app.vault.getFileByPath(product.path)
    if (file) void app.workspace.getLeaf('tab').openFile(file)
    else new Notice(t('aiChat.noteGone', 'This note no longer exists.'))
  })
  return row
}

function productName(product: ChatProduct): string {
  if (product.kind === 'artifact') return product.title || productKind(product)
  return product.path.replace(/^.*\//u, '').replace(/\.md$/u, '')
}

export function productKind(product: ChatProduct): string {
  if (product.kind === 'artifact') return t('aiChat.product.artifact', 'Artifact')
  return product.path.endsWith('.md') ? t('aiChat.product.note', 'Note') : t('aiChat.product.file', 'File')
}
