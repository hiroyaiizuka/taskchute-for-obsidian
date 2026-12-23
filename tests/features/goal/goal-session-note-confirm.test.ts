import { getLanguage, TFile, type App } from 'obsidian'
import { initializeLocaleManager } from '@/i18n'
import { advancePrompt, brainstormPrompt, projectAdvancePrompt, projectBrainstormPrompt } from '@/features/goal/goalSession'
import { AI_PROPOSAL_LIMITS, parseAiProposal, type AiProposalTargetKind } from '@/features/goal/proposal/AiProposal'
import { receiveProposal } from '@/features/goal/proposal/receiveProposal'

const goal = { goalName: 'Launch', goalNotePath: '/Goals/Launch.md', proposalPath: '/proposal.json' }
const project = {
  projectName: 'Site',
  projectNotePath: '/Projects/Site.md',
  memoryPath: '/Site/MEMORY.md',
  existingTasks: [],
  proposalPath: '/proposal.json',
}

describe.each(['ja', 'en'] as const)('prompt wording only (%s)', (locale) => {
  beforeEach(() => {
    jest.mocked(getLanguage).mockReturnValue(locale)
    initializeLocaleManager()
  })

  afterEach(() => {
    jest.mocked(getLanguage).mockReturnValue('en')
    initializeLocaleManager()
  })

  test.each([
    { kind: 'goal', build: advancePrompt },
    { kind: 'goal', build: brainstormPrompt },
    { kind: 'project', build: projectAdvancePrompt },
    { kind: 'project', build: projectBrainstormPrompt },
  ] as const)('$kind $build requests per-note approval and limits the proposal', ({ kind, build }) => {
    const prompt = kind === 'goal' ? build(goal) : build(project)
    if (locale === 'ja') {
      expect(prompt).toMatch(/結論.*表.*方針.*頼まれなくても.*ノートごとに.*箇所.*変更前.*変更後/)
      expect(prompt).toContain('案の JSON で反映できる変更に限り、「ノートも書き換えますか？」と聞く')
      expect(prompt).toMatch(/明示的に OK した変更だけ.*案の JSON.*一部.*拒否.*未回答.*入れない/)
      expect(prompt).toContain('書き換える項目のほかの文は元のまま残す')
      expect(prompt).toContain('変えない項目は入れない')
      expect(prompt).toContain('ノートやほかのファイルは自分で作らない・書き換えない・消さない。書いてよいのは案のファイルだけ')
      expect(prompt).toMatch(kind === 'goal' ? /メモ欄や表.*MEMORY\.md/ : /プロジェクトのメモリ.*つないだゴール/)
      expect(prompt).toMatch(/ほかのノート.*書き換えるか聞かず.*手動.*キーを足さず.*更新したと言わない/)
    } else {
      expect(prompt).toMatch(/conclusion.*table.*change of direction.*take the initiative.*each note.*section.*before and after/)
      expect(prompt).toContain('Ask “Would you like me to update the note as well?” only for changes the proposal JSON supports.')
      expect(prompt).toMatch(/only changes I explicitly approve.*proposal JSON.*partial approval.*rejected or unanswered/)
      expect(prompt).toContain('Preserve all other text in any field you replace')
      expect(prompt).toContain('Omit unchanged fields')
      expect(prompt).toContain('Do not make, rewrite or delete notes or other files yourself. The proposal file is the only file you write.')
      expect(prompt).toMatch(kind === 'goal' ? /notes section or tables.*MEMORY\.md/ : /project memory.*linked goal/)
      expect(prompt).toMatch(/other notes.*do not offer to update.*manual.*do not add keys.*claim.*updated/i)
    }
    expect(prompt).toContain('MEMORY.md')
    if (kind === 'goal') {
      expect(prompt).toMatch(/`update\.purpose`.*`update\.successLine`.*`log`/)
    } else {
      expect(prompt).toMatch(locale === 'ja'
        ? /`update\.content`.*AGENTS\.md.*`update\.instructions`.*どちらも frontmatter を除いた本文全体/
        : /`update\.content`.*`update\.instructions`.*AGENTS\.md.*For both fields, include only the full body without frontmatter/)
      expect(prompt).toMatch(new RegExp(AI_PROPOSAL_LIMITS.body + (locale === 'ja' ? ' 文字を超える.*入れず.*手動' : ' characters.*leave.*out.*manual')))
    }
  })

  test('project advance shows the date format and both optional updates in its v1 example', () => {
    const json = /```json\n([\s\S]*?)\n```/.exec(projectAdvancePrompt(project))?.[1] ?? ''
    expect(json).toMatch(/"date":\s*"YYYY-MM-DD"/)
    expect(parseAiProposal(json.replace('YYYY-MM-DD', '2026-12-20'))).toMatchObject({
      ok: true,
      proposal: {
        version: 1,
        target: { kind: 'project', name: project.projectName },
        update: { content: '…', instructions: '…' },
        tasks: [{ name: '…', date: '2026-12-20' }],
      },
    })
  })
})

// Exercise the real parser and applier through receiveProposal. Approval is represented
// by what the caller includes in JSON. The plugin has no access to the conversation.
describe('runtime proposal handling with in-memory note storage', () => {
  function session(kind: AiProposalTargetKind, initial = 'Original') {
    const file = Object.assign(new TFile(), { basename: 'Launch', path: 'Launch.md' })
    let note = initial
    const processNote = jest.fn(async (_file: TFile, change: (text: string) => string) => {
      note = change(note)
      return note
    })
    const deps = {
      app: { vault: { process: processNote, read: async () => note, getAbstractFileByPath: () => file } } as unknown as App,
      confirmProjectUpdate: async () => (kind === 'goal' ? { purpose: true } : { content: true, instructions: false }),
      createTask: jest.fn(),
      goalFolder: 'Goals',
      headings: { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' },
      saveInstructions: jest.fn(),
      notify: jest.fn(),
    }
    const json = (update?: Record<string, string>) =>
      JSON.stringify({ version: 1, target: { kind, name: file.basename }, tasks: [], update })
    return {
      json,
      receive: (text: string) => receiveProposal(deps, text, file, kind),
      note: () => note,
      processNote,
      saveInstructions: deps.saveInstructions,
    }
  }

  test('partial goal approval changes only purpose and preserves the success line and notes', async () => {
    const rest = '## Success line\n\n10 users\n\n## Notes\n\nKeep this.\n'
    const s = session('goal', '## Purpose\n\nOld\n\n' + rest)
    expect(await s.receive(s.json({ purpose: 'New' }))).toMatchObject({ updated: 1, failed: [] })
    expect(s.note()).toBe('## Purpose\n\nNew\n\n' + rest)
    expect(s.saveInstructions).not.toHaveBeenCalled()
  })

  test('partial project approval replaces only the body, preserving frontmatter and AGENTS.md', async () => {
    const head = '---\nstatus: active\n---\n\n'
    const s = session('project', head + 'Old\n')
    expect(await s.receive(s.json({ content: 'New' }))).toMatchObject({ updated: 1, failed: [] })
    expect(s.note()).toBe(head + 'New\n')
    expect(s.saveInstructions).not.toHaveBeenCalled()
  })

  async function expectNoWrites(s: ReturnType<typeof session>, text: string) {
    expect(await s.receive(text)).toBeNull()
    expect(s.processNote).not.toHaveBeenCalled()
    expect(s.saveInstructions).not.toHaveBeenCalled()
  }

  test('frontmatter in update.instructions rejects the entire proposal, including valid project content', async () => {
    const s = session('project')
    const invalid = s.json({
      content: '## 方針\n\n新しい方針',
      instructions: '---\ntype: project-instructions\n---\n\n質問は一つずつ',
    })
    expect(parseAiProposal(invalid)).toEqual({ ok: false, errors: ['update.instructions cannot start with "---"'] })
    await expectNoWrites(s, invalid)
  })

  describe.each([
    { kind: 'goal', wrong: 'content', unknown: 'notes' },
    { kind: 'project', wrong: 'purpose', unknown: 'memory' },
  ] as const)('$kind', ({ kind, wrong, unknown }) => {
    test('no approval (empty proposal without update) writes nothing', async () => {
      const s = session(kind)
      await expectNoWrites(s, s.json())
    })

    test(`rejects update.${wrong} for the wrong target and writes nothing`, async () => {
      const s = session(kind)
      const invalid = s.json({ [wrong]: 'Unsupported' })
      expect(parseAiProposal(invalid)).toEqual({ ok: false, errors: [`update.${wrong} is not for a ${kind} target`] })
      await expectNoWrites(s, invalid)
    })

    test(`discards unknown update.${unknown} and writes nothing when it is the only field`, async () => {
      const s = session(kind)
      const ignored = s.json({ [unknown]: 'Unsupported' })
      const parsed = parseAiProposal(ignored)
      expect(parsed.ok).toBe(true)
      expect(parsed).toEqual(parseAiProposal(s.json()))
      await expectNoWrites(s, ignored)
    })
  })
})
