import { Platform, type App } from 'obsidian'
import { AcpSetupModal, type AcpSetupModalOptions } from '@/features/ai-task/ui/setup/AcpSetupModal'
import { acpSetupItems, type AcpSetupItem, type AcpSetupItemId, type AcpSetupState } from '@/features/ai-task/acp/acpSetup'
import type { AiTaskHost } from '@/features/ai-task/types'
import { DEFAULT_SETTINGS } from '@/settings/defaults'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function items(host: AiTaskHost, states: Partial<Record<AcpSetupItemId, AcpSetupState>> = {}): AcpSetupItem[] {
  return acpSetupItems(host).map((id) => ({ id, state: states[id] ?? { kind: 'ok' } }))
}

async function opened(states: Partial<Record<AcpSetupItemId, AcpSetupState>>, over: Partial<AcpSetupModalOptions> = {}) {
  let now = states
  const options = {
    settings: { ...DEFAULT_SETTINGS },
    host: 'claude' as const,
    check: jest.fn((host: AiTaskHost) => Promise.resolve(items(host, now))),
    signIn: () => Promise.resolve(),
    openSettings: jest.fn(),
    onDone: jest.fn(),
    ...over,
  }
  const modal = new AcpSetupModal({} as App, options)
  modal.open()
  await flush()
  const el = modal.contentEl
  const row = (id: AcpSetupItemId) => el.querySelector<HTMLElement>(`[data-item="${id}"]`)
  const press = async (name: string) => {
    const found = Array.from(el.querySelectorAll('button')).find(({ textContent }) => textContent === name)
    if (!found) throw new Error(`No button "${name}" in ${el.textContent}`)
    found.click()
    await flush()
  }
  return { modal, options, el, row, press, becomes: (next: typeof states) => void (now = next) }
}

describe('AcpSetupModal', () => {
  afterEach(() => {
    Object.assign(Platform, { isWin: false, isMacOS: false })
  })

  test.each([
    ['isMacOS', 'curl -fsSL https://claude.ai/install.sh | bash'],
    ['isWin', 'irm https://claude.ai/install.ps1 | iex'],
  ])('shows the command of this computer only (%s)', async (os, command) => {
    Object.assign(Platform, { [os]: true })
    const { row, el } = await opened({ cli: { kind: 'missing' }, start: { kind: 'waiting' }, signIn: { kind: 'waiting' } })
    expect(row('cli')?.querySelector('code')?.textContent).toBe(command)
    expect(el.querySelectorAll('code')).toHaveLength(1)
    expect(row('adapter')?.textContent).toBe('ACP adapter (claude-agent-acp)')
    // What waits for the one before it has only its circle.
    expect(row('start')?.querySelector('.ai-setup__detail')).toBeNull()
  })

  test('shows an agent’s own words when it does not start', async () => {
    const { row } = await opened({ start: { kind: 'failed', message: 'bad config' } })
    expect(row('start')?.textContent).toContain('bad config')
  })

  test('checks again, and tells the chat that all is there', async () => {
    const { press, becomes, options, modal } = await opened({ adapter: { kind: 'missing' } })
    becomes({})
    await press('Check again')
    expect(options.check).toHaveBeenCalledTimes(2)
    modal.close()
    expect(options.onDone).toHaveBeenCalledWith('claude', true)
  })

  test('signs in and checks what comes of it', async () => {
    const signIn = jest.fn(() => Promise.resolve())
    const { press, becomes, row } = await opened({ signIn: { kind: 'signedOut' } }, { signIn })
    expect(row('signIn')?.querySelector('code')?.textContent).toBe('claude auth login')
    signIn.mockRejectedValueOnce(new Error('denied'))
    await press('Sign in')
    expect(row('signIn')?.textContent).toContain('denied')
    becomes({})
    await press('Sign in')
    expect(row('signIn')?.classList.contains('is-ok')).toBe(true)
  })

  test('a sign-in in the browser ends with Cancel, and with the window', async () => {
    const signals: AbortSignal[] = []
    const signIn = (_host: AiTaskHost, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<void>(() => undefined)
    }
    const { press, modal } = await opened({ signIn: { kind: 'signedOut' } }, { signIn })
    await press('Sign in')
    await press('Cancel')
    expect(signals[0].aborted).toBe(true)
    await press('Sign in')
    modal.close()
    expect(signals[1].aborted).toBe(true)
  })

  test('an answer about another AI does not show', async () => {
    let answer: (found: AcpSetupItem[]) => void = () => undefined
    const check = (host: AiTaskHost) =>
      host === 'claude' ? new Promise<AcpSetupItem[]>((resolve) => { answer = resolve }) : Promise.resolve(items(host))
    const { el, row } = await opened({}, { check })
    Array.from(el.querySelectorAll<HTMLElement>('[role="tab"]')).find(({ textContent }) => textContent?.includes('Codex'))?.click()
    await flush()
    answer(items('claude', { cli: { kind: 'missing' } }))
    await flush()
    expect(row('cli')).toBeNull()
    expect(row('adapter')?.classList.contains('is-ok')).toBe(true)
  })
})
