import { TFile } from 'obsidian'
import { setObsidianLanguage } from '@tests/utils/locale'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { watchUnappliedProposals } from '@/features/goal/proposal/UnappliedProposalWatcher'

const PROPOSAL_PATH = '.taskchute/inbox/proposal-tc-task-1-123-abcde.json'
const RECORD_PATH = PROPOSAL_PATH.replace('.json', '.written.json')
const RULES_PATH = 'TaskChute/AI/Projects/Site/AGENTS.md'

const tick = (ms = 0) => jest.advanceTimersByTimeAsync(ms)
const modal = () => document.querySelector<HTMLElement>('.taskchute-proposal-import')!
const saveButton = () => modal().querySelector<HTMLButtonElement>('button.mod-cta')!
const checkbox = (field: string) => modal().querySelector<HTMLInputElement>(`input[data-field="${field}"]`)!

function createHarness(kind: 'goal' | 'project' = 'goal') {
  const now = Date.now()
  const folder = kind === 'project' ? 'Projects' : 'Goals'
  const targetPath = `${folder}/Site.md`
  const files = new Map<string, string>()
  const tfiles = new Map<string, TFile>()

  const getOrCreateTFile = (filePath: string, mtime = now + 5_000): TFile => {
    const existing = tfiles.get(filePath)
    if (existing) return existing
    const basename = filePath.replace(/^.*\//, '').replace(/\.md$/, '')
    const created = Object.assign(new TFile(), {
      path: filePath,
      basename,
      name: `${basename}.md`,
      extension: 'md',
      stat: { mtime, ctime: mtime, size: files.get(filePath)?.length ?? 0 },
    })
    tfiles.set(filePath, created)
    return created
  }

  const putNote = (filePath: string, content: string, mtime = now + 5_000): TFile => {
    files.set(filePath, content)
    const f = getOrCreateTFile(filePath, mtime)
    f.stat = { mtime, ctime: mtime, size: content.length }
    return f
  }

  putNote(
    targetPath,
    kind === 'project'
      ? `---\nai_instructions: "[[${RULES_PATH.replace(/\.md$/, '')}]]"\n---\n\nOld body\n`
      : '---\nstatus: in-progress\n---\n\n## 目的\n\nOld purpose\n\n## 達成ライン\n\nOld line\n',
  )
  putNote(RULES_PATH, '---\ntype: guide\n---\n\nOld rules\n')

  const folderChildren = (prefix: string): TFile[] =>
    [...files.keys()]
      .filter(p => p.startsWith(`${prefix}/`) && p.endsWith('.md'))
      .map(p => getOrCreateTFile(p))

  const adapter = {
    exists: jest.fn(async (p: string) => p === '.taskchute/inbox' || files.has(p)),
    read: jest.fn(async (p: string) => {
      if (!files.has(p)) throw new Error(`ENOENT: ${p}`)
      return files.get(p)!
    }),
    stat: jest.fn(async (p: string) =>
      files.has(p) ? { type: 'file' as const, ctime: now, mtime: now, size: files.get(p)!.length } : null,
    ),
    list: jest.fn(async () => ({
      files: [...files.keys()].filter(p => p.startsWith('.taskchute/inbox/')),
      folders: [],
    })),
    write: jest.fn(async (p: string, data: string) => {
      files.set(p, data)
    }),
    remove: jest.fn(async (p: string) => {
      files.delete(p)
    }),
    mkdir: jest.fn(),
  }

  const vault = {
    adapter,
    getAbstractFileByPath: jest.fn((p: string) => {
      if (p === 'Goals' || p === 'Projects' || p === 'Tasks') {
        return { path: p, children: folderChildren(p) }
      }
      return files.has(p) ? getOrCreateTFile(p) : null
    }),
    read: jest.fn(async (f: TFile) => {
      if (!files.has(f.path)) throw new Error(`ENOENT: ${f.path}`)
      return files.get(f.path)!
    }),
    create: jest.fn(async (p: string, data: string) => putNote(p, data)),
    process: jest.fn(async (f: TFile, change: (raw: string) => string) => {
      const next = change(files.get(f.path)!)
      putNote(f.path, next)
      return next
    }),
  }

  const createTaskSpy = jest
    .spyOn(TaskCreationService.prototype, 'createTaskFile')
    .mockImplementation(async (name, dateStr, _time, options) => {
      const linkLine = options?.link
        ? 'basename' in options.link
          ? `project: "[[${options.link.basename}]]"\n`
          : `${options.link.key}: "[[${options.link.note.basename}]]"\n`
        : ''
      const taskPath = `Tasks/${name}.md`
      return putNote(taskPath, `---\ntarget_date: "${dateStr}"\n${linkLine}---\n\n# ${name}\n`)
    })

  const notices: Array<DocumentFragment | string> = []
  const notify = jest.fn((msg: DocumentFragment | string) => {
    notices.push(msg)
  })

  const host = {
    app: {
      vault,
      metadataCache: {
        getFileCache: () => null,
        getFirstLinkpathDest: (link: string) => {
          const normalized = link.replace(/\.md$/, '')
          if (files.has(`${normalized}.md`)) return getOrCreateTFile(`${normalized}.md`)
          const found = [...files.keys()].find(p => p.endsWith(`/${normalized}.md`))
          return found ? getOrCreateTFile(found) : null
        },
        fileToLinktext: (file: TFile) => file.basename,
      },
      fileManager: { processFrontMatter: jest.fn() },
      workspace: { getLeavesOfType: () => [], getLeaf: () => ({ openFile: jest.fn() }) },
    },
    pathManager: {
      getProjectFolderPath: () => 'Projects',
      getTaskFolderPath: () => 'Tasks',
      getAiProjectsPath: () => 'TaskChute/AI/Projects',
    },
    settings: { goalsFolder: 'Goals' },
    _notify: notify,
  }

  const start = () => watchUnappliedProposals(host as unknown as Parameters<typeof watchUnappliedProposals>[0])
  const lastNoticeText = () => {
    const last = notices.at(-1)
    if (!last) return null
    return typeof last === 'string' ? last : last.querySelector('.taskchute-proposal-notice')?.textContent ?? last.textContent
  }
  const openReviewFromNotice = async () => {
    const fragment = [...notices].reverse().find((item): item is DocumentFragment => item instanceof DocumentFragment)
    expect(fragment).toBeDefined()
    fragment!.querySelector('button')!.click()
    await tick()
  }

  return {
    files,
    targetPath,
    putNote,
    start,
    notify,
    notices,
    lastNoticeText,
    openReviewFromNotice,
    createTaskSpy,
    host,
    vault,
  }
}

beforeEach(() => {
  jest.useFakeTimers()
  setObsidianLanguage('ja')
})

afterEach(() => {
  document.body.replaceChildren()
  jest.restoreAllMocks()
  jest.useRealTimers()
  setObsidianLanguage('en')
})

describe('AI 案と現在のノート内容の照合（LEV-812）', () => {
  test('すべての項目が現在のノートとフォルダに反映済みなら、記録ファイルがなくても通知を出さない', async () => {
    const h = createHarness('goal')
    h.putNote(
      h.targetPath,
      [
        '---',
        'status: in-progress',
        '---',
        '',
        '## 目的',
        '',
        '新しい目的',
        '',
        '## 達成ライン',
        '',
        '50人達成',
        '',
        '## メモ',
        '',
        '- 2026-12-28 初回ヒアリング完了',
        '',
      ].join('\n'),
    )
    h.putNote('Tasks/案内ページを作る.md', '---\ntarget_date: "2026-12-28"\ngoal: "[[Site]]"\n---\n\n# 案内ページを作る\n')
    h.putNote('Goals/集客導線.md', '---\nstatus: todo\nparent_goal: "[[Site]]"\n---\n\n## 目的\n\n導線整備\n\n## 達成ライン\n\n公開完了\n')

    h.files.set(
      PROPOSAL_PATH,
      JSON.stringify({
        version: 1,
        target: { kind: 'goal', name: 'Site' },
        update: { purpose: '新しい目的', successLine: '50人達成' },
        tasks: [{ name: '案内ページを作る', date: '2026-12-28', memo: null }],
        goals: [{ name: '集客導線', due: null, purpose: '導線整備', successLine: '公開完了' }],
        log: [{ date: '2026-12-28', text: '初回ヒアリング完了' }],
      }),
    )

    const stop = h.start()
    await tick()
    await tick(30_000)

    expect(h.notify).not.toHaveBeenCalled()
    stop()
  })

  test('プロジェクトの本文・AI指示・タスクがすべて反映済みなら、記録ファイルがなくても通知を出さない', async () => {
    const h = createHarness('project')
    h.putNote(
      h.targetPath,
      `---\nai_instructions: "[[${RULES_PATH.replace(/\.md$/, '')}]]"\n---\n\n新しいプロジェクト本文\n`,
    )
    h.putNote(RULES_PATH, '---\ntype: guide\n---\n\n新しいAI指示\n')
    h.putNote('Tasks/構成案を書く.md', '---\ntarget_date: "2026-12-28"\nproject: "[[Site]]"\n---\n\n# 構成案を書く\n')

    h.files.set(
      PROPOSAL_PATH,
      JSON.stringify({
        version: 1,
        target: { kind: 'project', name: 'Site' },
        update: { content: '新しいプロジェクト本文', instructions: '新しいAI指示' },
        tasks: [{ name: '構成案を書く', date: null, memo: null }],
      }),
    )

    const stop = h.start()
    await tick()

    expect(h.notify).not.toHaveBeenCalled()
    stop()
  })

  test('一部だけノートに反映済みのときは内部パスを出さず残り件数だけを通知し、確認モーダルで反映済み項目に ✓ を付けて残りのみ取り込める', async () => {
    const h = createHarness('goal')
    h.putNote(
      h.targetPath,
      '---\nstatus: in-progress\n---\n\n## 目的\n\n新しい目的\n\n## 達成ライン\n\nOld line\n',
    )
    h.putNote('Tasks/既存タスク.md', '---\ntarget_date: "2026-12-28"\ngoal: "[[Site]]"\n---\n\n# 既存タスク\n')

    h.files.set(
      PROPOSAL_PATH,
      JSON.stringify({
        version: 1,
        target: { kind: 'goal', name: 'Site' },
        update: { purpose: '新しい目的', successLine: '50人達成' },
        tasks: [
          { name: '既存タスク', date: null, memo: null },
          { name: '残りタスク', date: null, memo: null },
        ],
      }),
    )

    const stop = h.start()
    await tick()

    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.lastNoticeText()).toBe('「Site」で今のノートと一致しない AI の案が 2 件あります。')
    expect(h.lastNoticeText()).not.toContain('.taskchute')

    await h.openReviewFromNotice()
    expect(modal().textContent).not.toContain('.taskchute')
    expect(checkbox('purpose').disabled).toBe(true)
    expect(checkbox('task-0').disabled).toBe(true)
    expect(checkbox('successLine').disabled).toBe(false)
    expect(checkbox('task-1').disabled).toBe(false)

    const badges = Array.from(modal().querySelectorAll('.taskchute-proposal-confirm__new'), el => el.textContent)
    expect(badges).toEqual(['✓ 反映済み', '✓ 反映済み'])

    checkbox('successLine').click()
    checkbox('task-1').click()
    saveButton().click()
    await tick()

    expect(h.createTaskSpy).toHaveBeenCalledTimes(1)
    expect(h.createTaskSpy).toHaveBeenCalledWith('残りタスク', expect.any(String), undefined, expect.anything())
    expect(h.files.get(h.targetPath)).toContain('50人達成')
    expect(h.files.has(PROPOSAL_PATH)).toBe(false)
    expect(JSON.parse(h.files.get(RECORD_PATH)!)).toHaveLength(4)
    stop()
  })

  test.each([
    ['broken yaml', '---\nstatus: [broken\n---\n\n新しいプロジェクト本文\n'],
    ['unclosed frontmatter', '---\nstatus: todo\n新しいプロジェクト本文\n'],
  ])('壊れたノート（%s）は本文が似ていても反映済み扱いせず安全に通知し、確認モーダルで警告して上書きを防ぐ', async (_case, brokenContent) => {
    const h = createHarness('project')
    h.putNote(h.targetPath, brokenContent)
    h.files.set(
      PROPOSAL_PATH,
      JSON.stringify({
        version: 1,
        target: { kind: 'project', name: 'Site' },
        update: { content: '新しいプロジェクト本文' },
        tasks: [],
      }),
    )

    const stop = h.start()
    await tick()

    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.lastNoticeText()).not.toContain('.taskchute')

    await h.openReviewFromNotice()
    expect(modal().querySelector('[role="alert"]')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
    expect(h.files.get(h.targetPath)).toBe(brokenContent)
    stop()
  })

  test('別ゴールに紐づく同名タスクは誤って反映済みにせず、連番ファイル名でも対象ゴール紐づきの H1 一致タスクは反映済みと判定する', async () => {
    const h = createHarness('goal')
    h.putNote('Goals/OtherGoal.md', '# OtherGoal')
    h.putNote('Tasks/同名タスク.md', '---\ntarget_date: "2026-12-28"\ngoal: "[[OtherGoal]]"\n---\n\n# 同名タスク\n')
    h.putNote('Tasks/連番タスク (1).md', '---\ntarget_date: "2026-12-28"\ngoal: "[[Site]]"\n---\n\n# 連番タスク\n')

    h.files.set(
      PROPOSAL_PATH,
      JSON.stringify({
        version: 1,
        target: { kind: 'goal', name: 'Site' },
        tasks: [
          { name: '同名タスク', date: null, memo: null },
          { name: '連番タスク', date: null, memo: null },
        ],
      }),
    )

    const stop = h.start()
    await tick()

    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.lastNoticeText()).toBe('「Site」で今のノートと一致しない AI の案が 1 件あります。')

    await h.openReviewFromNotice()
    expect(checkbox('task-0').disabled).toBe(false)
    expect(checkbox('task-1').disabled).toBe(true)
    stop()
  })

  test('エスケープされた見出し行を含むゴール目的セクションや英語ロケールの表示でも正しく照合・案内する', async () => {
    setObsidianLanguage('en')
    const h = createHarness('goal')
    h.putNote(
      h.targetPath,
      '---\nstatus: in-progress\n---\n\n## Purpose\n\n\\# Escaped heading\nBody line\n\n## Success line\n\nOld line\n',
    )

    h.files.set(
      PROPOSAL_PATH,
      JSON.stringify({
        version: 1,
        target: { kind: 'goal', name: 'Site' },
        update: { purpose: '# Escaped heading\nBody line', successLine: 'New line' },
        tasks: [],
      }),
    )

    const stop = h.start()
    await tick()

    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.lastNoticeText()).toBe('AI suggestions for “Site” that differ from your notes (1)')

    await h.openReviewFromNotice()
    expect(checkbox('purpose').disabled).toBe(true)
    expect(checkbox('successLine').disabled).toBe(false)
    const badges = Array.from(modal().querySelectorAll('.taskchute-proposal-confirm__new'), el => el.textContent)
    expect(badges).toEqual(['✓ Already applied'])
    stop()
  })

  test('同名でも宛先のリンクがないタスクや子ゴールは反映済みにしない', async () => {
    const h = createHarness()
    h.putNote('Tasks/Plan.md', '# Plan')
    h.putNote('Goals/Child.md', '## Success line\n\nDone')
    h.files.set(PROPOSAL_PATH, JSON.stringify({
      version: 1, target: { kind: 'goal', name: 'Site' },
      tasks: [{ name: 'Plan' }], goals: [{ name: 'Child', successLine: 'Done' }],
    }))
    const stop = h.start()
    await tick()
    expect(h.lastNoticeText()).toContain('2 件')
    stop()
  })

  test('記録済みと本文一致の和で全件なら通知せず、ファイルも変更しない', async () => {
    const h = createHarness()
    h.files.set(PROPOSAL_PATH, JSON.stringify({
      version: 1, target: { kind: 'goal', name: 'Site' },
      tasks: [{ name: 'Plan' }], update: { purpose: 'Old purpose' },
    }))
    h.files.set(RECORD_PATH, '["task:plan"]')
    const before = [...h.files]
    const stop = h.start()
    await tick()
    expect(h.notify).not.toHaveBeenCalled()
    expect([...h.files]).toEqual(before)
    stop()
  })

  test('確認中に同じタスクが追加されたら二重に作らず案を残す', async () => {
    const h = createHarness()
    h.files.set(PROPOSAL_PATH, JSON.stringify({
      version: 1, target: { kind: 'goal', name: 'Site' }, tasks: [{ name: 'Plan' }],
    }))
    const stop = h.start()
    await tick()
    await h.openReviewFromNotice()
    h.putNote('Tasks/Plan.md', '---\ngoal: "[[Site]]"\n---\n\n# Plan\n')
    checkbox('task-0').click()
    saveButton().click()
    await tick()
    expect(h.createTaskSpy).not.toHaveBeenCalled()
    expect(h.files.has(PROPOSAL_PATH)).toBe(true)
    stop()
  })

  test.each([
    ['日付を移したタスク', { tasks: [{ name: 'Plan', date: '2026-12-28' }] }, 'Tasks/Plan.md',
      '---\ngoal: "[[Site]]"\ntarget_date: "2026-12-29"\n---\n# Plan'],
    ['メモに追記したタスク', { tasks: [{ name: 'Plan', memo: '最初' }] }, 'Tasks/Plan.md',
      '---\ngoal: "[[Site]]"\n---\n# Plan\n\n最初\n追記'],
    ['期限を変えた子ゴール', { tasks: [], goals: [{ name: 'Plan', due: '2026-12-28', successLine: 'Done' }] }, 'Goals/Plan.md',
      '---\nparent_goal: "[[Site]]"\ndue: "2026-12-29"\n---\n## 達成ライン\n\nDone'],
  ] as const)('%sは未反映と断定せず確認を促す', async (_, parts, file, body) => {
    const h = createHarness()
    h.putNote(file, body)
    h.files.set(PROPOSAL_PATH, JSON.stringify({ version: 1, target: { kind: 'goal', name: 'Site' }, ...parts }))
    const stop = h.start()
    await tick()
    expect(h.lastNoticeText()).toContain('確認できません')
    await h.openReviewFromNotice()
    expect(modal().querySelector('[role="alert"]')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
    expect(h.createTaskSpy).not.toHaveBeenCalled()
    stop()
  })

  test.each(['older', 'unknown'])('日付のない案と作成時刻が %s の同名タスクは確認を促し、手動選択を許す', async age => {
    const h = createHarness()
    h.putNote('Tasks/Plan.md', '---\ngoal: "[[Site]]"\ntarget_date: "2026-11-20"\n---\n# Plan', Date.now() - 30 * 86_400_000)
    if (age === 'unknown') h.vault.adapter.stat.mockResolvedValue(null)
    h.files.set(PROPOSAL_PATH, JSON.stringify({ version: 1, target: { kind: 'goal', name: 'Site' }, tasks: [{ name: 'Plan' }] }))
    const stop = h.start()
    await tick()
    expect(h.lastNoticeText()).toContain('確認できません')
    await h.openReviewFromNotice()
    expect(modal().querySelector('[role="alert"]')).toBeTruthy()
    expect(checkbox('task-0').disabled).toBe(false)
    expect(checkbox('task-0').checked).toBe(false)
    stop()
  })

  test.each([
    ['同名のゴールに解決される短いリンク', 'project: "[[Site]]"', true],
    ['明示パスが別のプロジェクト', 'project: "[[Site]]"\nproject_path: "Projects/Other.md"', false],
    ['明示パスでのみ宛先に一致', 'project: "[[Other]]"\nproject_path: "Projects/Site.md"', true],
  ] as const)('プロジェクト宛てのタスクを判定する（%s）', async (_, link, applied) => {
    const h = createHarness('project')
    h.putNote('Projects/Other.md', '# Other')
    const goal = h.putNote('Goals/Site.md', '# Site')
    if (!link.includes('project_path')) jest.spyOn(h.host.app.metadataCache, 'getFirstLinkpathDest').mockReturnValue(goal)
    h.putNote('Tasks/Plan.md', '---\n' + link + '\n---\n# Plan')
    h.files.set(PROPOSAL_PATH, JSON.stringify({ version: 1, target: { kind: 'project', name: 'Site' }, tasks: [{ name: 'Plan' }] }))
    const stop = h.start()
    await tick()
    expect(h.notify).toHaveBeenCalledTimes(applied ? 0 : 1)
    stop()
  })

  test('反映記録がなく手編集後に再起動したときは、未反映と断定せず今のノートと異なる件数を知らせる', async () => {
    const h = createHarness('goal')
    h.files.set(PROPOSAL_PATH, JSON.stringify({
      version: 1, target: { kind: 'goal', name: 'Site' }, tasks: [],
      update: { purpose: 'Old purpose', successLine: 'Old line' },
    }))
    const stop = h.start()
    await tick()
    expect(h.notify).not.toHaveBeenCalled()
    stop()

    const edited = h.files.get(h.targetPath)!.replace('Old purpose', '手で直した目的')
    h.putNote(h.targetPath, edited)
    const stopAgain = h.start()
    await tick()
    expect(h.lastNoticeText()).toBe('「Site」で今のノートと一致しない AI の案が 1 件あります。')
    await tick(30_000)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.files.get(h.targetPath)).toBe(edited)
    stopAgain()
  })

  test('全件一致した案は同じ起動中にノートを編集しても再通知せず、案が変われば通知する', async () => {
    const h = createHarness()
    const proposal = { version: 1, target: { kind: 'goal', name: 'Site' }, tasks: [], update: { purpose: 'Old purpose' } }
    h.files.set(PROPOSAL_PATH, JSON.stringify(proposal))
    const stop = h.start()
    await tick()
    h.putNote(h.targetPath, '## 目的\n\n手で直した目的')
    await tick(30_000)
    expect(h.notify).not.toHaveBeenCalled()
    h.files.set(PROPOSAL_PATH, JSON.stringify({ ...proposal, update: { purpose: '別案' } }))
    await tick(30_000)
    expect(h.lastNoticeText()).toContain('1 件')
    stop()
  })
})
