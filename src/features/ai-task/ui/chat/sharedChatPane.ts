import { TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import type { SharedChat } from '@/features/ai-task/chat/SharedChatStore'
import { createIconSpan } from '@/ui/icons'
import { cardWith } from './ChatCards'
import { iconButton } from './chatDom'

export interface SharedChatPaneHost {
  app: App
  back: () => void
  openFile: (path: string) => void
  startedText: string
}

/** A chat of another device: what it wrote is in the vault, what was said is not. */
export function drawSharedChat(parent: HTMLElement, chat: SharedChat, { app, back, openFile, startedText }: SharedChatPaneHost): void {
  const bar = parent.createDiv({ cls: 'ai-chat__bar' })
  iconButton(bar, 'arrow-left', t('aiChat.back', 'Back to the list'), back).addClass('ai-chat__back')
  bar.createDiv({ cls: 'ai-chat__name', text: chat.name })
  const messages = parent.createDiv({ cls: 'ai-chat__messages' })
  messages.createDiv({ cls: 'ai-chat__started', text: startedText })
  const files = chat.outputs.flatMap(({ path }) => {
    const file = app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? [file] : []
  })
  if (files.length > 0) {
    const outputs = messages.createDiv({ cls: 'ai-chat__outputs' })
    outputs.createDiv({ cls: 'ai-chat__card-title', text: t('aiChat.outputs', 'Outputs') })
    for (const file of files) {
      const open = outputs.createEl('button', { cls: 'clickable-icon ai-chat__output', attr: { type: 'button', title: file.path } })
      createIconSpan(open, 'file-text')
      open.createSpan({ text: file.extension === 'md' ? file.basename : file.name })
      open.addEventListener('click', () => openFile(file.path))
    }
  }
  const card = cardWith(
    parent.createDiv({ cls: 'ai-chat__bottom' }),
    null,
    t('aiChat.elsewhere.title', 'This chat was started on another computer'),
    'is-elsewhere',
  )
  card.createDiv({ cls: 'ai-chat__card-cause', text: t('aiChat.elsewhere.body', 'You can go on with it on that computer.') })
}
