import { TFile, type App } from 'obsidian'
import { receiveProposal, type ReceiveProposalDeps } from '@/features/goal/proposal/receiveProposal'
import { proposalRevisions } from '@/features/goal/proposal/openWrittenNotes'
import { ProjectUpdateConfirmModal } from '@/features/goal/proposal/ProjectUpdateConfirmModal'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'
import { captureFileSnapshot, StaleTargetError } from '@/features/goal/proposal/proposalDiff'
import { laggingVault } from '../project/instructions/laggingVault'

function setup() {
  const target = Object.assign(new TFile(), { path: 'Projects/Site.md', basename: 'Site' })
  const instructions = Object.assign(new TFile(), { path: 'AI/Site/AGENTS.md', basename: 'AGENTS' })
  const files = new Map([[target, '---\nstatus: todo\n---\n\nOld\n'], [instructions, 'Rules\n']])
  const process = jest.fn(async (file: TFile, change: (raw: string) => string) => {
    const result = change(files.get(file)!)
    files.set(file, result)
    return result
  })
  const save = jest.fn(async (_project: TFile, text: string) => {
    files.set(instructions, text)
    return instructions
  })
  const createTask = jest.fn(async () => new TFile())
  const notify = jest.fn()
  const deps: ReceiveProposalDeps = {
    app: {
      vault: {
        process, read: async (file: TFile) => files.get(file), adapter: { exists: async () => false },
        getAbstractFileByPath: (path: string) => [...files.keys()].find(file => file.path === path) ?? null,
      },
      fileManager: { processFrontMatter: jest.fn() },
    } as unknown as App,
    createTask, notify, goalFolder: 'Goals', headings: { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' },
    readInstructions: async () => ({ path: instructions.path, raw: files.get(instructions) ?? null }),
    saveInstructions: save,
  }
  const receive = (update: Record<string, string>, tasks = false, kind: 'project' | 'goal' = 'project') =>
    receiveProposal(deps, JSON.stringify({
      version: 1, target: { kind, name: 'Site' }, update, tasks: tasks ? [{ name: 'Publish' }] : [],
    }), target, kind)
  return { target, instructions, files, deps, receive, createTask, notify, process, save }
}

test.each(['goal', 'project'] as const)('a repeated %s update preserves manual edits and accepts new values', async kind => {
  const s = setup()
  const revisions = proposalRevisions()
  const field = kind === 'goal' ? 'purpose' : 'instructions'
  const note = kind === 'goal' ? s.target : s.instructions
  const confirm = jest.fn(async () => ({ content: false, instructions: true }))
  s.deps.confirmProjectUpdate = confirm
  s.deps.keep = revisions.keepNew
  const update = { [field]: 'First' }
  const result = await s.receive(update, false, kind)
  expect(s.files.get(note)).toContain('First')
  revisions.remember({ version: 1, target: { kind, name: 'Site' }, tasks: [], goals: [], log: [], update }, result!)
  s.files.set(note, 'Manual edit')
  await s.receive(update, false, kind)
  expect(s.files.get(note)).toBe('Manual edit')
  expect(confirm).toHaveBeenCalledTimes(kind === 'project' ? 1 : 0)
  await s.receive({ [field]: 'Second' }, false, kind)
  expect(s.files.get(note)).toContain('Second')
})

const both = { content: 'New', instructions: 'New rules' }
const yes = { content: true, instructions: true }
const no = { content: false, instructions: false }

describe('approval in an external preview', () => {
  async function preview(missing = false) {
    const s = setup()
    if (missing) s.files.delete(s.instructions)
    const content = await captureFileSnapshot(s.deps.app.vault, s.target)
    const instructions = await captureFileSnapshot(s.deps.app.vault, s.instructions.path)
    const confirm = jest.fn(async () => yes)
    s.deps.confirmProjectUpdate = confirm
    s.deps.approvedProjectUpdates = { content, instructions }
    return { ...s, content, rules: instructions, confirm }
  }

  test('uses the original snapshots for both writes without a second confirmation', async () => {
    const s = await preview()
    expect(await s.receive(both)).toMatchObject({ updated: 2, failed: [] })
    expect(s.confirm).not.toHaveBeenCalled()
    expect(s.save).toHaveBeenCalledWith(s.target, both.instructions, s.rules)
    expect(s.files.get(s.target)).toContain('New')
  })

  test.each(['content', 'instructions', 'neither'])('only writes fields with snapshots: %s', async field => {
    const s = await preview()
    s.deps.approvedProjectUpdates = {
      content: field === 'content' ? s.content : undefined,
      instructions: field === 'instructions' ? s.rules : undefined,
    }
    if (field === 'content') s.deps.readInstructions = undefined
    await s.receive(both)
    expect(s.confirm).not.toHaveBeenCalled()
    expect(s.process).toHaveBeenCalledTimes(field === 'content' ? 1 : 0)
    expect(s.save).toHaveBeenCalledTimes(field === 'instructions' ? 1 : 0)
  })

  test('can create approved instructions if the destination is still absent', async () => {
    const s = await preview(true)
    s.deps.approvedProjectUpdates = { instructions: s.rules }
    await s.receive(both)
    expect(s.save).toHaveBeenCalledWith(s.target, both.instructions, { path: s.instructions.path, raw: null })
    expect(s.process).not.toHaveBeenCalled()
    expect(s.confirm).not.toHaveBeenCalled()
  })

  test.each(['project', 'instructions', 'stale reader', 'deleted project', 'deleted rules', 'created rules', 'moved', 'during task'])(
    'rejects both writes if the snapshot is stale: %s', async change => {
      const s = await preview(change === 'created rules')
      if (change === 'project') s.files.set(s.target, s.content.raw!.replace('todo', 'done'))
      if (change === 'instructions') s.files.set(s.instructions, 'Rules')
      if (change === 'deleted project') s.files.delete(s.target)
      if (change === 'deleted rules') s.files.delete(s.instructions)
      if (change === 'created rules') s.files.set(s.instructions, '')
      if (change === 'stale reader') {
        s.deps.readInstructions = async () => s.rules
        s.files.set(s.instructions, 'External edit')
      }
      if (change === 'moved') s.target.path = 'Moved/Site.md'
      if (change === 'during task') s.createTask.mockImplementationOnce(async () => {
        s.files.set(s.target, 'External edit')
        return new TFile()
      })
      await s.receive(both, change === 'during task')
      expect(s.confirm).not.toHaveBeenCalled()
      expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/changed|read/i))
      expect(s.process).not.toHaveBeenCalled()
      expect(s.save).not.toHaveBeenCalled()
    },
  )

  test('checks the previewed text again inside the atomic project write', async () => {
    const s = await preview()
    s.process.mockImplementationOnce(async (_file, change) => change('Late edit'))
    expect(await s.receive(both)).toMatchObject({ updated: 0, failed: [{ kind: 'target' }] })
    expect(s.save).not.toHaveBeenCalled()
    expect(s.confirm).not.toHaveBeenCalled()
  })
})

test.each([false, true])('undefined fields after keep need no snapshot or dialog (tasks: %s)', async tasks => {
  const s = setup()
  s.deps.keep = proposal => ({ ...proposal, update: { content: undefined, instructions: undefined } })
  s.deps.confirmProjectUpdate = jest.fn(async () => no)
  const read = jest.spyOn(s.deps.app.vault, 'read')
  const result = await s.receive(both, tasks)
  expect(read).not.toHaveBeenCalled()
  expect(s.deps.confirmProjectUpdate).not.toHaveBeenCalled()
  expect(s.createTask).toHaveBeenCalledTimes(tasks ? 1 : 0)
  if (tasks) expect(result?.created).toHaveLength(1)
  else expect(result).toBeNull()
})

test('Obsidian setting its own selection on open cannot turn dismissal into rejection', () => {
  const finish = jest.fn()
  const modal = new ProjectUpdateConfirmModal(setup().deps.app, {
    content: { path: 'Projects/Site.md', before: 'Original', after: 'Draft' },
  }, finish)
  Object.assign(modal, { selection: {} })
  modal.open()
  modal.close()
  expect(finish).toHaveBeenCalledWith(null)
})

test('an empty preview closes with neither field approved', () => {
  const finish = jest.fn()
  const modal = new ProjectUpdateConfirmModal(setup().deps.app, { content: undefined, instructions: undefined }, finish)
  modal.open()
  expect(finish).toHaveBeenCalledWith(no)
  expect(modal.modalEl.isConnected).toBe(false)
})

test('mixed proposals create tasks before confirmation and keep them on cancellation', async () => {
  const s = setup()
  s.deps.confirmProjectUpdate = jest.fn(async () => {
    expect(s.createTask).toHaveBeenCalledTimes(1)
    expect(s.process).not.toHaveBeenCalled()
    return no
  })
  expect(await s.receive(both, true)).toMatchObject({ updated: 0, created: [expect.any(TFile)] })
  expect(s.deps.confirmProjectUpdate).toHaveBeenCalledTimes(1)
  expect(s.process).not.toHaveBeenCalled()
  expect(s.save).not.toHaveBeenCalled()
})

test.each(['content', 'instructions'] as const)('only the checked %s is saved', async field => {
  const s = setup()
  s.deps.confirmProjectUpdate = async () => ({ ...no, [field]: true })
  expect(await s.receive(both)).toMatchObject({ updated: 1, written: [field === 'content' ? s.target : s.instructions] })
  expect(s.files.get(s.target)).toBe('---\nstatus: todo\n---\n\n' + (field === 'content' ? 'New' : 'Old') + '\n')
  expect(s.files.get(s.instructions)).toBe(field === 'instructions' ? 'New rules' : 'Rules\n')
})

test.each(['project', 'instructions', 'move', 'delete', 'link', 'unload'])('preflight blocks all writes after %s changes', async change => {
  const s = setup()
  let active = true
  s.deps.isActive = () => active
  s.deps.confirmProjectUpdate = async () => {
    if (change === 'project') s.files.set(s.target, s.files.get(s.target) + ' ')
    if (change === 'instructions') s.files.set(s.instructions, 'Rules')
    if (change === 'move') s.target.path = 'Elsewhere/Site.md'
    if (change === 'delete') s.files.delete(s.target)
    if (change === 'link') s.instructions.path = 'Elsewhere/AGENTS.md'
    if (change === 'unload') active = false
    return yes
  }
  await s.receive(both)
  expect(s.process).not.toHaveBeenCalled()
  expect(s.save).not.toHaveBeenCalled()
  if (active) expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/changed|read/i))
})

test('an atomic content mismatch prevents replacing either file', async () => {
  const s = setup()
  s.deps.confirmProjectUpdate = async () => yes
  s.process.mockImplementationOnce(async (_file, change) => change('External edit'))
  const result = await s.receive(both)
  expect(result?.updated).toBe(0)
  expect(s.save).not.toHaveBeenCalled()
  expect(s.notify).toHaveBeenCalledTimes(1)
})

test.each(['missing', 'unreadable', 'unknown', 'memory', 'inactive'])('fails closed before preview when %s', async reason => {
  const s = setup()
  s.deps.confirmProjectUpdate = jest.fn(async () => yes)
  if (reason === 'missing') s.deps.readInstructions = undefined
  if (reason === 'unreadable') s.deps.app.vault.read = jest.fn().mockRejectedValue(new Error('Read failed'))
  if (reason === 'unknown') s.deps.readInstructions = async () => ({ path: null, raw: null })
  if (reason === 'memory') s.deps.readInstructions = async () => ({ path: 'AI/MEMORY.md', raw: '' })
  if (reason === 'inactive') s.deps.isActive = () => false
  expect(await s.receive(both)).toBeNull()
  expect(s.deps.confirmProjectUpdate).not.toHaveBeenCalled()
  expect(s.save).not.toHaveBeenCalled()
  expect(s.process).not.toHaveBeenCalled()
})

test('goals bypass project confirmation', async () => {
  const s = setup()
  s.deps.confirmProjectUpdate = jest.fn(async () => no)
  expect(await s.receive({ purpose: 'Learn', successLine: 'First sale' }, false, 'goal')).toMatchObject({ updated: 2 })
  expect(s.deps.confirmProjectUpdate).not.toHaveBeenCalled()
})

test('the same review can select both changes', async () => {
  const s = setup()
  s.deps.confirmProjectUpdate = async () => yes
  expect(await s.receive(both)).toMatchObject({ updated: 2, written: [s.target, s.instructions] })
})

async function openReview(fields: Record<string, string> = both, creating = false) {
  const s = setup()
  let cleanup: (() => void) | undefined
  if (creating) s.files.delete(s.instructions)
  s.deps.registerCleanup = callback => {
    cleanup = callback
    return () => { cleanup = undefined }
  }
  const result = s.receive(fields)
  for (let i = 0; i < 25 && !cleanup; i++) await Promise.resolve()
  const modal = document.querySelector<HTMLElement>('.taskchute-proposal-confirm')!
  expect(modal).not.toBeNull()
  const save = modal.querySelector<HTMLButtonElement>('button.mod-cta')!
  const check = (key: string) => modal.querySelector<HTMLInputElement>('input[data-field="' + key + '"]')!
  return { ...s, result, modal, saveButton: save, check, cleanup: () => cleanup?.() }
}

test('the default dialog starts unchecked, displays the exact paths and previews only bodies', async () => {
  const s = await openReview()
  expect(s.modal.textContent).toContain(s.target.path)
  expect(s.modal.textContent).toContain(s.instructions.path)
  expect(s.modal.textContent).not.toContain('status: todo')
  expect(s.modal.querySelector('del')?.textContent).toBe('Old')
  expect(s.modal.querySelector('ins')?.textContent).toBe('New')
  expect(s.saveButton.disabled).toBe(true)
  expect(s.check('content').checked).toBe(false)
  expect(s.check('instructions').checked).toBe(false)
  s.check('content').click()
  expect(s.saveButton.disabled).toBe(false)
  s.check('content').click()
  expect(s.saveButton.disabled).toBe(true)
  s.saveButton.dispatchEvent(new MouseEvent('click'))
  expect(s.modal.isConnected).toBe(true)
  expect(s.process).not.toHaveBeenCalled()
  s.check('instructions').click()
  s.saveButton.click()
  expect((await s.result)?.written).toEqual([s.instructions])
  expect(s.process).not.toHaveBeenCalled()
})

test.each(['content', 'instructions'])('single %s review only shows that destination', async key => {
  const s = await openReview({ [key]: 'Updated' }, key === 'instructions')
  expect(s.modal.querySelectorAll('input')).toHaveLength(1)
  if (key === 'instructions') expect(s.modal.textContent).toContain('New file')
  s.check(key).click()
  s.saveButton.click()
  expect((await s.result)?.updated).toBe(1)
})

test.each(['.modal-close-button', '.modal-bg', 'button:not(.mod-cta)', 'unload'])('dismissal via %s cannot commit checked changes', async route => {
  const s = await openReview()
  s.check('content').click()
  if (route === 'unload') s.cleanup()
  else document.querySelector<HTMLElement>(route)!.click()
  expect(await s.result).toBeNull()
  expect(s.modal.isConnected).toBe(false)
  expect(s.process).not.toHaveBeenCalled()
  expect(s.save).not.toHaveBeenCalled()
})

describe('the project instructions store guards the actual linked file', () => {
  const path = 'TaskChute/AI/Projects/Other title/AGENTS.md'
  const project = 'Projects/Site.md'
  const note = '---\nai_instructions: "[[TaskChute/AI/Projects/Other title/AGENTS]]"\n---\nOriginal'
  const head = '---\ntype: project-instructions\n---\n\n'

  test('linked file not yet created is previewed at its real destination', async () => {
    const v = laggingVault({ [project]: note, 'TaskChute/AI/Projects/Other title/': '' })
    const store = new ProjectInstructionsStore(v.app)
    const snapshot = await store.readProposalTarget(v.file(project))
    expect(snapshot).toEqual({ path, raw: null })
    await store.saveApproved(v.file(project), 'New', snapshot, () => true)
    expect(v.text(path)).toBe('New\n')
    expect(v.text(project)).toBe(note)
  })

  test.each(['edit', 'unload', 'save'])('checks again inside process on %s', async scenario => {
    const v = laggingVault({ [project]: note, [path]: head + 'Rules\n' })
    const store = new ProjectInstructionsStore(v.app)
    const snapshot = await store.readProposalTarget(v.file(project))
    let active = true
    v.hooks.before = () => {
      if (scenario === 'edit') v.write(path, 'Changed')
      if (scenario === 'unload') active = false
    }
    const work = store.saveApproved(v.file(project), 'New', snapshot, () => active)
    if (scenario === 'save') await work
    else await expect(work).rejects.toThrow(StaleTargetError)
    expect(v.text(path)).toBe(scenario === 'edit' ? 'Changed' : head + (scenario === 'save' ? 'New\n' : 'Rules\n'))
    expect(v.text(project)).toBe(note)
  })
})
