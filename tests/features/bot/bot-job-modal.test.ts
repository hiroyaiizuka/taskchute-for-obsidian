import type { App } from 'obsidian'
import { ChatCommandStore } from '@/features/ai-task/chat/ChatCommandStore'
import {
  isSkipPermissionsAllowedOnThisDevice,
  setSkipPermissionsAllowedOnThisDevice,
} from '@/features/ai-task/services/AiSkipPermissionsConsent'
import { BotStore, JobNameTakenError } from '@/features/bot/BotStore'
import { readJobChanges } from '@/features/bot/botJobChange'
import { BOT_SKIP_CONSENT_STORAGE_KEY,
  effectiveJobPermission,
  maySkipPermissions,
} from '@/features/bot/botSkipConsent'
import type { Bot, BotJob } from '@/features/bot/botTypes'
import { BotJobModal } from '@/features/bot/ui/BotJobModal'
import type { TaskChuteSettings } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { setObsidianLanguage } from '@tests/utils/locale'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) =>
    jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

jest.mock('@/ui/modals/ConfirmModal', () => ({
  showConfirmModal: jest.fn(),
}))

const confirmModal = jest.mocked(showConfirmModal)

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn()
})

beforeEach(() => {
  confirmModal.mockReset()
  setObsidianLanguage('en')
})

afterEach(() => {
  setObsidianLanguage('en')
  document.body.replaceChildren()
})

async function createEnv(settings: Partial<TaskChuteSettings> = {}, cwd = '/vault') {
  const vault = new BotVault()
  const storage = new Map<string, unknown>()
  const storeHolder: { store?: BotStore } = {}
  const app = Object.assign(vault.app, {
    loadLocalStorage: (key: string) => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => {
      if (value === null || value === undefined) storage.delete(key)
      else storage.set(key, JSON.parse(JSON.stringify(value)))
    },
    plugins: {
      plugins: {
        'taskchute-plus': {
          settings: {
            aiTaskEnabled: true,
            ...settings,
          },
          get bots() {
            return storeHolder.store ? { store: storeHolder.store } : undefined
          },
        },
      },
    },
  }) as App
  Object.assign(app.vault, {
    adapter: { getBasePath: () => cwd },
  })
  const store = new BotStore(app, vault.paths)
  storeHolder.store = store
  const bot = await store.create('Course', [])
  const commandStore = new ChatCommandStore(app)
  return { vault, storage, app, store, bot, commandStore }
}

function openScheduleModal(app: App, store: BotStore, bot: Bot, job?: BotJob) {
  const savedInputs: unknown[] = []
  const openNote = jest.fn()
  const modal = new BotJobModal(app, {
    job,
    botId: bot.id,
    openNote,
    save: async (input) => {
      savedInputs.push(input)
      try {
        const latestBot = store.bot(bot.id) ?? bot
        if (!job) return await store.addJob(latestBot, { ...input, on: true })
        await store.changeJob(latestBot, job, input, true)
        return store.bot(bot.id)!.jobs.find((entry) => entry.id === job.id)!
      } catch (error) {
        if (error instanceof JobNameTakenError) return false
        throw error
      }
    },
  })
  modal.open()
  const root = document.querySelector<HTMLElement>('.bot-job-modal')!
  return { modal, root, savedInputs, openNote }
}

function wayButton(root: HTMLElement, way: 'look' | 'ai-task'): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>(`[data-way="${way}"]`)
  if (!button) throw new Error(`missing way button: ${way}`)
  return button
}

async function submitForm(root: HTMLElement): Promise<void> {
  const form = root.querySelector<HTMLFormElement>('form')!
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

describe('BotJobModal AI schedule form', () => {
  test('renders fields in order, defaults new and look schedules to look, and offers only Claude Code and Codex with keyboard and screen-reader labels', async () => {
    const { app, store, bot } = await createEnv({
      aiTaskEnabledHosts: ['claude', 'codex', 'cursor', 'antigravity'],
    })
    const { root } = openScheduleModal(app, store, bot)

    expect(wayButton(root, 'look').getAttribute('aria-pressed')).toBe('true')
    expect(wayButton(root, 'ai-task').getAttribute('aria-pressed')).toBe('false')
    const aiSection = root.querySelector<HTMLElement>('.bot-job-modal__ai')!
    expect(aiSection).not.toBeNull()
    expect(aiSection.hidden).toBe(true)

    // Keyboard navigation switches between the two mode cards.
    wayButton(root, 'look').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    )
    expect(wayButton(root, 'ai-task').getAttribute('aria-pressed')).toBe('true')
    expect(aiSection.hidden).toBe(false)

    // Only Claude Code and Codex are offered in schedules.
    const cards = Array.from(root.querySelectorAll<HTMLButtonElement>('.ai-task-agent-card'))
    expect(cards.map((card) => card.dataset.aiHost)).toEqual(['claude', 'codex'])

    // Verify field order inside the form: Name -> How it works -> AI controls -> What to do -> Days -> Times.
    const nameInput = root.querySelector<HTMLInputElement>('input[type="text"]')!
    const ways = root.querySelector<HTMLElement>('.bot-job-modal__ways')!
    const agentField = root.querySelector<HTMLElement>('.ai-task-agent-grid')!
    const modelTrigger = root.querySelector<HTMLElement>('.ai-task-model-select')!
    const reasoningSelect = root.querySelector<HTMLElement>('.ai-task-reasoning-mode')!
    const execSelect = root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
    const promptInput = root.querySelector<HTMLTextAreaElement>('textarea')!
    const daysRow = root.querySelector<HTMLElement>('.bot-job-modal__days')!
    const timesRow = root.querySelector<HTMLElement>('.bot-job-modal__times')!
    const ordered = [
      nameInput,
      ways,
      agentField,
      modelTrigger,
      reasoningSelect,
      execSelect,
      promptInput,
      daysRow,
      timesRow,
    ]
    for (let i = 0; i < ordered.length - 1; i += 1) {
      expect(
        ordered[i].compareDocumentPosition(ordered[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    }

    // Default execution mode is auto, with accessible labels and a 1-line description.
    expect(execSelect.value).toBe('auto')
    expect(execSelect.getAttribute('aria-labelledby')).toBeTruthy()
    expect(execSelect.getAttribute('aria-describedby')).toBeTruthy()
    const desc = root.querySelector<HTMLElement>('.bot-job-modal__mode-desc')!
    expect(desc.textContent).toBe('Claude decides when to allow actions.')
    root.querySelector<HTMLButtonElement>('.modal-close-button')!.click()

    // Existing look and memory schedules also open on "Look and ask".
    for (const existing of store.bot(bot.id)!.jobs) {
      const opened = openScheduleModal(app, store, bot, existing)
      expect(wayButton(opened.root, 'look').getAttribute('aria-pressed')).toBe('true')
      expect(opened.root.querySelector<HTMLElement>('.bot-job-modal__ai')?.hidden).toBe(true)
      opened.modal.close()
    }
  })

  test('round-trips all 3 execution modes, shows Codex workspace-write manual wording, and restores previous format when switched back to look', async () => {
    const { vault, app, store, bot } = await createEnv()
    setSkipPermissionsAllowedOnThisDevice(app, true)

    for (const [host, mode, expectedDesc] of [
      ['claude', 'manual', 'Ask before making changes.'],
      ['codex', 'manual', 'Edit workspace files. Ask before writing elsewhere or going online.'],
      ['codex', 'auto', 'Ask only about actions that may be unsafe.'],
      ['claude', 'skip-permissions', 'Allow all actions without asking.'],
    ] as const) {
      const jobName = `Job ${host} ${mode}`
      const { root } = openScheduleModal(app, store, bot)
      root.querySelector<HTMLInputElement>('input[type="text"]')!.value = jobName
      wayButton(root, 'ai-task').click()
      root.querySelector<HTMLButtonElement>(`.ai-task-agent-card[data-ai-host="${host}"]`)!.click()

      // Choose a concrete model + effort on the final iteration to test full round-trip.
      if (mode === 'skip-permissions') {
        root.querySelector<HTMLButtonElement>('.ai-task-model-select')!.click()
        root.querySelector<HTMLButtonElement>('.ai-model-select__option[data-model-id="opus"]')!.click()
        const reasoningMode = root.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')!
        reasoningMode.value = 'specified'
        reasoningMode.dispatchEvent(new Event('change'))
        const reasoningBudget = root.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')!
        reasoningBudget.value = 'high'
        reasoningBudget.dispatchEvent(new Event('change'))
      }

      const execSelect = root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
      execSelect.value = mode
      execSelect.dispatchEvent(new Event('change'))
      expect(root.querySelector('.bot-job-modal__mode-desc')?.textContent).toBe(expectedDesc)

      if (mode === 'skip-permissions') {
        root.querySelector<HTMLButtonElement>('button[aria-label="Add a time"]')!.click()
        const timeInputs = root.querySelectorAll<HTMLInputElement>('.bot-job-modal__time input[type="time"]')
        timeInputs[1].value = '15:30'
        timeInputs[1].dispatchEvent(new Event('input'))
        expect(root.querySelectorAll('button[aria-label="Remove this time"]')).toHaveLength(2)
      }

      root.querySelector<HTMLTextAreaElement>('textarea')!.value = 'Tidy finished AI tasks.'
      await submitForm(root)
      expect(document.querySelector('.bot-job-modal')).toBeNull()

      const saved = store.bot(bot.id)!.jobs.find((entry) => entry.name === jobName)!
      expect(saved).toMatchObject({
        kind: 'ai-task',
        aiHost: host,
        aiPermission: mode,
        ...(mode === 'skip-permissions'
          ? { aiModel: 'opus', aiEffort: 'high', times: ['09:00', '15:30'] }
          : { aiModel: null, aiEffort: null, times: ['09:00'] }),
      })

      // Reopen and confirm every control starts with the saved values.
      const reopened = openScheduleModal(app, store, bot, saved)
      expect(wayButton(reopened.root, 'ai-task').getAttribute('aria-pressed')).toBe('true')
      expect(
        reopened.root
          .querySelector(`.ai-task-agent-card[data-ai-host="${host}"]`)
          ?.classList.contains('is-selected'),
      ).toBe(true)
      expect(reopened.root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')?.value).toBe(mode)
      if (mode === 'skip-permissions') {
        expect(reopened.root.querySelector('.ai-task-model-select')?.textContent).toContain('Claude Opus')
        expect(reopened.root.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')?.value).toBe('specified')
        expect(reopened.root.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')?.value).toBe('high')
      }
      reopened.modal.close()
    }

    // Switching the skip-permissions job back to "Look and ask" removes AI fields and revokes consent.
    const skipJob = store.bot(bot.id)!.jobs.find((entry) => entry.name === 'Job claude skip-permissions')!
    expect(maySkipPermissions(app, bot.id, skipJob)).toBe(true)
    const backToLook = openScheduleModal(app, store, bot, skipJob)
    wayButton(backToLook.root, 'look').click()
    await submitForm(backToLook.root)

    const reverted = store.bot(bot.id)!.jobs.find((entry) => entry.id === skipJob.id)!
    expect(reverted.kind).toBe('look')
    const rawNote = vault.text(reverted.path!)
    expect(rawNote).not.toContain('kind:')
    expect(rawNote).not.toContain('aiHost:')
    expect(rawNote).not.toContain('aiModel:')
    expect(rawNote).not.toContain('aiEffort:')
    expect(rawNote).not.toContain('aiPermission:')
    expect(rawNote).toContain('  - 09:00\n')
    expect(maySkipPermissions(app, bot.id, skipJob)).toBe(false)
  })

  test('asks for device consent before saving skip-permissions, aborts save when declined, and records allowSkipPermissions when confirmed', async () => {
    const { app, store, bot } = await createEnv()
    expect(isSkipPermissionsAllowedOnThisDevice(app)).toBe(false)

    const { root } = openScheduleModal(app, store, bot)
    root.querySelector<HTMLInputElement>('input[type="text"]')!.value = 'Unattended tidy'
    wayButton(root, 'ai-task').click()
    const execSelect = root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
    execSelect.value = 'skip-permissions'
    execSelect.dispatchEvent(new Event('change'))
    root.querySelector<HTMLTextAreaElement>('textarea')!.value = 'Close finished tasks.'

    // Declining device consent leaves the modal open and saves nothing.
    confirmModal.mockResolvedValueOnce(false)
    await submitForm(root)
    expect(confirmModal).toHaveBeenCalledTimes(1)
    expect(confirmModal.mock.calls[0][1]).toMatchObject({
      title: 'Run "Unattended tidy" with skip permissions?',
      confirmText: 'Allow on this device',
      destructive: true,
    })
    expect(document.querySelector('.bot-job-modal')).not.toBeNull()
    expect(store.bot(bot.id)!.jobs.find((entry) => entry.name === 'Unattended tidy')).toBeUndefined()
    expect(isSkipPermissionsAllowedOnThisDevice(app)).toBe(false)

    // Confirming device consent saves the job and records per-job consent.
    confirmModal.mockResolvedValueOnce(true)
    await submitForm(root)
    expect(confirmModal).toHaveBeenCalledTimes(2)
    expect(document.querySelector('.bot-job-modal')).toBeNull()
    expect(isSkipPermissionsAllowedOnThisDevice(app)).toBe(true)
    const saved = store.bot(bot.id)!.jobs.find((entry) => entry.name === 'Unattended tidy')!
    expect(saved).toBeDefined()
    expect(maySkipPermissions(app, bot.id, saved)).toBe(true)
    expect(effectiveJobPermission(app, bot.id, saved)).toBe('skip-permissions')
  })

  describe('a schedule whose note came to say skip permissions by another hand', () => {
    async function openFound() {
      const env = await createEnv()
      setSkipPermissionsAllowedOnThisDevice(env.app, true)
      const job = await env.store.addJob(env.bot, {
        name: 'Found',
        prompt: 'Close finished tasks.',
        on: true,
        days: [1],
        times: ['09:00'],
        kind: 'ai-task',
        aiHost: 'claude',
        aiPermission: 'skip-permissions',
      })
      const now = () => env.store.bot(env.bot.id)!.jobs.find(({ id }) => id === job.id)!
      const permission = () => effectiveJobPermission(env.app, env.bot.id, now())
      const { root } = openScheduleModal(env.app, env.store, env.bot, now())
      const time = root.querySelector<HTMLInputElement>('.bot-job-modal__time input[type="time"]')!
      time.value = '10:30'
      time.dispatchEvent(new Event('input'))
      const choose = (value: string) => {
        const select = root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
        select.value = value
        select.dispatchEvent(new Event('change'))
      }
      return { ...env, root, now, permission, choose }
    }

    test('is not saved with another time before the user allows it, though the computer allows it', async () => {
      const { root, now, permission } = await openFound()
      expect(permission()).toBe('auto')

      confirmModal.mockResolvedValueOnce(false)
      await submitForm(root)
      expect(confirmModal).toHaveBeenCalledTimes(1)
      expect(confirmModal.mock.calls[0][1]).toMatchObject({ title: 'Run "Found" with skip permissions?', destructive: true })
      expect(root.isConnected).toBe(true)
      expect(now().times).toEqual(['09:00'])
      expect(permission()).toBe('auto')

      confirmModal.mockResolvedValueOnce(true)
      await submitForm(root)
      expect(confirmModal).toHaveBeenCalledTimes(2)
      expect(root.isConnected).toBe(false)
      expect(now().times).toEqual(['10:30'])
      expect(permission()).toBe('skip-permissions')
    })

    test('is saved without a question once the user chose it here', async () => {
      const { root, now, permission, choose } = await openFound()
      choose('manual')
      choose('skip-permissions')
      await submitForm(root)
      expect(confirmModal).not.toHaveBeenCalled()
      expect(now().times).toEqual(['10:30'])
      expect(permission()).toBe('skip-permissions')
    })

    test('is saved without a question with a narrower permission', async () => {
      const { root, now, choose } = await openFound()
      choose('auto')
      await submitForm(root)
      expect(confirmModal).not.toHaveBeenCalled()
      expect(now()).toMatchObject({ times: ['10:30'], aiPermission: 'auto' })
    })

    test('is saved without a question when it was allowed here before', async () => {
      const first = await openFound()
      confirmModal.mockResolvedValueOnce(true)
      await submitForm(first.root)
      confirmModal.mockClear()

      const { root } = openScheduleModal(first.app, first.store, first.bot, first.now())
      const time = root.querySelector<HTMLInputElement>('.bot-job-modal__time input[type="time"]')!
      time.value = '11:00'
      time.dispatchEvent(new Event('input'))
      await submitForm(root)
      expect(confirmModal).not.toHaveBeenCalled()
      expect(first.now().times).toEqual(['11:00'])
      expect(first.permission()).toBe('skip-permissions')
    })
  })

  test('says in Japanese what Codex may do by hand', async () => {
    setObsidianLanguage('ja')
    const { app, store, bot } = await createEnv()
    const { root } = openScheduleModal(app, store, bot)
    wayButton(root, 'ai-task').click()
    root.querySelector<HTMLButtonElement>('.ai-task-agent-card[data-ai-host="codex"]')!.click()
    const select = root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
    select.value = 'manual'
    select.dispatchEvent(new Event('change'))
    expect(select.selectedOptions[0].text).toBe('マニュアル')
    expect(root.querySelector('.bot-job-modal__mode-desc')?.textContent).toBe(
      '作業フォルダ内は編集できます。外への書き込みや通信は確認します。',
    )
  })

  test('a Bot chat proposal cannot create a skip-permissions schedule or preserve skip-permissions after editing its prompt', async () => {
    const { app, store, bot } = await createEnv()
    setSkipPermissionsAllowedOnThisDevice(app, true)

    // 1. What a Bot proposes in chat cannot name the permission: none of it is taken.
    const before = store.bot(bot.id)!.jobs
    const proposedNew = readJobChanges(
      {
        new: {
          name: 'Bot proposed',
          task: 'Do everything',
          days: [1],
          times: ['10:00'],
          kind: 'ai-task',
          aiHost: 'claude',
          aiPermission: 'skip-permissions',
        },
      },
      store.bot(bot.id)!.jobs,
    )
    expect(proposedNew).toBeNull()
    await store.reload()
    expect(store.bot(bot.id)!.jobs).toEqual(before)

    // 2. Nor is a proposal about a skip-permissions schedule the user approved.
    const { root } = openScheduleModal(app, store, bot)
    root.querySelector<HTMLInputElement>('input[type="text"]')!.value = 'Approved tidy'
    wayButton(root, 'ai-task').click()
    const execSelect = root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
    execSelect.value = 'skip-permissions'
    execSelect.dispatchEvent(new Event('change'))
    root.querySelector<HTMLTextAreaElement>('textarea')!.value = 'Safe cleanup.'
    await submitForm(root)

    const approved = store.bot(bot.id)!.jobs.find((entry) => entry.name === 'Approved tidy')!
    expect(effectiveJobPermission(app, bot.id, approved)).toBe('skip-permissions')

    const consents = app.loadLocalStorage(BOT_SKIP_CONSENT_STORAGE_KEY)
    for (const change of [{ task: 'Modified prompt from Bot proposal' }, { times: ['11:00'] }, { on: false }, { delete: true }]) {
      expect(readJobChanges({ [approved.id]: change }, store.bot(bot.id)!.jobs)).toBeNull()
    }
    await store.reload()
    const afterProposals = store.bot(bot.id)!.jobs.find((entry) => entry.id === approved.id)!
    expect(afterProposals).toEqual(approved)
    expect(app.loadLocalStorage(BOT_SKIP_CONSENT_STORAGE_KEY)).toEqual(consents)
    expect(maySkipPermissions(app, bot.id, afterProposals)).toBe(true)
    expect(effectiveJobPermission(app, bot.id, afterProposals)).toBe('skip-permissions')

    // 3. Its prompt changed in any other way takes the consent back.
    await store.changeJob(store.bot(bot.id)!, afterProposals, { prompt: 'Modified prompt' })
    const afterEdit = store.bot(bot.id)!.jobs.find((entry) => entry.id === approved.id)!
    expect(afterEdit.prompt).toBe('Modified prompt')
    expect(maySkipPermissions(app, bot.id, afterEdit)).toBe(false)
    expect(effectiveJobPermission(app, bot.id, afterEdit)).toBe('auto')
  })

  test('completes / skill suggestions from ChatCommandStore without starting an AI, handles Escape without closing the modal, and allows / text when empty', async () => {
    const { app, store, bot, commandStore } = await createEnv({}, '/vault')
    commandStore.save({ host: 'claude', cwd: '/vault', sessionId: 'older' }, [
      { name: 'old-skill', description: 'Old skill' },
    ])
    commandStore.save({ host: 'claude', cwd: '/vault', sessionId: 'newer' }, [
      { name: 'close-finished', description: 'Close finished AI tasks' },
      { name: 'triage', description: 'Triage waiting items' },
    ])
    commandStore.save({ host: 'claude', cwd: '/other-vault', sessionId: 'other' }, [
      { name: 'wrong-folder', description: 'Different folder' },
    ])

    const { modal, root } = openScheduleModal(app, store, bot)
    root.querySelector<HTMLInputElement>('input[type="text"]')!.value = 'Slash job'
    wayButton(root, 'ai-task').click()
    const prompt = root.querySelector<HTMLTextAreaElement>('textarea')!
    const typeInPrompt = (value: string) => {
      prompt.focus()
      prompt.value = value
      prompt.setSelectionRange(value.length, value.length)
      prompt.dispatchEvent(new Event('input', { bubbles: true }))
    }

    typeInPrompt('/')
    const slashEl = root.querySelector<HTMLElement>('.ai-chat__slash')!
    expect(slashEl.classList.contains('is-hidden')).toBe(false)
    expect(slashEl.textContent).toContain('/close-finished')
    expect(slashEl.textContent).toContain('/triage')
    expect(slashEl.textContent).not.toContain('/old-skill')
    expect(slashEl.textContent).not.toContain('/wrong-folder')
    expect(slashEl.querySelector('.ai-chat__slash-check')).toBeNull()

    // Escape closes the slash menu without closing the schedule modal.
    modal.close()
    expect(document.querySelector('.bot-job-modal')).not.toBeNull()
    expect(slashEl.classList.contains('is-hidden')).toBe(true)

    // Escape keeps the same query dismissed until the text changes; changing text reopens it, and ArrowDown + Tab / Enter complete skills as in chat.
    typeInPrompt('/')
    expect(slashEl.classList.contains('is-hidden')).toBe(true)
    typeInPrompt('')
    typeInPrompt('/')
    expect(slashEl.classList.contains('is-hidden')).toBe(false)
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(prompt.value).toBe('/triage ')
    expect(slashEl.classList.contains('is-hidden')).toBe(true)

    typeInPrompt('/clo')
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(prompt.value).toBe('/close-finished ')
    expect(slashEl.classList.contains('is-hidden')).toBe(true)

    // Switching to Codex with no saved commands shows "まだ候補を受け取っていません" / "No commands received yet" and allows saving "/custom" as-is.
    setObsidianLanguage('ja')
    root.querySelector<HTMLButtonElement>('.ai-task-agent-card[data-ai-host="codex"]')!.click()
    typeInPrompt('/')
    expect(slashEl.classList.contains('is-hidden')).toBe(false)
    expect(slashEl.textContent).toContain('まだ候補を受け取っていません')
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(slashEl.classList.contains('is-hidden')).toBe(true)
    expect(document.querySelector('.bot-job-modal')).not.toBeNull()

    typeInPrompt('/custom-skill check open PRs')
    await submitForm(root)
    expect(document.querySelector('.bot-job-modal')).toBeNull()
    const saved = store.bot(bot.id)!.jobs.find((entry) => entry.name === 'Slash job')!
    expect(saved.prompt).toBe('/custom-skill check open PRs')
    expect(saved.aiHost).toBe('codex')
  })

  test('keeps the exact save shape of a look-and-ask schedule unchanged', async () => {
    const { vault, app, store, bot } = await createEnv()
    const { root, savedInputs } = openScheduleModal(app, store, bot)
    root.querySelector<HTMLInputElement>('input[type="text"]')!.value = 'Morning check'
    root.querySelector<HTMLTextAreaElement>('textarea')!.value = 'Ask what is blocked.'
    await submitForm(root)

    expect(savedInputs).toEqual([
      {
        name: 'Morning check',
        prompt: 'Ask what is blocked.',
        days: [1, 2, 3, 4, 5],
        times: ['09:00'],
      },
    ])
    const saved = store.bot(bot.id)!.jobs.find((entry) => entry.name === 'Morning check')!
    const raw = vault.text(saved.path!)
    expect(raw).not.toContain('kind:')
    expect(raw).not.toContain('aiHost:')
    expect(raw).toContain('  - 09:00\n')
  })
})
