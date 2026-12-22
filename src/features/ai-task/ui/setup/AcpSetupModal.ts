import { Modal, Platform, type App } from 'obsidian'
import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import { getAiAgent } from '@/features/ai-task/agents'
import { getEnabledAiHosts } from '@/features/ai-task/config/enabledAgents'
import { acpSetupItems, isAcpReady, type AcpSetupItem, type AcpSetupState } from '@/features/ai-task/acp/acpSetup'
import { acpSetupGuide, type SetupPlatform } from '@/features/ai-task/acp/acpSetupGuide'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import type { ChatSetupCheck } from '@/features/ai-task/services/AiTaskManager'
import type { AiTaskHost } from '@/features/ai-task/types'
import type { TaskChuteSettings } from '@/types'
import { renderAiAgentIcon } from '../agentIcons'
import { copyButton, textButton } from '../chat/chatDom'
import { setupItemName } from './setupWording'

export interface AcpSetupModalOptions {
  settings: TaskChuteSettings
  check: ChatSetupCheck
  /** Runs the sign-in in the browser; `signal` ends it. */
  signIn(host: AiTaskHost, signal: AbortSignal): Promise<void>
  host: AiTaskHost
  /** Opens the settings where the place of a program is chosen. */
  openSettings(): void
  /** Called when the window closes; `ready` tells whether `host` had everything then. */
  onDone?(host: AiTaskHost, ready: boolean): void
}

const STATE_ICONS: Record<AcpSetupState['kind'], string> = {
  waiting: 'circle',
  checking: 'loader',
  ok: 'circle-check',
  missing: 'circle-x',
  outdated: 'circle-x',
  failed: 'circle-x',
  signedOut: 'circle-x',
  unknown: 'circle-help',
}

/** What an AI needs before it can chat, checked while it is open, with the commands for this computer. */
export class AcpSetupModal extends Modal {
  private host: AiTaskHost
  private items: readonly AcpSetupItem[] = []
  private readonly found = new Map<AiTaskHost, readonly AcpSetupItem[]>()
  private checking = false
  private signingIn: AbortController | null = null
  private signInError = ''
  /** Bumped by each check, so that the one of another AI is not shown. */
  private generation = 0
  private tabsEl!: HTMLElement
  private listEl!: HTMLElement
  private footerEl!: HTMLElement

  constructor(
    app: App,
    private readonly options: AcpSetupModalOptions,
  ) {
    super(app)
    this.host = options.host
  }

  onOpen(): void {
    this.modalEl.addClass('ai-setup')
    this.setTitle(t('aiSetup.title', 'ACP setup'))
    this.tabsEl = this.contentEl.createDiv({ cls: 'ai-setup__tabs', attr: { role: 'tablist' } })
    this.listEl = this.contentEl.createDiv({ cls: 'ai-setup__list' })
    this.footerEl = this.contentEl.createDiv({ cls: 'ai-setup__footer' })
    this.show(this.host)
  }

  onClose(): void {
    this.generation += 1
    this.signingIn?.abort()
    this.contentEl.empty()
    const { host } = this.options
    const items = this.found.get(host)
    this.options.onDone?.(host, items !== undefined && isAcpReady(items))
  }

  private show(host: AiTaskHost): void {
    this.signingIn?.abort()
    this.signingIn = null
    this.host = host
    this.items = acpSetupItems(host).map((id) => ({ id, state: { kind: 'waiting' } }))
    this.renderTabs()
    void this.check()
  }

  private async check(): Promise<void> {
    this.generation += 1
    const { generation, host } = this
    this.found.delete(host)
    this.checking = true
    this.signInError = ''
    const show = (items: readonly AcpSetupItem[]): void => {
      if (generation !== this.generation) return
      this.items = items
      this.renderItems()
    }
    this.renderItems()
    try {
      const items = await this.options.check(host, show)
      this.found.set(host, items)
      if (generation !== this.generation) return
      this.checking = false
      show(items)
    } catch (error) {
      if (generation !== this.generation) return
      this.checking = false
      const message = error instanceof Error ? error.message : String(error)
      show(this.items.map((item, index) => (index === 0 ? { ...item, state: { kind: 'failed', message } } : item)))
    }
  }

  private async signIn(): Promise<void> {
    const signing = new AbortController()
    this.signingIn = signing
    this.signInError = ''
    this.renderItems()
    let problem = ''
    try {
      await this.options.signIn(this.host, signing.signal)
    } catch (error) {
      problem = (error instanceof Error && error.message) || t('aiChat.signIn.failed', 'Could not sign in.')
    }
    if (this.signingIn !== signing) return
    this.signingIn = null
    if (!problem) {
      await this.check()
      return
    }
    this.signInError = problem
    this.renderItems()
  }

  private cancelSignIn(): void {
    this.signingIn?.abort()
    this.signingIn = null
    this.renderItems()
  }

  private renderTabs(): void {
    this.tabsEl.empty()
    const enabled = getEnabledAiHosts(this.options.settings)
    for (const host of enabled.includes(this.host) ? enabled : [this.host, ...enabled]) {
      const tab = textButton(this.tabsEl, '', () => {
        if (host !== this.host) this.show(host)
      }, 'ai-setup__tab')
      tab.setAttr('role', 'tab')
      tab.setAttr('aria-selected', String(host === this.host))
      renderAiAgentIcon(tab, host, 16)
      tab.createSpan({ text: chatAgentName(host) })
    }
  }

  private renderItems(): void {
    this.listEl.empty()
    for (const item of this.items) this.renderItem(item)
    this.footerEl.empty()
    const button = textButton(this.footerEl, t('aiSetup.recheck', 'Check again'), () => void this.check())
    button.disabled = this.checking || this.signingIn !== null
  }

  private renderItem({ id, state }: AcpSetupItem): void {
    const row = this.listEl.createDiv({ cls: `ai-setup__item is-${state.kind}`, attr: { 'data-item': id } })
    createIconSpan(row, STATE_ICONS[state.kind], 'ai-setup__state')
    const body = row.createDiv({ cls: 'ai-setup__body' })
    const head = body.createDiv({ cls: 'ai-setup__name' })
    head.createSpan({ text: setupItemName(this.host, id) })
    if (state.kind === 'ok' && state.version) head.createSpan({ cls: 'ai-setup__version', text: `v${state.version}` })

    const chosen = id === 'cli' ? this.chosenPath() : ''
    const detail = detailOf(state, chosen !== '')
    if (detail) body.createDiv({ cls: 'ai-setup__detail', text: detail })
    if (state.kind === 'missing' && chosen) body.createDiv({ cls: 'ai-setup__path', text: chosen })
    if (state.kind !== 'missing' && state.kind !== 'outdated' && state.kind !== 'signedOut') return

    const { command, link } = acpSetupGuide(this.host, id, state.kind, currentPlatform())
    if (command) {
      const line = body.createDiv({ cls: 'ai-setup__command' })
      line.createEl('code', { text: command })
      copyButton(line, () => command)
    }
    if (state.kind === 'signedOut') this.renderSignIn(body)
    const choosable = id === 'cli' && state.kind === 'missing'
    if (!link && !choosable) return
    const actions = body.createDiv({ cls: 'ai-setup__actions' })
    if (link) actions.createEl('a', { cls: 'external-link', text: t('aiSetup.guide', 'How to install'), href: link })
    if (choosable) {
      textButton(actions, t('aiSetup.choosePath', 'Choose its place'), () => {
        this.close()
        this.options.openSettings()
      })
    }
  }

  private renderSignIn(body: HTMLElement): void {
    if (this.signInError) body.createDiv({ cls: 'ai-setup__problem', text: this.signInError })
    if (this.signingIn) body.createDiv({ cls: 'ai-setup__detail', text: t('aiChat.signIn.waiting', 'Continue in your browser.') })
    const actions = body.createDiv({ cls: 'ai-setup__actions' })
    if (this.signingIn) textButton(actions, t('aiChat.cancel', 'Cancel'), () => this.cancelSignIn())
    else textButton(actions, t('aiChat.signIn.button', 'Sign in'), () => void this.signIn(), 'mod-cta')
  }

  /** The place of the AI's CLI chosen in the settings. */
  private chosenPath(): string {
    const path = this.options.settings[getAiAgent(this.host).pathSetting.key]
    return typeof path === 'string' ? path.trim() : ''
  }
}

function detailOf(state: AcpSetupState, chosen: boolean): string {
  switch (state.kind) {
    case 'checking':
      return t('aiSetup.checking', 'Checking…')
    case 'missing':
      return chosen
        ? t('aiSetup.missingChosen', 'Not at the place chosen in the settings.')
        : t('aiSetup.missing', 'Not found on this computer.')
    case 'outdated':
      return t('aiSetup.outdated', 'Version {version} was found. {required} or newer is needed.', {
        version: `v${state.version}`,
        required: state.required.replace(/(?:\.0)+$/u, ''),
      })
    case 'failed':
      return state.message || t('aiSetup.failed', 'It did not start.')
    case 'signedOut':
      return t('aiSetup.signedOut', 'Not signed in.')
    case 'unknown':
      return t('aiSetup.unknown', 'Shows when you send a message.')
    default:
      return ''
  }
}

function currentPlatform(): SetupPlatform {
  if (Platform.isWin) return 'windows'
  return Platform.isMacOS ? 'mac' : 'linux'
}
