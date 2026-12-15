import { TFile, setIcon } from 'obsidian'
import { t, type TranslationKey } from '@/i18n'
import { renderProUpgradePrompt } from '@/features/license/ui/ProUpgradePrompt'
import type { CenterSlotContext } from '@/features/command-center/centerSlots'
import { AUTOMATIONS } from '../automations'
import { MANAGER_BOT, isMothership, localMachineId, type ManagerBot } from '../ManagerBot'
import type { InboxItem } from '../ItemsInbox'

function when(date: Date | null): string {
  if (!date) return '—'
  const now = new Date()
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return t('bot.today', 'Today {time}', { time })
  if (days === 1) return t('bot.tomorrow', 'Tomorrow {time}', { time })
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`
}

function iconButton(parent: HTMLElement, icon: string, label: string, testId: string): HTMLButtonElement {
  const button = parent.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': label, 'data-testid': testId } })
  setIcon(button, icon)
  return button
}

/**
 * LEV-502: the manager bot's home in the command center — its cards waiting
 * for an answer, its suggestions ("Make it a task"), its automations (on/off,
 * next run, run now) and its recent runs.
 */
export async function renderBotHome(slot: HTMLElement, ctx: CenterSlotContext, bot: ManagerBot): Promise<void> {
  const token = String(Math.random())
  slot.dataset.renderToken = token
  const items = bot.inbox.list().filter((item) => item.bot === MANAGER_BOT)
  const bodies = new Map<string, string>()
  for (const item of items) {
    const file = ctx.app.vault.getAbstractFileByPath(item.path)
    if (file instanceof TFile) {
      const text = await ctx.app.vault.cachedRead(file)
      bodies.set(item.path, text.replace(/^---[\s\S]*?\n---\n?/u, '').trim())
    }
  }
  if (slot.dataset.renderToken !== token) return
  slot.empty()
  const root = slot.createDiv({ cls: 'tc-bot', attr: { 'data-testid': 'tc-bot-home' } })

  const head = root.createDiv({ cls: 'tc-pw__head' })
  head.createEl('h2', { cls: 'tc-pw__title', text: `🤖 ${t('bot.manager.name', 'Manager')}` })
  for (const [name, label] of [
    ['SOUL.md', t('bot.openSoul', 'Open its character (SOUL.md)')],
    ['MEMORY.md', t('bot.openMemory', 'Open its memory (MEMORY.md)')],
  ] as const) {
    const button = iconButton(head, name === 'SOUL.md' ? 'pencil' : 'brain', label, `tc-bot-open-${name}`)
    button.addEventListener('click', () => {
      void bot.ensureFolder().then(() => {
        const file = bot.file(name)
        if (file) void ctx.app.workspace.getLeaf('tab').openFile(file)
      })
    })
  }

  const plugin = ctx.plugin
  if (!plugin.aiTaskManager) {
    renderProUpgradePrompt(root, {
      app: ctx.app,
      pluginId: plugin.manifest.id,
      message: t('bot.pro', 'Bots that look after your day need TaskChute Plus Pro.'),
    })
  } else if (!isMothership(plugin)) {
    const note = root.createDiv({ cls: 'tc-bot__mothership' })
    note.createSpan({ text: t('bot.notMothership', 'Bots run on one computer only.') })
    const make = note.createEl('button', { cls: 'mod-cta', text: t('bot.makeMothership', 'Run them on this computer'), attr: { type: 'button', 'data-testid': 'tc-bot-make-mothership' } })
    make.addEventListener('click', () => {
      plugin.settings.activeRunnerMachineId = localMachineId(ctx.app)
      void plugin.saveSettings().then(() => ctx.view.refresh())
    })
  }

  // Cards: decisions waiting for the owner.
  const cards = items.filter((item) => item.kind === 'card' && (item.status === 'needs_you' || item.reply))
  const cardBox = root.createDiv({ cls: 'tc-pw__section', attr: { 'data-testid': 'tc-bot-cards' } })
  cardBox.createEl('h4', { text: `🗂 ${t('bot.cards', 'For you')}` })
  if (cards.length === 0) cardBox.createDiv({ cls: 'tc-pw__empty', text: '—' })
  for (const item of cards.slice(0, 8)) renderCard(cardBox, item, bodies.get(item.path) ?? '', bot, ctx)

  // Suggestions: next moves the owner can turn into tasks.
  const suggestions = items.filter((item) => item.kind === 'suggestion' && item.status === 'needs_you')
  const sugBox = root.createDiv({ cls: 'tc-pw__section', attr: { 'data-testid': 'tc-bot-suggestions' } })
  sugBox.createEl('h4', { text: `💡 ${t('bot.suggestions', 'Next moves')}` })
  if (suggestions.length === 0) sugBox.createDiv({ cls: 'tc-pw__empty', text: '—' })
  for (const item of suggestions.slice(0, 6)) {
    const row = sugBox.createDiv({ cls: 'tc-bot__suggestion', attr: { 'data-testid': 'tc-bot-suggestion' } })
    const text = row.createDiv({ cls: 'tc-bot__suggestion-text' })
    text.createDiv({ cls: 'tc-bot__card-title', text: item.title })
    const reason = bodies.get(item.path)
    if (reason) text.createDiv({ cls: 'tc-bot__card-body', text: reason })
    const make = row.createEl('button', { cls: 'tc-bot__make', attr: { type: 'button', 'data-testid': 'tc-bot-make-task' } })
    setIcon(make.createSpan({ cls: 'tc-pw__go-icon' }), 'plus')
    make.createSpan({ text: t('bot.makeTask', 'Make it a task') })
    make.addEventListener('click', () => void bot.makeTask(item).then(() => ctx.view.refresh()))
    const dismiss = iconButton(row, 'x', t('bot.dismiss', 'Dismiss'), 'tc-bot-dismiss')
    dismiss.addEventListener('click', () => void bot.inbox.update(item.path, { status: 'dismissed' }).then(() => ctx.view.refresh()))
  }

  // Automations: on/off, next run, run now.
  const autoBox = root.createDiv({ cls: 'tc-pw__section', attr: { 'data-testid': 'tc-bot-automations' } })
  autoBox.createEl('h4', { text: `⏱ ${t('bot.automations', 'Automations')}` })
  for (const def of AUTOMATIONS) {
    const row = autoBox.createDiv({ cls: 'tc-bot__automation', attr: { 'data-automation': def.id } })
    const toggle = row.createEl('input', { attr: { type: 'checkbox', 'aria-label': t(def.labelKey as TranslationKey, def.label) } })
    toggle.checked = bot.isEnabled(def.id)
    toggle.addEventListener('change', () => void bot.setEnabled(def.id, toggle.checked).then(() => ctx.view.refresh()))
    row.createSpan({ cls: 'tc-bot__automation-name', text: t(def.labelKey as TranslationKey, def.label) })
    row.createSpan({
      cls: 'tc-bot__automation-next',
      text: bot.isEnabled(def.id) ? when(bot.nextRun(def.id)) : t('bot.off', 'Off'),
    })
    const now = iconButton(row, 'play', t('bot.runNow', 'Run now'), `tc-bot-run-${def.id}`)
    now.disabled = !plugin.aiTaskManager
    now.addEventListener('click', () => {
      now.disabled = true
      now.addClass('is-running')
      void bot.run(def.id).then(() => ctx.view.refresh())
    })
  }

  // Recent runs.
  const runs = bot.recentRuns()
  const runBox = root.createDiv({ cls: 'tc-pw__section', attr: { 'data-testid': 'tc-bot-runs' } })
  runBox.createEl('h4', { text: `🧾 ${t('bot.runs', 'Recent runs')}` })
  if (runs.length === 0) runBox.createDiv({ cls: 'tc-pw__empty', text: '—' })
  for (const run of runs) {
    const row = runBox.createDiv({ cls: 'tc-pw__material' })
    row.createSpan({ cls: 'tc-pw__thread-date', text: when(run.at ? new Date(run.at) : null) })
    row.createSpan({ cls: 'tc-pw__thread-text', text: run.summary })
    row.addEventListener('click', () => void ctx.app.workspace.openLinkText(run.path, '', false))
  }
}

function renderCard(parent: HTMLElement, item: InboxItem, body: string, bot: ManagerBot, ctx: CenterSlotContext): void {
  const card = parent.createDiv({ cls: `tc-bot__card is-${item.status}`, attr: { 'data-testid': 'tc-bot-card' } })
  card.createDiv({ cls: 'tc-bot__card-title', text: item.title })
  if (body) card.createDiv({ cls: 'tc-bot__card-body', text: body })
  if (item.status === 'needs_you') {
    const choices = card.createDiv({ cls: 'tc-bot__choices' })
    for (const choice of item.choices) {
      const button = choices.createEl('button', { text: choice, attr: { type: 'button', 'data-testid': 'tc-bot-choice' } })
      button.addEventListener('click', () => {
        void bot.inbox.answer(item.path, choice).then(async () => {
          ctx.view.refresh()
          await bot.deliverAnswers()
          ctx.view.refresh()
        })
      })
    }
    return
  }
  const answer = card.createDiv({ cls: 'tc-bot__answer' })
  answer.createSpan({ cls: 'tc-bot__answer-you', text: `✓ ${item.answer ?? ''}` })
  if (item.reply) answer.createDiv({ cls: 'tc-bot__reply', text: `🤖 ${item.reply}`, attr: { 'data-testid': 'tc-bot-reply' } })
}
