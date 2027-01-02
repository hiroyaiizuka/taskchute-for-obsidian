import { Component, MarkdownRenderer, setIcon, TFile, TFolder, type TAbstractFile } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePlugin, TaskChutePluginLike } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { projectDisplayName } from '@/features/project/instructions/openProjectInstructionsEditor'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { replyOnlyHost, replyOnlyHosts } from '@/features/ai-task/acp/replyOnlyHost'
import { choicesOf, type NextMode } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText, permissionText, toolTitle } from '@/features/ai-task/chat/chatWording'
import { deliveryWarning, type ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { threadKey } from '@/features/ai-task/chat/ChatThreadStore'
import type { PastRecord } from '@/features/ai-task/chat/PastChats'
import type { ChatAttachment, ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { ConversationStore, type ConversationResult } from '@/features/ai-task/chat/ConversationStore'
import type { ConversationRecord, ConversationTarget } from '@/features/ai-task/chat/ConversationRecord'
import { ChosenModes } from '@/features/ai-task/chat/ChosenModes'
import { ChatCommandStore, type ChatConnectionState } from '@/features/ai-task/chat/ChatCommandStore'
import { ChatComposer, type ChatComposerOptions } from '@/features/ai-task/ui/chat/ChatComposer'
import { localChat } from '@/features/ai-task/ui/chat/LocalChat'
import { withoutPlans, workGroups, type Work } from '@/features/ai-task/chat/workGroups'
import { arrange, image, readingPosition, WorkReading, WorkRows } from '@/features/ai-task/ui/chat/WorkRows'
import { drawChatGreeting, workingRow } from '@/features/ai-task/ui/chat/ChatMessages'
import { promiseMode } from '@/features/ai-task/ui/chat/chatModeText'
import { copyButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { removeMarks, safeMarkdown } from '@/features/ai-task/ui/chat/safeMarkdown'
import { signInCard, setupCard } from '@/features/ai-task/ui/chat/ChatCards'
import { links, projectLinks, type Link } from './projectLinks'

const projectWindows = new WeakMap<TFile, { subjectId: string; windows: Set<(id: string) => void> }>()

// Full access requires the permission picker. Older Claude versions also offer to clear the conversation.
const hiddenPlanChoices = new Set([
  'exit-plan-bypass', 'exit-plan-clear-auto', 'exit-plan-clear-bypass', 'exit-plan-clear-accept-edits',
])

function planLabels(active: ChatConversation, item: Extract<ChatItem, { kind: 'permission' }>) {
  if (active.host !== 'claude' || !['Approve Plan', 'ExitPlanMode', 'Ready to code?'].includes(item.title)) return
  const [body] = item.content
  if (item.content.length !== 1 || body.type !== 'content' || body.content.type !== 'text' || !body.content.text.trim()) return
  const choices = [
    ['exit-plan-default', 'allow_once', 'default', 'Manual'],
    ['exit-plan-accept-edits', 'allow_always', 'acceptEdits', 'Accept edits'],
    ['exit-plan-auto', 'allow_always', 'auto', 'Auto'],
    ['reject', 'reject_once'],
  ] as const
  const options = new Map(item.options.map(option => [option.optionId, option]))
  if (options.size !== item.options.length || item.options.some(({ optionId, kind }) => hiddenPlanChoices.has(optionId)
    ? kind !== 'allow_always'
    : !choices.some(([id, type]) => id === optionId && type === kind))) return
  const modes = active.options.filter(option => option.category === 'mode').flatMap(choicesOf)
  const labels = new Map<typeof item.options[number], string>()
  for (const [id, , value, fallback] of choices) {
    const option = options.get(id)
    if (!option) continue
    labels.set(option, value ? t('projectConversation.proceed', undefined, {
      mode: agentText(modes.find(mode => mode.value === value)?.name ?? fallback),
    }) : t('projectConversation.keepPlanning'))
  }
  return labels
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
  const { initial, lookup, previous, save, choose } = projectLinks(app, path)
  let link = initial
  function remember(next: Link) {
    if (!save(next, link)) return false
    link = next
    return true
  }
  const selected = link?.host ?? replyOnlyHost(plugin.settings)
  if (!manager || (selected !== 'claude' && selected !== 'codex')) throw new Error('Unavailable')
  let host: Link['host'] = selected
  const shared = projectWindows.get(file) ?? { subjectId: crypto.randomUUID(), windows: new Set<(id: string) => void>() }
  projectWindows.set(file, shared)
  const { windows } = shared
  let subjectId = link?.subjectId ?? shared.subjectId
  const attached = () => !signal.aborted && plugin.aiTaskManager === manager && plugin.aiTaskLifecycleGeneration === generation &&
    plugin.aiTaskLifecycleActive !== false && file.path === path && app.vault.getFileByPath(path) === file
  const mounted = () => attached() && isAiTaskFeatureAvailable(plugin)
  const enabled = () => replyOnlyHosts(plugin.settings).includes(host)
  const current = () => mounted() && enabled()
  const threads = (project = path) => {
    const archived = new Set(links(app).filter(item => item.deleted).map(item => item.id))
    return manager.getChatThreads()?.list().filter(thread => thread.id === link?.id ||
      (thread.role === 'coordinator' && thread.project === project && !archived.has(thread.id))) ?? []
  }
  let chat = link && !link.deleted ? manager.getConversation(link.id) : undefined
  let past: readonly ChatItem[] = []
  function resolve(chatId: string, receiving?: ChatConversation, check?: 'read' | 'resume'): ConversationTarget | undefined {
    const project = receiving ? file.path : path
    const source = receiving ?? chat
    if (receiving) {
      if (manager?.getConversation(chatId) !== receiving || app.vault.getFileByPath(project) !== file) return
    } else if (!mounted() || (check !== 'read' && !enabled())) return
    const saved = check === 'resume' ? link : lookup(project)
    const known = threads(project)
    const thread = known[0]
    const run = chatId ? manager?.getRun(chatId) : undefined
    if (saved?.id !== link?.id || (saved?.sessionId && saved.sessionId !== thread?.sessionId) ||
        (saved && (saved.host !== host || saved.subjectId !== subjectId)) || known.length > 1 ||
        (thread && (thread.id !== chatId || thread.role !== 'coordinator' || thread.host !== host || thread.project !== project ||
          thread.bot || thread.task || thread.goal || (source?.sessionId && thread.sessionId !== source.sessionId))) ||
        (run && (run.origin?.role !== 'coordinator' || run.origin.project !== project || run.host !== host)) ||
        (source && source.host !== host)) return
    return { chatId, subjectId, host, role: 'coordinator', path: project, sessionId: thread?.sessionId ?? null,
      history: historyOf(source?.items ?? past) }
  }
  async function sessionOf(session: string | undefined, ai = host) {
    const source = manager?.getSessionHistory()
    if (!source || !session) return undefined
    const { folder, history } = source
    await history.refresh()
    const { items } = await history.page({ folder, only: new Set([threadKey(ai, session)]), limit: 1, archived: false })
    return items[0]?.host === ai && items[0].id === session ? items[0] : undefined
  }
  async function pastOf(session: string | undefined, ai = host): Promise<Partial<PastRecord>> {
    try {
      const item = await sessionOf(session, ai)
      return (item && await manager?.readPastChat(item)) || {}
    } catch { return {} }
  }
  let mode: NextMode | undefined
  if (link && !link.deleted && !chat?.items.length) {
    const found = await pastOf(resolve(link.id, undefined, 'read')?.sessionId ?? undefined)
    past = found.items ?? []
    mode = found.mode
  }
  const store = new ConversationStore(app.vault, app, resolve, mounted)
  const containerEl = createDiv({ cls: 'ai-chat ai-chat__chat ai-chat__body project-conversation' })
  const header = containerEl.createDiv('project-conversation__header')
  setIcon(header.createSpan({ attr: { 'aria-hidden': 'true' } }), 'folder')
  const name = projectDisplayName(plugin, file)
  header.createEl('strong', { text: name, attr: { title: name } })
  const messages = containerEl.createDiv({ cls: 'ai-chat__messages' })
  const reading = new WorkReading(messages)
  const atBottom = () => messages.scrollHeight - messages.clientHeight - messages.scrollTop < 48
  const nearEnd = () => atBottom() && !reading.paused()
  let atEnd = true
  messages.addEventListener('scroll', () => { atEnd = atBottom() })
  const archive = messages.createDiv()
  archive.addEventListener('toggle', () => { atEnd = atBottom() }, true)
  const hint = messages.createDiv('project-conversation__empty')
  drawChatGreeting(hint, name, t('projectConversation.greeting', 'What would you like to work on?'))
  const log = messages.createDiv({ cls: 'ai-chat__items', attr: { role: 'log' } })
  const status = messages.createDiv({ cls: 'ai-chat__end' })
  const rows = messages.createDiv({ cls: 'ai-chat__end ai-chat__queue' })
  const warning = containerEl.createDiv({ cls: 'project-conversation__warning', attr: { role: 'alert' } })
  const missingImage = containerEl.createDiv()
  const images = new Map<string, Extract<ChatAttachment, { kind: 'image' }>>()
  const notes = new Map<string, Map<string, TAbstractFile>>()
  let view: ConversationRecord | undefined
  let pending: string | undefined
  let discarding: string | undefined
  /** Why the row would have waited, had the person not been asked just then whether to discard it. */
  let heldMeanwhile: string | undefined
  let shownApplying: string | undefined
  let visibleSend: { phase: ChatConversation['phase']; bubble: HTMLElement; id: string; attempt: number } | undefined
  let off: (() => void) | undefined
  let readOnly = false
  let unsaved = false
  let stopAfterFailure = false
  let failed = false
  let disposed = false
  const compatible = (conversation: ChatConversation) =>
    typeof conversation.coordinatorSettings === 'function' && typeof conversation.commandList === 'function'
  function disconnected() {
    const session = link && !link.deleted ? resolve(link.id, undefined, 'read')?.sessionId : undefined
    return localChat(host, undefined, session ?? undefined, {
      cwd: manager?.getSessionHistory()?.folder ?? '', commandStore: new ChatCommandStore(app), chosenModes: new ChosenModes(app), mode,
    })
  }
  let local = disconnected()
  // One that is back after a restart is shown from its run, which has no permission.
  /** Nothing is connected while the permission it goes on in is looked up. */
  let learning: Promise<void> | undefined
  function learn(work: Promise<void>) {
    const own = learning = work.finally(() => { if (learning === own) learning = undefined })
  }
  function learnMode() {
    const back = chat ?? local
    const isUnknown = () => back.phase.kind === 'ended' && !back.nextMode && typeof back.goOnIn === 'function'
    const { sessionId } = back
    if (!sessionId || !manager?.nextModeOf || !isUnknown()) return
    // Not with the whole record, which can take long: what is sent waits for this.
    learn(sessionOf(sessionId).catch(() => undefined).then(async item => {
      const known = await manager.nextModeOf?.(item ?? { host, id: sessionId })
      if (known && isUnknown()) back.goOnIn(known)
    }))
  }
  learnMode()
  function connection(): ChatConnectionState {
    const phase = chat?.phase
    if (phase?.kind === 'opening' || (phase?.kind === 'setup' && phase.checking)) return { kind: 'connecting' }
    if (phase?.kind === 'signIn') return { kind: 'signIn' }
    if (phase?.kind === 'working' || phase?.kind === 'idle') return { kind: 'connected' }
    const source = chat ?? local
    return {
      kind: failed || phase?.kind === 'interrupted' || phase?.kind === 'setup' ? 'failed' : 'disconnected',
      connect: () => {
        if (disposed || readOnly || !current() || source !== (chat ?? local) || pending) return
        if (!link && (!resolve('') || !remember({ path, subjectId, host, id: crypto.randomUUID() }))) return fail()
        if (!link) return
        const target = resolve(link.id)
        if (!target) return fail(t('aiChat.unsent.destinationUnknown'))
        if (chat?.phase.kind === 'setup') {
          void chat.recheckSetup()
          return
        }
        open(target)
        for (const notify of windows) if (notify !== refresh) notify(link.id)
      },
    }
  }
  function options(): ChatComposerOptions {
    return {
      app, settings: plugin.settings, hosts: [host], catalog: manager?.getModelCatalog?.(),
      conversation: chat ?? local, connection: connection(), isOver: false, readOnly, manualQueue: true,
      recordsFolder: () => plugin.pathManager.getLogDataPath?.() ?? '',
      onOpenNewTab: () => {}, onDraft: edit, onSend: submit,
      canStopWithDraft: canStopHere,
      beforeStop: () => { pending = undefined; updateApplying() },
    }
  }
  const composer = new ChatComposer(containerEl, options(), () => {
    if (atEnd && !reading.paused()) messages.scrollTop = messages.scrollHeight
  })
  function canStopHere() {
    if (disposed || !attached()) return false
    if (!chat?.canStop && (!shownApplying || shownApplying !== applyingRow())) return false
    if (!readOnly) return true
    if (!stopAfterFailure || chat?.phase.kind !== 'working' || !link) return false
    try { return !!resolve(link.id, chat, 'read') } catch { return false }
  }
  function renderComposer() {
    composer.setOptions(options())
  }
  function restoredDraft() {
    const image = images.get('')
    const attachments: ChatAttachment[] = [...view?.draft?.notes ?? []]
    if (image && view?.draft?.needsImage) attachments.push(image)
    return { text: view?.draft?.text ?? '', attachments, hadImages: view?.draft?.needsImage && !image }
  }
  function imageButton(parent: HTMLElement, id: string) {
    const picker = parent.createEl('input', { type: 'file', attr: { hidden: '', accept: 'image/*' } })
    textButton(parent, images.get(id)?.name ?? t('aiChat.addImage'), () => { picker.value = ''; picker.click() }, 'ai-chat__queued-send')
    picker.addEventListener('change', () => {
      const image = picker.files?.[0]
      if (!image?.type.startsWith('image/') || readOnly || !current()) return
      if (image.size > 5 * 1024 * 1024) { showWarning(t('aiChat.imageTooLarge', '', { name: image.name })); return }
      if (pending === id) pending = undefined
      const reader = new FileReader()
      const before = view
      reader.onload = () => {
        if (!current() || readOnly || before !== view || !parent.contains(picker) || typeof reader.result !== 'string') return
        images.set(id, { kind: 'image', name: image.name, mimeType: image.type, data: reader.result.split(',')[1] })
        if (view) show({ status: 'editable', view })
      }
      reader.readAsDataURL(image)
    })
  }
  function updateHint() {
    hint.hidden = log.hasChildNodes() || status.hasChildNodes() || rows.hasChildNodes() ||
      warning.hasChildNodes() || archive.hasChildNodes() || !!link?.sessionId ||
      (!!link && !!manager?.getChatThreads()?.list().some(thread => thread.id === link?.id && thread.sessionId))
  }
  function showWarning(message: string) {
    warning.textContent = message
    updateHint()
  }
  function fail(message = t('aiChat.unsent.notSaved'), allowStop = false) {
    pending = undefined
    stopAfterFailure = allowStop
    showWarning(message)
    readOnly = true
    if (visibleSend) renderRows()
    updateApplying()
    renderComposer()
  }
  function showPrevious() {
    archive.empty()
    const reader = new ConversationStore(app.vault, app, () => undefined, mounted)
    for (const old of previous()) {
      const record = reader.open(old.id)
      const details = archive.createEl('details')
      details.createEl('summary', { text: t('aiChat.unsent.previous') })
      const transcript = details.createDiv()
      details.addEventListener('toggle', () => {
        const run = manager?.getRun(old.id)
        const items = run?.origin?.role === 'coordinator' && run.host === old.host && run.origin.project === old.path
          ? manager?.getConversation(old.id)?.items : undefined
        const matches = manager?.getChatThreads()?.list().filter(thread => thread.id === old.id)
        const thread = matches?.length === 1 ? matches[0] : undefined
        const session = old.sessionId ?? (thread?.role === 'coordinator' && thread.project === old.path &&
          thread.host === old.host && !thread.bot && !thread.task && !thread.goal ? thread.sessionId : undefined)
        void (items?.length ? Promise.resolve(items) : pastOf(session, old.host).then(found => found.items ?? [])).then(history => {
          const { rows, lastReplies } = workGroups(withoutPlans(history), false)
          const folds = new WorkRows().render(rows.filter((item): item is Work => item.kind === 'work'))
          for (const item of rows) {
            if (item.kind === 'work') transcript.append(folds.get(item)!)
            else if (item.kind === 'image') image(transcript, item)
            else if (item.kind === 'notice') transcript.createDiv({ cls: `ai-chat__notice is-${item.tone}`, text: item.text })
            else if (item.kind === 'user' || item.kind === 'reply') {
              transcript.createEl('pre', { text: item.text })
              if (lastReplies.has(item.id)) copyButton(transcript, () => item.text)
            }
          }
          atEnd = atBottom()
        })
      }, { once: true })
      if ('view' in record && record.view.target.subjectId === old.subjectId) {
        for (const row of record.view.rows) details.createEl('pre', { text: row.text })
        if (record.view.draft) details.createEl('pre', { text: record.view.draft.text })
      }
    }
    reader.close()
    updateHint()
  }
  function offerChoice(parent: HTMLElement, before: Link) {
    const select = (fresh: boolean) => {
      if (!mounted() || link !== before || !containerEl.contains(parent) || composer.draft.text !== (view?.draft?.text ?? '')) return
      const ai = enabled() ? host : replyOnlyHost(plugin.settings)
      if (ai !== 'claude' && ai !== 'codex') return
      if (!fresh && !resolve(before.id, undefined, 'resume')) {
        fail(t('aiChat.unsent.destinationUnknown'))
        offerChoice(warning, before)
        return
      }
      const next = choose(before, fresh ? ai : undefined)
      if (!next) return fail()
      if (fresh && chat?.phase.kind === 'working' && manager?.getConversation(before.id) === chat) {
        const run = manager.getRun(before.id)
        if (run?.origin?.role === 'coordinator' && run.origin.project === before.path && run.host === before.host) manager.stopRun(before.id)
      }
      refresh(next.id)
      for (const notify of windows) if (notify !== refresh) notify(next.id)
    }
    if (before.deleted && resolve(before.id, undefined, 'resume')) textButton(parent, t('aiChat.unsent.continuePrevious'), () => select(false))
    textButton(parent, t('aiChat.unsent.startNew'), () => select(true))
    updateHint()
  }
  function publish(result: ConversationResult) {
    if (!show(result) || !link) return false
    for (const notify of windows) if (notify !== refresh) notify(link.id)
    return true
  }
  function show(result: ConversationResult, keepInput = false) {
    if (result.status !== 'cleared' && result.status !== 'missing' && !('view' in result)) {
      fail(undefined, result.status === 'unsaved' || result.status === 'unavailable' || result.status === 'corrupt')
      return false
    }
    view = 'view' in result ? result.view : undefined
    if (!keepInput) composer.replaceDraft(restoredDraft())
    missingImage.empty()
    if (view?.draft?.needsImage && !images.has('')) {
      textButton(missingImage, t('aiChat.unsent.attachAgain'), () => edit(true))
    }
    for (const id of new Set([...images.keys(), ...notes.keys()])) if (id && !view?.rows.some(row => row.id === id)) {
      images.delete(id)
      notes.delete(id)
    }
    rows.empty()
    warning.empty()
    readOnly = false
    stopAfterFailure = false
    if (!resolve(link?.id ?? '') || result.status === 'targetChanged') fail(t('aiChat.unsent.destinationUnknown'))
    if (link && !enabled()) {
      fail(t('aiChat.chooseEnabledAgent'), true)
      offerChoice(warning, link)
    } else if (link?.sessionId && !link.deleted && !threads().length && result.status !== 'elsewhere') offerChoice(warning, link)
    if (result.status === 'elsewhere') {
      fail(t('aiChat.unsent.readOnly'))
      if (!keepInput) textButton(rows.createDiv('ai-chat__queue-send'), t('aiChat.takeOver'), () => publish(store.takeOver(result.view)))
    }
    if (keepInput) fail()
    if (chat && !compatible(chat) && !readOnly) fail(t('projectConversation.reload'))
    renderComposer()
    const remove = missingImage.querySelector('button')
    if (remove) remove.disabled = readOnly
    log.querySelectorAll<HTMLButtonElement>('.ai-chat__permission button').forEach(button => { button.disabled = readOnly })
    drawRows()
    return !readOnly
  }
  function applyingRow() {
    return chat?.phase.kind === 'idle' && !readOnly ? pending : undefined
  }
  function updateApplying() {
    if (shownApplying !== applyingRow()) {
      renderRows()
      renderComposer()
    }
  }
  function drawRows() {
    if (chat?.phase.kind === 'working' && warning.textContent === t('aiChat.unsent.projectOnHold')) warning.empty()
    if (!readOnly && chat?.phase.kind !== 'working' && view?.rows.some(row => row.state === 'unconfirmed') &&
        view.rows.some(row => row.state === 'waiting')) showWarning(t('aiChat.unsent.projectOnHold'))
    renderRows()
  }
  function isLastSaid(text: string) {
    const said = chat?.items.filter(item => item.kind === 'user') ?? []
    const last = said[said.length - 1]
    return last?.kind === 'user' && last.text.trim() === text.trim()
  }
  /** Obsidian was closed on it: what its AI has in its file comes after what was kept here. */
  function readInterrupted() {
    const reopened = chat
    if (!link || !reopened) return
    void manager?.readInterrupted?.(link.id)?.then(() => { if (!disposed && mounted() && chat === reopened) renderRows() })
  }
  function renderRows() {
    if (visibleSend && (visibleSend.phase !== chat?.phase || !log.contains(visibleSend.bubble))) visibleSend = undefined
    shownApplying = applyingRow()
    rows.querySelectorAll('.ai-chat__queued').forEach(el => el.remove())
    for (const row of view?.rows ?? []) {
      if (!readOnly && row.state === 'unconfirmed' && chat?.phase.kind === 'working' &&
          visibleSend?.id === row.id && visibleSend.attempt === row.attempt && visibleSend.bubble.textContent === row.text) continue
      const el = rows.createDiv({ cls: 'ai-chat__item ai-chat__queued' })
      const resend = row.state === 'unconfirmed'
      const sending = resend && chat?.phase.kind === 'working'
      const applying = shownApplying === row.id
      // Its AI has the same words last, and had something new since: they are above. Whether they are this message is not known.
      const isAbove = resend && !!chat?.isUntouched && isLastSaid(row.text) && view?.target.history !== historyOf(chat.items)
      const label = sending ? t('aiChat.sending') : resend ? t('aiChat.unsent.unconfirmed')
        : applying ? t('projectConversation.applying') : t('aiChat.held')
      el.createSpan({ cls: 'ai-chat__queued-label', text: label, attr: isAbove ? { title: row.text } : {} })
      if (!isAbove) el.createSpan({ cls: 'ai-chat__queued-text', text: row.text, attr: { title: row.text } })
      if (sending) continue
      if (applying) {
        const active = chat
        if (resend) el.createSpan({ cls: 'ai-chat__queued-label', text: t('projectConversation.applying') })
        textButton(el, t('projectConversation.dontSend'), () => {
          if (pending !== row.id || active !== chat) return
          pending = undefined
          draw()
        }, 'ai-chat__queued-send')
      }
      for (const note of row.notes ?? []) {
        const attached = notes.get(row.id)?.get(note.path)
        if (readOnly || (attached && attached === app.vault.getAbstractFileByPath(note.path))) {
          el.createSpan({ cls: 'ai-chat__queued-text', text: note.path, attr: { title: note.path } })
          continue
        }
        const title = t('aiChat.unsent.confirmNote', '', { path: note.path })
        const button = textButton(el, title, () => {
          const found = app.vault.getAbstractFileByPath(note.path)
          if (!(found instanceof (note.folder ? TFolder : TFile))) return
          void showConfirmModal(app, { title, message: row.text + '\n' + note.path }).then(ok => {
            if (!ok || readOnly || !view?.rows.includes(row) || !rows.contains(button) ||
                !current() || app.vault.getAbstractFileByPath(note.path) !== found) return
            notes.set(row.id, (notes.get(row.id) ?? new Map<string, TAbstractFile>()).set(note.path, found))
            show({ status: 'editable', view })
          })
        }, 'ai-chat__queued-send')
      }
      if (readOnly) continue
      if (row.needsImage) imageButton(el, row.id)
      if (resend || !applying) {
        textButton(el, resend ? t('aiChat.unsent.resend') : t('aiChat.sendNow'), () => start(row.id), 'ai-chat__queued-send')
      }
      textButton(el, t('aiChat.unsent.discardConfirm'), () => {
        const choice = view && store.discard(view, { rowId: row.id })
        if (choice?.status !== 'confirmDiscard') return fail()
        if (pending === row.id) discarding = row.id
        void showConfirmModal(app, { title: t('aiChat.unsent.discardTitle'), message: row.text, destructive: true })
          .then(ok => {
            if (discarding === row.id) discarding = undefined
            if (ok) {
              if (pending === row.id) pending = undefined
              if (publish(choice.confirm()) && heldMeanwhile) {
                chat?.holdOnce()
                showWarning(t('aiChat.notice.mode'))
              }
              heldMeanwhile = undefined
            } else if (pending === row.id) draw()
          })
      }, 'ai-chat__queued-send')
    }
    updateHint()
  }
  function edit(removeMissing = false) {
    if (readOnly || disposed || !attached()) return
    if (!isAiTaskFeatureAvailable(plugin) || !enabled()) {
      unsaved = true
      return fail(undefined, true)
    }
    const { text, attachments } = composer.draft
    const image = attachments.find(item => item.kind === 'image')
    const needsImage = !!image || (!removeMissing && !images.has('') && !!view?.draft?.needsImage)
    if (image) images.set('', image)
    else images.delete('')
    const files = new Map<string, TAbstractFile>()
    for (const note of attachments) {
      if (note.kind !== 'note') continue
      const known = view?.draft?.notes?.some(old => old.path === note.path)
      const file = known ? notes.get('')?.get(note.path) : app.vault.getAbstractFileByPath(note.path)
      if (file) files.set(note.path, file)
    }
    notes.set('', files)
    const draft = { text, attachments, needsImage }
    const thread = view ? undefined : threads()[0]
    const result = view ? store.edit(view, draft) : store.reserve(subjectId, draft, thread?.id, thread ? undefined : link?.id)
    if (result.status !== 'editable' && result.status !== 'cleared') {
      unsaved = true
      return fail(undefined, result.status === 'unsaved')
    }
    if (result.status === 'editable' && link?.id !== result.view.target.chatId) {
      if (!remember({ path, subjectId, host, id: result.view.target.chatId })) return fail()
    }
    publish(result)
  }
  function submit() {
    if (readOnly || !current() || disposed || !view?.draft || (!view.draft.text.trim() && !view.draft.needsImage && !view.draft.notes)) return false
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
    if (!publish(result) || result.status !== 'editable') return false
    if (result.view.rows.length === 1 && chat?.phase.kind !== 'working') start(result.view.rows[0].id)
    composer.focus()
    return true
  }
  function ready(rowId: string) {
    const row = view?.rows.find(item => item.id === rowId)
    if (!row) return false
    if (row.needsImage && !images.has(rowId)) {
      showWarning(t('aiChat.unsent.attachAgain'))
      return false
    }
    if (row.notes?.some(note => !notes.get(rowId)?.has(note.path) ||
        notes.get(rowId)?.get(note.path) !== app.vault.getAbstractFileByPath(note.path))) {
      if (view && !readOnly) show({ status: 'editable', view })
      showWarning(t('aiChat.unsent.attachmentsUnknown'))
      return false
    }
    return true
  }
  function start(rowId: string) {
    if (pending || !link || !view || readOnly || chat?.phase.kind === 'working') return
    const target = resolve(link.id)
    if (!ready(rowId)) return
    if (!target) return fail(t('aiChat.unsent.destinationUnknown'))
    if (view.rows.some(r => r.state === 'unconfirmed' && r.id !== rowId)) {
      showWarning(t('aiChat.unsent.projectOnHold'))
      return
    }
    open(target, rowId)
  }
  function open(target: ConversationTarget, rowId?: string) {
    if (!link) return
    if (learning) {
      void learning.then(() => { if (!disposed && !readOnly && current()) open(target, rowId) })
      return
    }
    const previous = chat && manager?.getConversation(link.id) === chat ? chat : undefined
    // One that ran since Obsidian was opened hands over its own.
    const before = chat ?? local
    const shown = before.isUntouched && before.sessionId && before.promisedMode && !before.promisedMode.isPicked ? before.nextMode : undefined
    let next: ChatConversation | undefined
    try { next = manager?.openCoordinator({ id: link.id, project: path, host, sessionId: target.sessionId ?? undefined }) }
    catch { next = undefined }
    failed = !next
    if (!next) {
      renderComposer()
      showWarning(t('aiChat.unsent.resumeFailed'))
      if (target.sessionId) offerChoice(warning, link)
      return
    }
    if (!compatible(next) || (previous && previous !== next && typeof next.resumeCoordinatorSettings !== 'function')) {
      return fail(t('projectConversation.reload'))
    }
    const settings = !chat || chat.phase.kind === 'ended' ? (chat ?? local).pendingSettings : undefined
    pending = rowId
    off?.()
    const asked = chat ?? local
    chat = next
    if (previous && previous !== next) next.resumeCoordinatorSettings(previous)
    else if (settings?.model !== undefined || settings?.thought_level !== undefined) next.setWantedSettings(settings)
    // A retry is held for what the chat before it was: the person saw no other permission since.
    if (next !== asked) {
      if (shown && typeof next.goOnIn === 'function') next.goOnIn(shown)
      else promiseMode(app, asked, next)
    }
    next.waitsElsewhere = () => !disposed && chat === next && !!pending
    off = next.onChange(draw)
    draw()
  }
  function permission(active: ChatConversation, item: Extract<ChatItem, { kind: 'permission' }>) {
    if (!link || item.answer !== undefined || active.phase.kind !== 'working') return
    const { id } = link
    const { sessionId } = active
    const run = manager?.getRun(id)
    const snapshot = JSON.stringify(item)
    const card = log.createDiv({ cls: 'ai-chat__card ai-chat__permission' })
    const plan = planLabels(active, item)
    card.createDiv({ text: t(plan ? 'projectConversation.planQuestion' : 'aiChat.permission.title') })
    if (!plan) card.createDiv({ text: toolTitle(item.title) })
    let known = !!item.title.trim()
    for (const part of item.content) {
      if (part.type === 'diff') card.createEl('pre', { text: part.path + '\n' + (part.oldText ?? '') + '\n→\n' + part.newText })
      else if (part.type === 'content' && part.content.type === 'text') card.createEl('pre', { cls: plan ? 'ai-chat__plain' : '', text: part.content.text })
      else known = false
    }
    for (const option of plan?.keys() ?? item.options) {
      if (hiddenPlanChoices.has(option.optionId)) continue
      const planChoice = active.host === 'claude' && option.kind === 'allow_always' &&
        ['exit-plan-auto', 'exit-plan-accept-edits'].includes(option.optionId)
      if (option.kind !== 'reject_once' && !(known && (option.kind === 'allow_once' || planChoice))) continue
      if (!option.optionId.trim() || item.options.filter(o => o.optionId === option.optionId).length !== 1) continue
      const action = t(option.kind === 'reject_once' ? 'aiChat.permission.reject' : 'aiChat.permission.allow')
      const detail = permissionText(option, item.options)
      const label = plan?.get(option) ?? (!detail || detail === action ? action : action + ' · ' + detail)
      const choice = textButton(card, label, () => {
        if (!run || !view || readOnly || !log.contains(card) || chat !== active || active.phase.kind !== 'working' ||
            !active.items.includes(item) || JSON.stringify(item) !== snapshot || !sessionId || active.sessionId !== sessionId ||
            manager?.getRun(id) !== run || manager.getConversation(id) !== active || run.sessionId !== sessionId ||
            link?.id !== id || view.target.chatId !== id || resolve(id)?.sessionId !== sessionId) return
        const latest = store.open(id)
        if (latest.status !== 'editable' || latest.view.revision !== view.revision) return fail()
        if (!show(latest, composer.draft.text !== (view.draft?.text ?? ''))) return
        card.empty()
        active.answer(item.id, option.optionId)
      })
      choice.disabled = readOnly
    }
    return card
  }
  let busy: { chat: ChatConversation; kind: string; active: boolean } | undefined
  const work = new WorkRows(reading)
  const drawn: { item: ChatItem; el?: HTMLElement; chat?: ChatConversation; owner?: Component; rendering?: Component }[] = []
  function trim(keep: number) {
    for (const row of drawn.splice(keep)) {
      row.rendering?.unload()
      row.owner?.unload()
      row.el?.remove()
    }
  }
  function draw() {
    if (disposed) return
    if (!mounted()) {
      if (stopAfterFailure && attached()) renderComposer()
      return
    }
    renderComposer()
    const source = withoutPlans(chat?.items.length ? chat.items : past)
    const follow = (reading.newQuestion(source) && atEnd) || nearEnd()
    const restore = readingPosition(messages, follow)
    const { rows: ordered, lastReplies, active } = workGroups(source, chat?.phase.kind === 'working')
    const groups = work.render(ordered.filter((item): item is Work => item.kind === 'work'))
    const items = ordered.filter((item): item is ChatItem => item.kind !== 'work')
    let keep = 0
    while (drawn[keep] && drawn[keep].item === items[keep] && (items[keep].kind !== 'permission' || !drawn[keep].el)) keep++
    // What came before these may be new, as when the file of the chat was read.
    const rest = new Set(items.slice(keep))
    const moved = new Map<ChatItem, typeof drawn[number]>()
    for (let i = drawn.length - 1; i >= keep; i--) {
      if (drawn[i].item.kind === 'reply' && rest.has(drawn[i].item)) moved.set(drawn[i].item, drawn.splice(i, 1)[0])
    }
    const before = drawn[keep]
    const update = items[keep]
    const streaming = chat && before?.chat === chat && before.item.kind === 'reply' &&
      update?.kind === 'reply' && before.item.id === update.id
    trim(streaming ? keep + 1 : keep)
    for (let i = keep; i < items.length; i++) {
      const item = items[i]
      const known = moved.get(item)
      if (known) { drawn[i] = known; continue }
      if (item.kind === 'permission') {
        drawn.push({ item, el: chat && permission(chat, item) })
        continue
      }
      const el = drawn[i]?.el ?? log.createDiv({ cls: 'ai-chat__item', attr: { 'data-kind': item.kind } })
      drawn[i] ??= { item, el, chat }
      if (item.kind === 'image') { image(el, item); continue }
      if (item.kind !== 'reply') {
        if (item.kind !== 'user' && item.kind !== 'notice') continue
        el.createDiv({ cls: item.kind === 'user' ? 'ai-chat__user-text' : 'ai-chat__reply', text: item.text })
        continue
      }
      const row = drawn[i]
      row.item = item
      row.rendering?.unload()
      const owner = new Component()
      row.rendering = owner
      owner.load()
      const next = createDiv({ cls: 'ai-chat__reply markdown-rendered' })
      void MarkdownRenderer.render(app, safeMarkdown(item.text), next, '', owner).catch(() => {
        next.textContent = item.text
      }).then(() => {
        if (!mounted() || !log.contains(el) || row.rendering !== owner) return
        const stick = nearEnd()
        const keepPosition = readingPosition(messages, stick)
        removeMarks(next)
        row.owner?.unload()
        row.owner = owner
        row.rendering = undefined
        const previous = el.querySelector('.ai-chat__reply')
        if (previous) previous.replaceWith(next)
        else el.prepend(next)
        keepPosition?.()
        if (stick) messages.scrollTop = messages.scrollHeight
      })
    }
    const elements: HTMLElement[] = []
    let index = 0
    for (const item of ordered) {
      if (item.kind === 'work') {
        elements.push(groups.get(item)!)
        continue
      }
      const row = drawn[index++]
      const el = row.el
      if (!el) continue
      if (item.kind === 'reply') {
        const actions = el.querySelector('.ai-chat__item-actions')
        if (!lastReplies.has(item.id)) actions?.remove()
        else if (!actions) copyButton(el.createDiv({ cls: 'ai-chat__item-actions' }),
          () => row.item.kind === 'reply' ? row.item.text : '')
      }
      elements.push(el)
    }
    arrange(log, elements)
    if (visibleSend && (!log.contains(visibleSend.bubble) || visibleSend.phase !== chat?.phase)) renderRows()
    restore?.()
    if (busy && busy.chat === chat && busy.kind === chat?.phase.kind && busy.active === active) {
      updateHint()
      if (follow) messages.scrollTop = messages.scrollHeight
      return
    }
    status.empty()
    if (busy?.kind === 'working' || chat?.phase.kind === 'working') drawRows()
    busy = undefined
    if (!chat) return updateHint()
    const phase = chat.phase
    if (phase.kind === 'opening' || phase.kind === 'working') {
      busy = { chat, kind: phase.kind, active }
      if (!active) workingRow(status, chat)
    } else {
      const asking = phase.kind === 'idle' && !!pending && pending === discarding
      const held = heldMeanwhile ?? chat.heldReason
      heldMeanwhile = asking ? held : undefined
      const row = asking ? undefined : pending
      if (row) pending = undefined
      if (phase.kind === 'signIn') signInCard(status, chat, phase, { openSetup })
      if (phase.kind === 'setup') setupCard(status, chat, phase, { openSetup })
      if (phase.kind === 'interrupted') {
        status.createDiv({ text: t(row ? 'aiChat.unsent.resumeFailed' : view?.rows.some(r => r.state === 'unconfirmed')
          ? 'aiChat.unsent.interruptedDelivery' : 'aiChat.interrupted.cause') })
        if (link && !readOnly && threads().length) offerChoice(status, link)
      }
      const notice = phase.kind === 'idle' && row ? held : undefined
      if (notice) {
        // What is sent next goes in the permission that is shown with it.
        chat.holdOnce()
        showWarning(notice)
      } else if (phase.kind === 'idle' && row && view && !readOnly && current() && ready(row) && settingsReady(chat, row)) {
        void deliver(chat, row, store.prepare(view, row, images.has(row)))
      }
    }
    updateApplying()
    updateHint()
    if (follow) messages.scrollTop = messages.scrollHeight
  }
  function settingsReady(active: ChatConversation, rowId: string) {
    const state = active.coordinatorSettings()
    if (state === 'ready') return true
    if (state === 'pending') {
      pending = rowId
      updateApplying()
    } else {
      showWarning(state === 'mode' ? t('aiChat.permissions.unconfirmed') :
        state === 'thought_level' ? t('aiChat.notice.effortUnavailable') :
        state === 'model' ? t('projectConversation.modelUnconfirmed') : t('aiChat.unsent.resumeFailed'))
    }
    return false
  }
  async function deliver(active: ChatConversation, rowId: string, result: ConversationResult) {
    const image = images.get(rowId)
    while (result.status === 'confirmHistory' || result.status === 'warnDuplicate') {
      const title = result.status === 'warnDuplicate' ? deliveryWarning() : t('aiChat.historyChanged')
      if (!await showConfirmModal(app, { title, message: view?.rows.find(row => row.id === rowId)?.text ?? '' })) return
      if (disposed || readOnly || !current() || chat !== active || active.phase.kind !== 'idle' ||
          image !== images.get(rowId) || !ready(rowId) || !settingsReady(active, rowId)) return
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
    const index = active.items.length
    if (!active.sendCoordinator({ text: row.text, attachments }, () => {
      if (!sessionId || active.sessionId !== sessionId || !link || link.id !== chatId ||
          manager?.getRun(chatId) !== run || (run && run.sessionId !== sessionId)) return
      try {
        const live = resolve(chatId, active)
        if (live?.sessionId !== sessionId) return
        const indexed = link.sessionId || remember({ ...link, path: live.path, sessionId })
        const saved = store.recordReceipt(target, { chatId, rowId, attempt, sessionId, previousHistory, history: live.history })
        if (saved.status === 'unsaved' || (!indexed && (resolve(chatId, active)?.sessionId !== sessionId ||
            !remember({ ...link, path: file.path, sessionId })))) fail()
      } catch { fail() }
    })) return showWarning(t('aiChat.unsent.resumeFailed'))
    // Only this view can tie a newly appended bubble to the exact attempt it just sent.
    const item = active.items[index]
    if (chat === active && active.phase.kind === 'working' && item?.kind === 'user' && item.text.trim() && item.text === row.text) {
      const bubble = drawn.find(entry => entry.chat === active && entry.item === item)?.el?.querySelector<HTMLElement>('.ai-chat__user-text')
      if (bubble) {
        visibleSend = { phase: active.phase, bubble, id: rowId, attempt }
        renderRows()
      }
    }
    reading.resume()
    atEnd = true
    messages.scrollTop = messages.scrollHeight
  }
  showPrevious()
  if (link?.deleted) {
    fail(enabled() ? '' : t('aiChat.chooseEnabledAgent'))
    offerChoice(warning, link)
  } else {
    show(link ? store.open(link.id) : { status: 'missing' })
  }
  function refresh(chatId: string) {
    try { reload(chatId) } catch { fail() }
  }
  function reload(chatId: string) {
    if (!mounted()) return
    const saved = lookup()
    if (!saved || saved.id !== chatId) return
    pending = undefined
    const switched = link?.deleted || saved.subjectId !== subjectId
    if (!switched && saved.host !== host) return
    const active = manager?.getConversation(chatId)
    link = saved
    subjectId = saved.subjectId
    unsaved ||= composer.draft.text !== (view?.draft?.text ?? '')
    if (switched) {
      host = saved.host
      chat = active
      mode = undefined
      local = disconnected()
      failed = false
      past = []
      images.clear()
      notes.clear()
      showPrevious()
    }
    const wasReadOnly = !switched && readOnly
    const latest = store.open(chatId)
    if (latest.status === 'elsewhere') { images.clear(); notes.clear() }
    show(latest, unsaved)
    if (switched && !active?.items.length && saved.sessionId && resolve(chatId)) {
      void pastOf(saved.sessionId).then(found => {
        if (link?.id !== chatId) return
        past = found.items ?? []
        mode = found.mode
        draw()
      })
    }
    if (switched) learnMode()
    if (switched || active !== chat) {
      off?.()
      chat = active
      off = (chat ?? local).onChange(draw)
      draw()
      readInterrupted()
    }
    if (!unsaved && wasReadOnly && latest.status === 'missing') fail(t('aiChat.unsent.readOnly'))
  }
  windows.add(refresh)
  const unsubscribe = store.onReceipt(id => { if (id === link?.id) refresh(id) })
  off = (chat ?? local).onChange(draw)
  draw()
  readInterrupted()
  return {
    containerEl,
    dispose() {
      disposed = true
      pending = undefined
      composer.destroy()
      windows.delete(refresh)
      unsubscribe()
      off?.()
      trim(0)
      store.close()
    },
  }
}
