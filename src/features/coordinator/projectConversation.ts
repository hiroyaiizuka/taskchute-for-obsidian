import type { App, TAbstractFile, TFile } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePlugin, TaskChutePluginLike } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { projectDisplayName } from '@/features/project/instructions/openProjectInstructionsEditor'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { replyOnlyHost, replyOnlyHosts } from '@/features/ai-task/acp/replyOnlyHost'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import { deliveryWarning, type ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { threadKey } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatAttachment, ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { ConversationStore, type ConversationResult } from '@/features/ai-task/chat/ConversationStore'
import type { ConversationDraft, ConversationRecord, ConversationTarget } from '@/features/ai-task/chat/ConversationRecord'
import { ChatMentionMenu } from '@/features/ai-task/ui/chat/ChatMentionMenu'
import { textButton } from '@/features/ai-task/ui/chat/chatDom'
import { signInCard, setupCard } from '@/features/ai-task/ui/chat/ChatCards'

const key = 'taskchute-plus.project-chat-ids'
const projectWindows = new WeakMap<TFile, Set<(id: string) => void>>()
interface Link { path: string; ctime: number; subjectId: string; id: string; host: 'claude' | 'codex'; sessionId?: string; deleted?: true }
function links(app: App): Link[] {
  const stored: unknown = app.loadLocalStorage(key)
  if (stored == null) return []
  if (!Array.isArray(stored)) throw new Error('Unreadable project chat index')
  return stored as Link[]
}

export function moveConversation(app: App, from: string, to?: string) {
  const all = links(app)
  const moved = all.filter(link => link.path === from || link.path.startsWith(from + '/'))
  for (const link of moved) {
    if (to) link.path = to + link.path.slice(from.length)
    else link.deleted = true
  }
  if (moved.length) app.saveLocalStorage(key, all)
}

function historyOf(items: readonly ChatItem[]) {
  let hash = 5381
  for (const item of items) if (item.kind === 'user' || item.kind === 'reply') {
    for (const ch of item.kind + '\0' + item.text) hash = (hash * 33 + ch.codePointAt(0)!) | 0
  }
  return String(hash)
}

export async function projectConversation(plugin: TaskChutePluginLike & Pick<TaskChutePlugin, 'aiTaskLifecycleGeneration'>, { file, path, signal }: {
  file: TFile; path: string; signal: AbortSignal
}, openSetup: () => void) {
  const { app, aiTaskManager: manager, aiTaskLifecycleGeneration: generation } = plugin
  const lookup = (project = path) => links(app).find(link => link.path === project)
  let link = lookup()
  function remember(next: Link) {
    try {
      app.saveLocalStorage(key, [...links(app).filter(item => item.path !== next.path), next])
      if (JSON.stringify(lookup(next.path)) !== JSON.stringify(next)) return false
      link = next
      return true
    } catch { return false }
  }
  const selected = link?.host ?? replyOnlyHost(plugin.settings)
  if (!manager || (selected !== 'claude' && selected !== 'codex')) throw new Error('Unavailable')
  const host = selected
  const agent = chatAgentName(host)
  const subjectId = link?.subjectId ?? JSON.stringify([path, file.stat.ctime])
  const mounted = () => !signal.aborted && plugin.aiTaskManager === manager && plugin.aiTaskLifecycleGeneration === generation &&
    plugin.aiTaskLifecycleActive !== false && isAiTaskFeatureAvailable(plugin) &&
    file.path === path && app.vault.getFileByPath(path) === file
  const current = () => mounted() && replyOnlyHosts(plugin.settings).includes(host)
  const threads = (project = path) => manager.getChatThreads()?.list().filter(thread =>
    thread.id === link?.id || (thread.role === 'coordinator' && thread.project === project)) ?? []
  let chat = link && manager.getConversation(link.id)
  let past: readonly ChatItem[] = []
  function resolve(chatId: string, receiving?: ChatConversation): ConversationTarget | undefined {
    const project = receiving ? file.path : path
    const source = receiving ?? chat
    if (receiving) {
      if (manager?.getConversation(chatId) !== receiving || app.vault.getFileByPath(project) !== file) return
    } else if (!current()) return
    const saved = lookup(project)
    const known = threads(project)
    const thread = known[0]
    const run = chatId ? manager?.getRun(chatId) : undefined
    if (saved?.id !== link?.id || saved?.deleted || (saved?.sessionId && saved.sessionId !== thread?.sessionId) ||
        (saved && (saved.ctime !== file.stat.ctime ||
        saved.host !== host || saved.subjectId !== subjectId)) || known.length > 1 ||
        (thread && (thread.id !== chatId || thread.role !== 'coordinator' || thread.host !== host || thread.project !== project ||
          thread.bot || thread.task || thread.goal || (source?.sessionId && thread.sessionId !== source.sessionId))) ||
        (run && (run.origin?.role !== 'coordinator' || run.origin.project !== project || run.host !== host)) ||
        (source && source.host !== host)) return
    return { chatId, subjectId, host, role: 'coordinator', path: project, sessionId: thread?.sessionId ?? null,
      history: historyOf(source?.items ?? past) }
  }
  const thread = threads()[0]
  if (thread && link && resolve(link.id) && !chat?.items.length) {
    const source = manager.getSessionHistory()
    if (source) {
      const { folder, history } = source
      const only = new Set([threadKey(host, thread.sessionId)])
      try {
        await history.refresh()
        const { items } = await history.page({ folder, only, limit: 1, archived: false })
        if (items[0]?.host === host && items[0].id === thread.sessionId) past = (await manager.readPastChat(items[0]))?.items ?? []
      } catch { past = [] }
    }
  }
  const store = new ConversationStore(app.vault, app, resolve, mounted)
  const windows = projectWindows.get(file) ?? new Set<(id: string) => void>()
  projectWindows.set(file, windows)
  const containerEl = createDiv({ cls: 'ai-chat ai-chat__chat ai-chat__body project-conversation' })
  containerEl.createEl('strong', { text: projectDisplayName(plugin, file) })
  const messages = containerEl.createDiv({ cls: 'ai-chat__messages' })
  const log = messages.createDiv({ cls: 'ai-chat__items', attr: { role: 'log' } })
  const status = messages.createDiv({ cls: 'ai-chat__end' })
  const rows = messages.createDiv({ cls: 'ai-chat__end' })
  const warning = containerEl.createDiv({ attr: { role: 'alert' } })
  const composer = containerEl.createDiv({ cls: 'ai-chat__composer' })
  const input = composer.createEl('textarea', { cls: 'ai-chat__input', placeholder: t('aiChat.message', 'Message {agent}', { agent }) })
  const chips = composer.createDiv()
  const bar = composer.createDiv({ cls: 'ai-chat__toolbar' })
  bar.createSpan({ text: agent })
  const images = new Map<string, Extract<ChatAttachment, { kind: 'image' }>>()
  const notes = new Map<string, Map<string, TAbstractFile>>()
  const mentions = new ChatMentionMenu(composer, {
    app, recordsFolder: () => plugin.pathManager.getLogDataPath?.() ?? '',
    write: (from, text) => input.setRangeText(text, from, input.selectionStart, 'end'),
    attach: note => {
      const found = app.vault.getAbstractFileByPath(note.path)
      if (!found) return
      notes.set('', (notes.get('') ?? new Map<string, TAbstractFile>()).set(note.path, found))
      edit({ notes: [...view?.draft?.notes ?? [], note] })
    },
  })
  input.addEventListener('keydown', event => {
    if (mentions.handleKey(event)) event.preventDefault()
    else if (event.key === 'Enter' && !event.isComposing && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  })
  input.addEventListener('blur', () => mentions.close())
  function imageButton(parent: HTMLElement, id: string) {
    const picker = parent.createEl('input', { type: 'file', attr: { hidden: '', accept: 'image/*' } })
    textButton(parent, images.get(id)?.name ?? t('aiChat.addImage'), () => picker.click())
    picker.addEventListener('change', () => {
      const image = picker.files?.[0]
      if (!image?.type.startsWith('image/') || send.disabled || !current()) return
      if (image.size > 5 * 1024 * 1024) { warning.textContent = t('aiChat.imageTooLarge', '', { name: image.name }); return }
      const reader = new FileReader()
      const before = view
      reader.onload = () => {
        if (!current() || send.disabled || before !== view || !parent.contains(picker) || typeof reader.result !== 'string') return
        images.set(id, { kind: 'image', name: image.name, mimeType: image.type, data: reader.result.split(',')[1] })
        if (!id) edit({ needsImage: true })
        else if (view) show({ status: 'editable', view })
      }
      reader.readAsDataURL(image)
    })
  }
  imageButton(bar, '')
  const send = textButton(bar, t('aiChat.send'), submit, 'mod-cta')
  let view: ConversationRecord | undefined
  let pending: string | undefined
  let off: (() => void) | undefined
  function fail(message = t('aiChat.unsent.notSaved')) {
    pending = undefined
    warning.textContent = message
    input.readOnly = send.disabled = true
  }
  function publish(result: ConversationResult) {
    if (!show(result) || !link) return false
    for (const notify of windows) if (notify !== refresh) notify(link.id)
    return true
  }
  function show(result: ConversationResult, keepInput = false) {
    if (result.status !== 'cleared' && result.status !== 'missing' && !('view' in result)) { fail(); return false }
    view = 'view' in result ? result.view : undefined
    if (!keepInput && input.value !== (view?.draft?.text ?? '')) input.value = view?.draft?.text ?? ''
    chips.empty()
    if (view?.draft?.needsImage) textButton(chips, images.get('')?.name ?? t('aiChat.unsent.attachAgain'), () => {
      images.delete('')
      edit({ needsImage: false })
    })
    for (const note of view?.draft?.notes ?? []) textButton(chips, note.path + ' ×', () =>
      edit({ notes: view?.draft?.notes?.filter(other => other.path !== note.path) }))
    for (const id of new Set([...images.keys(), ...notes.keys()])) if (id && !view?.rows.some(row => row.id === id)) {
      images.delete(id)
      notes.delete(id)
    }
    rows.empty()
    warning.empty()
    input.readOnly = send.disabled = false
    if (!resolve(link?.id ?? '') || result.status === 'targetChanged') fail(t('aiChat.unsent.destinationUnknown'))
    if (result.status === 'elsewhere') {
      fail(t('aiChat.unsent.readOnly'))
      if (!keepInput) textButton(rows, t('aiChat.takeOver'), () => publish(store.takeOver(result.view)))
    }
    if (keepInput) fail()
    for (const row of view?.rows ?? []) {
      const el = rows.createDiv({ cls: 'ai-chat__item' })
      el.createDiv({ text: row.text, cls: 'ai-chat__user-text' })
      const resend = row.state === 'unconfirmed'
      el.createSpan({ text: resend ? t('aiChat.unsent.unconfirmed') : t('aiChat.held') })
      for (const note of row.notes ?? []) el.createSpan({ text: note.path })
      if (send.disabled) continue
      if (row.needsImage) imageButton(el, row.id)
      textButton(el, resend ? t('aiChat.unsent.resend') : t('aiChat.sendNow'), () => start(row.id))
      textButton(el, t('aiChat.unsent.discardConfirm'), () => {
        const choice = view && store.discard(view, { rowId: row.id })
        if (choice?.status !== 'confirmDiscard') return fail()
        if (pending === row.id) pending = undefined
        void showConfirmModal(app, { title: t('aiChat.unsent.discardTitle'), message: row.text, destructive: true })
          .then(ok => { if (ok) publish(choice.confirm()) })
      })
    }
    return !send.disabled
  }
  input.addEventListener('input', () => {
    edit({})
    if (!input.readOnly) mentions.update(input.value.slice(0, input.selectionStart))
  })
  function edit(change: Partial<ConversationDraft>) {
    if (input.readOnly) return
    const draft = { ...view?.draft, ...change, text: input.value }
    const result = view ? store.edit(view, draft) : store.reserve(subjectId, draft, threads()[0]?.id)
    if (result.status !== 'editable' && result.status !== 'cleared') return fail()
    if (result.status === 'editable' && link?.id !== result.view.target.chatId) {
      if (!remember({ path, subjectId, host, ctime: file.stat.ctime, id: result.view.target.chatId })) return fail()
    }
    publish(result)
  }
  function submit() {
    if (send.disabled || !view?.draft || (!view.draft.text.trim() && !view.draft.needsImage && !view.draft.notes)) return
    const result = store.enqueue(view)
    if (result.status === 'editable') {
      const id = result.view.rows[result.view.rows.length - 1].id
      const image = images.get('')
      const files = notes.get('')
      if (image) images.set(id, image)
      if (files) notes.set(id, files)
      images.delete('')
      notes.delete('')
    }
    if (!publish(result) || result.status !== 'editable') return
    if (result.view.rows.length === 1 && chat?.phase.kind !== 'working') start(result.view.rows[0].id)
    input.focus()
  }
  function ready(rowId: string) {
    const row = view?.rows.find(item => item.id === rowId)
    if (!row) return false
    if (row.needsImage && !images.has(rowId)) {
      warning.textContent = t('aiChat.unsent.attachAgain')
      return false
    }
    if (row.notes?.some(note => !notes.get(rowId)?.has(note.path) ||
        notes.get(rowId)?.get(note.path) !== app.vault.getAbstractFileByPath(note.path))) {
      warning.textContent = t('aiChat.unsent.attachmentsUnknown')
      return false
    }
    return true
  }
  function start(rowId: string) {
    if (pending || !link || !view || send.disabled || chat?.phase.kind === 'working') return
    const target = resolve(link.id)
    if (!ready(rowId)) return
    if (!target) return fail(t('aiChat.unsent.destinationUnknown'))
    if (view.rows.some(r => r.state === 'unconfirmed' && r.id !== rowId)) {
      warning.textContent = t('aiChat.unsent.onHold')
      return
    }
    let next: ChatConversation | undefined
    try { next = manager?.openCoordinator({ id: link.id, project: path, host, sessionId: target.sessionId ?? undefined }) }
    catch { next = undefined }
    if (!next) { warning.textContent = t('aiChat.unsent.resumeFailed'); return }
    pending = rowId
    off?.()
    chat = next
    off = next.onChange(draw)
    draw()
  }
  function draw() {
    if (!mounted()) return
    log.empty()
    status.empty()
    for (const item of chat?.items.length ? chat.items : past) {
      if (item.kind === 'user' || item.kind === 'reply' || item.kind === 'notice') {
        const el = log.createDiv({ cls: 'ai-chat__item', attr: { 'data-kind': item.kind } })
        el.createDiv({ cls: item.kind === 'user' ? 'ai-chat__user-text' : 'ai-chat__reply', text: item.text })
      }
    }
    if (!chat) return
    const phase = chat.phase
    if (phase.kind === 'opening' || phase.kind === 'working') {
      status.createSpan({ text: t(phase.kind === 'opening' ? 'aiChat.opening' : 'aiChat.working', '', { agent }) })
      textButton(status, t('aiChat.stop'), () => { pending = undefined; chat?.stopReply() })
    } else {
      const row = pending
      pending = undefined
      if (phase.kind === 'signIn') signInCard(status, chat, phase, { openSetup })
      if (phase.kind === 'setup') setupCard(status, chat, phase, { openSetup })
      if (phase.kind === 'interrupted') status.createDiv({ text: t('aiChat.unsent.resumeFailed') })
      if (phase.kind === 'idle' && row && view && ready(row)) void deliver(chat, row, store.prepare(view, row, images.has(row)))
    }
    messages.scrollTop = messages.scrollHeight
  }
  async function deliver(active: ChatConversation, rowId: string, result: ConversationResult) {
    const image = images.get(rowId)
    while (result.status === 'confirmHistory' || result.status === 'warnDuplicate') {
      const title = result.status === 'warnDuplicate' ? deliveryWarning() : t('aiChat.historyChanged')
      if (!await showConfirmModal(app, { title, message: view?.rows.find(row => row.id === rowId)?.text ?? '' })) return
      if (!current() || chat !== active || active.phase.kind !== 'idle' || image !== images.get(rowId) || !ready(rowId)) return
      result = result.confirm()
    }
    if (result.status !== 'prepared') return fail(t('aiChat.unsent.prepareFailed'))
    const handoff = result.take()
    if (!publish(result) || handoff.status !== 'send') return
    const { target, row } = handoff
    const attachments = [...(row.notes ?? []), ...(image && row.needsImage ? [image] : [])]
    const { chatId, history: previousHistory } = target
    const { attempt } = row
    const { sessionId } = active
    const run = manager?.getRun(chatId)
    if (!active.sendCoordinator({ text: row.text, attachments }, () => {
      if (!sessionId || active.sessionId !== sessionId || !link || link.id !== chatId ||
          manager?.getRun(chatId) !== run || (run && run.sessionId !== sessionId)) return
      try {
        const live = resolve(chatId, active)
        if (live?.sessionId !== sessionId) return
        if (!link.sessionId && !remember({ ...link, path: live.path, sessionId })) return fail()
        const saved = store.recordReceipt(target, { chatId, rowId, attempt, sessionId, previousHistory, history: live.history })
        if (saved.status === 'unsaved') fail()
      } catch { fail() }
    })) warning.textContent = t('aiChat.unsent.resumeFailed')
  }
  if (!link) {
    const probe = new ConversationStore(app.vault, app, resolve, mounted)
    const indexed = new Set(links(app).map(item => item.id))
    for (const id of probe.list() ?? []) {
      if (indexed.has(id)) continue
      const found = probe.open(id)
      if ('view' in found && found.view.target.subjectId === subjectId) {
        const savedHost = found.view.target.host
        if (savedHost === host) remember({ path, subjectId, host, ctime: file.stat.ctime, id })
        break
      }
    }
    probe.close()
  }
  show(link ? store.open(link.id) : { status: 'missing' })
  let unsaved = false
  function refresh(chatId: string) {
    try { reload(chatId) } catch { fail() }
  }
  function reload(chatId: string) {
    if (!mounted()) return
    const saved = lookup()
    if (!saved || saved.id !== chatId || saved.subjectId !== subjectId || saved.host !== host ||
        saved.ctime !== file.stat.ctime || saved.deleted) return
    link = saved
    unsaved ||= input.value !== (view?.draft?.text ?? '')
    const readOnly = input.readOnly
    const latest = store.open(chatId)
    if (latest.status === 'elsewhere') { images.clear(); notes.clear() }
    show(latest, unsaved)
    const active = manager?.getConversation(chatId)
    if (active !== chat) {
      pending = undefined
      off?.()
      chat = active
      off = chat?.onChange(draw)
      draw()
    }
    if (!unsaved && readOnly && latest.status === 'missing') fail(t('aiChat.unsent.readOnly'))
  }
  windows.add(refresh)
  const unsubscribe = store.onReceipt(id => { if (id === link?.id) refresh(id) })
  off = chat?.onChange(draw)
  draw()
  return { containerEl, dispose() { windows.delete(refresh); unsubscribe(); off?.(); store.close() } }
}
