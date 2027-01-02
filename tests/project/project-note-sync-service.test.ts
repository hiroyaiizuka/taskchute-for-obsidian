import { TFile, type App } from 'obsidian'
import type { DayState, PathManagerLike, TaskInstance } from '@/types'
import { ProjectNoteSyncService } from '@/features/project/services/ProjectNoteSyncService'
import { upsertLogEntry } from '@/features/project/services/projectNoteLogMarkdown'
import { CommentsController } from '@/features/comments/CommentsController'
import DayStateStoreService from '@/services/DayStateStoreService'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'

jest.mock('@/ui/modals/ConfirmModal', () => ({
  showConfirmModal: jest.fn(),
}))

function createMockVault(initialFiles: Record<string, string>) {
  const storage = new Map<string, string>(Object.entries(initialFiles))
  const files = new Map<string, TFile>()

  const getOrCreateTFile = (path: string): TFile => {
    let file = files.get(path)
    if (!file) {
      file = new TFile()
      file.path = path
      file.basename = path.split('/').pop()?.replace(/\.md$/, '') ?? ''
      file.extension = 'md'
      files.set(path, file)
    }
    return file
  }

  const vault = {
    getAbstractFileByPath: jest.fn((path: string) => {
      if (!storage.has(path)) return null
      return getOrCreateTFile(path)
    }),
    read: jest.fn(async (file: TFile) => storage.get(file.path) ?? ''),
    modify: jest.fn(async (file: TFile, data: string) => {
      storage.set(file.path, data)
    }),
    // Reads through vault.read, so a test that slows reads slows this too.
    process: jest.fn(async (file: TFile, fn: (data: string) => string) => {
      const next = fn(await vault.read(file))
      storage.set(file.path, next)
      return next
    }),
  }

  return {
    app: { vault } as unknown as App,
    storage,
    vault,
  }
}

function makeInstance(overrides: Partial<TaskInstance> = {}): TaskInstance {
  return {
    instanceId: 'inst-1',
    state: 'running',
    slotKey: '12:00-16:00',
    startTime: new Date(2026, 11, 6, 15, 30, 0),
    task: {
      path: 'TASKS/talk.md',
      name: '登壇',
      displayTitle: '登壇',
      projectPath: 'PROJECTS/Launch.md',
      projectTitle: 'Launch',
    },
    ...overrides,
  } as unknown as TaskInstance
}

const at = (year: number, month: number, day: number, hour: number, minute: number) =>
  new Date(year, month - 1, day, hour, minute, 0).getTime()

describe('ProjectNoteSyncService', () => {
  const createService = (initialFiles: Record<string, string> = {}) => {
    const mock = createMockVault(initialFiles)
    const pathManager = {
      getProjectFolderPath: jest.fn(() => 'PROJECTS'),
    } as unknown as PathManagerLike
    return {
      service: new ProjectNoteSyncService(mock.app, pathManager),
      ...mock,
    }
  }

  it('appends new comment lines for the same task on the same date', () => {

    const initialLogBody = [
      '- [[2025-05-02]]',
      '    - Project Task',
      '        - First comment',
    ].join('\n')

    const nextCommentLines = ['        - Second comment']

    const updated = upsertLogEntry(
      initialLogBody,
      '2025-05-02',
      'Project Task',
      nextCommentLines,
    )

    expect(updated.trim()).toBe(
      [
        '- [[2025-05-02]]',
        '    - Project Task',
        '        - First comment',
        '        - Second comment',
      ].join('\n'),
    )
  })

  describe('syncRunningComment (LEV-462)', () => {
    it('adds running comments with HH:MM timestamps in order and appends the post-execution comment at the end', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: '# Launch\n\nOverview.\n',
      })
      const inst = makeInstance()

      await service.syncRunningComment(projectPath, inst, {
        type: 'add',
        dateKey: '2026-12-06',
        comment: { at: at(2026, 12, 6, 15, 34), text: '今登壇中です。すごい緊張しています' },
      })
      await service.syncRunningComment(projectPath, inst, {
        type: 'add',
        dateKey: '2026-12-06',
        comment: { at: at(2026, 12, 6, 15, 42), text: '質疑応答に入った' },
      })
      await service.updateProjectNote(projectPath, inst, {
        executionComment: '無事に終わった',
      })

      expect(storage.get(projectPath)).toBe(
        [
          '# Launch',
          '',
          'Overview.',
          '',
          '## log',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 今登壇中です。すごい緊張しています',
          '        - 15:42 質疑応答に入った',
          '        - ✓ 無事に終わった',
          '',
        ].join('\n'),
      )
    })

    it('does not write a duplicate when adding the same running comment twice', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage, vault } = createService({
        [projectPath]: '# Launch\n\n## ログ\n',
      })
      const inst = makeInstance()
      const comment = { at: at(2026, 12, 6, 15, 34), text: 'メモ' }

      expect(await service.syncRunningComment(projectPath, inst, { type: 'add', comment })).toBe(true)
      expect(await service.syncRunningComment(projectPath, inst, { type: 'add', comment })).toBe(false)

      expect(vault.process).toHaveBeenCalledTimes(1)
      expect(storage.get(projectPath)).toBe(
        [
          '# Launch',
          '',
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 メモ',
          '',
        ].join('\n'),
      )
    })

    it('updates a running comment in place without duplicating and preserves later and post-execution comments', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: [
          '# Launch',
          '',
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 誤字あり',
          '        - 15:40 次のメモ',
          '        - 実行後コメント',
          '',
        ].join('\n'),
      })
      const inst = makeInstance()
      const t = at(2026, 12, 6, 15, 34)

      const changed = await service.syncRunningComment(projectPath, inst, {
        type: 'update',
        previous: { at: t, text: '誤字あり' },
        comment: { at: t, text: '修正済み' },
      })

      expect(changed).toBe(true)
      expect(storage.get(projectPath)).toBe(
        [
          '# Launch',
          '',
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 修正済み',
          '        - 15:40 次のメモ',
          '        - 実行後コメント',
          '',
        ].join('\n'),
      )
    })

    it('deletes a running comment while keeping remaining execution and manual comments intact', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: [
          '# Launch',
          '',
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 消すメモ',
          '        - 手書きメモ',
          '',
        ].join('\n'),
      })
      const inst = makeInstance()

      const changed = await service.syncRunningComment(projectPath, inst, {
        type: 'delete',
        comment: { at: at(2026, 12, 6, 15, 34), text: '消すメモ' },
      })

      expect(changed).toBe(true)
      expect(storage.get(projectPath)).toBe(
        [
          '# Launch',
          '',
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 手書きメモ',
          '',
        ].join('\n'),
      )
    })

    it('removes empty task and date entries when deleting the last comment, while keeping following sections intact', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: [
          '# Launch',
          '',
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 唯一のメモ',
          '',
          '## メモ',
          '残したい内容',
          '',
        ].join('\n'),
      })
      const inst = makeInstance()

      const changed = await service.syncRunningComment(projectPath, inst, {
        type: 'delete',
        comment: { at: at(2026, 12, 6, 15, 34), text: '唯一のメモ' },
      })

      expect(changed).toBe(true)
      expect(storage.get(projectPath)).toBe(
        [
          '# Launch',
          '',
          '## ログ',
          '',
          '## メモ',
          '残したい内容',
          '',
        ].join('\n'),
      )
    })

    it('keeps sibling tasks under the same date when deleting the last comment of one task', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 消すメモ',
          '    - 別タスク',
          '        - 残るコメント',
          '',
        ].join('\n'),
      })
      const inst = makeInstance()

      await service.syncRunningComment(projectPath, inst, {
        type: 'delete',
        comment: { at: at(2026, 12, 6, 15, 34), text: '消すメモ' },
      })

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 別タスク',
          '        - 残るコメント',
          '',
        ].join('\n'),
      )
    })

    it('formats multiline running comments as child bullets and supports edit, delete, and post-execution comment after them', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: '## ログ\n',
      })
      const inst = makeInstance()
      const t = at(2026, 12, 6, 15, 34)

      await service.syncRunningComment(projectPath, inst, {
        type: 'add',
        comment: { at: t, text: '1行目\n2行目\n\n3行目' },
      })

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 1行目',
          '            - 2行目',
          '            - 3行目',
          '',
        ].join('\n'),
      )

      await service.updateProjectNote(projectPath, inst, { executionComment: '振り返り\n次回もこうする' })
      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 1行目',
          '            - 2行目',
          '            - 3行目',
          '        - ✓ 振り返り',
          '            - 次回もこうする',
          '',
        ].join('\n'),
      )

      await service.syncRunningComment(projectPath, inst, {
        type: 'update',
        previous: { at: t, text: '1行目\n2行目\n\n3行目' },
        comment: { at: t, text: '1行にまとめた' },
      })
      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 1行にまとめた',
          '        - ✓ 振り返り',
          '            - 次回もこうする',
          '',
        ].join('\n'),
      )

      await service.syncRunningComment(projectPath, inst, {
        type: 'delete',
        comment: { at: t, text: '1行にまとめた' },
      })
      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - ✓ 振り返り',
          '            - 次回もこうする',
          '',
        ].join('\n'),
      )
    })

    it('matches tab-indented lines when editing or deleting', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: [
          '## ログ',
          '- [[2026-12-06]]',
          '\t- 登壇',
          '\t\t- 15:34 タブ書式',
          '',
        ].join('\n'),
      })
      const inst = makeInstance()
      const t = at(2026, 12, 6, 15, 34)

      await service.syncRunningComment(projectPath, inst, {
        type: 'update',
        previous: { at: t, text: 'タブ書式' },
        comment: { at: t, text: '更新後' },
      })

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 更新後',
          '',
        ].join('\n'),
      )
    })

    it('does not create a log section or modify the note when deleting an absent comment', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const initial = '# Launch\n\nNo log section yet.\n'
      const { service, storage, vault } = createService({ [projectPath]: initial })
      const inst = makeInstance()

      const changed = await service.syncRunningComment(projectPath, inst, {
        type: 'delete',
        comment: { at: at(2026, 12, 6, 15, 34), text: '存在しないメモ' },
      })

      expect(changed).toBe(false)
      expect(vault.process).not.toHaveBeenCalled()
      expect(storage.get(projectPath)).toBe(initial)
    })

    it('appends the edited text without duplicating if the previous comment was not yet in the note', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({ [projectPath]: '## ログ\n' })
      const inst = makeInstance()
      const t = at(2026, 12, 6, 15, 34)

      await service.syncRunningComment(projectPath, inst, {
        type: 'update',
        previous: { at: t, text: '紐付け前のメモ' },
        comment: { at: t, text: '紐付け後に編集' },
      })

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 紐付け後に編集',
          '',
        ].join('\n'),
      )
    })

    it('anchors the date block to inst.startTime even across midnight, and falls back to dateKey', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({ [projectPath]: '## ログ\n' })

      const crossMidnightInst = makeInstance({
        startTime: new Date(2026, 11, 6, 23, 50, 0),
      })
      await service.syncRunningComment(projectPath, crossMidnightInst, {
        type: 'add',
        dateKey: '2026-12-06',
        comment: { at: at(2026, 12, 7, 0, 5), text: '日付をまたいだメモ' },
      })

      const noStartInst = makeInstance({
        startTime: undefined,
        task: {
          path: 'TASKS/other.md',
          name: '整理',
          displayTitle: '整理',
          projectPath,
          projectTitle: 'Launch',
        },
      } as unknown as Partial<TaskInstance>)
      await service.syncRunningComment(projectPath, noStartInst, {
        type: 'add',
        dateKey: '2026-12-05',
        comment: { at: at(2026, 12, 5, 10, 0), text: 'フォールバック日' },
      })

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 00:05 日付をまたいだメモ',
          '',
          '- [[2026-12-05]]',
          '    - 整理',
          '        - 10:00 フォールバック日',
          '',
        ].join('\n'),
      )
    })

    it('serializes concurrent writes to the same project note so rapid comments are never lost', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage, vault } = createService({
        [projectPath]: '## ログ\n',
      })
      let reads = 0
      const baseRead = vault.read
      vault.read = jest.fn(async (file: TFile) => {
        reads += 1
        const current = await baseRead(file)
        await new Promise((resolve) => setTimeout(resolve, reads === 1 ? 15 : 1))
        return current
      })

      const inst = makeInstance()
      await Promise.all([
        service.syncRunningComment(projectPath, inst, {
          type: 'add',
          comment: { at: at(2026, 12, 6, 15, 34), text: '1つ目' },
        }),
        service.syncRunningComment(projectPath, inst, {
          type: 'add',
          comment: { at: at(2026, 12, 6, 15, 35), text: '2つ目' },
        }),
        service.updateProjectNote(projectPath, inst, {
          executionComment: '完了コメント',
        }),
      ])

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 1つ目',
          '        - 15:35 2つ目',
          '        - ✓ 完了コメント',
          '',
        ].join('\n'),
      )
    })

    it('syncs end-to-end from CommentsController add/edit/delete through post-execution comment without duplicates, and ignores unlinked tasks', async () => {
      const dateKey = '2026-12-06'
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage, vault } = createService({
        [projectPath]: '# Launch\n\n## ログ\n',
      })
      const emptyDay: DayState = {
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
      }
      const store = new DayStateStoreService({
        dayStateService: {
          loadDay: jest.fn(async () => emptyDay),
          saveDay: jest.fn(async () => undefined),
          mergeDayState: jest.fn(),
          clearCache: jest.fn(),
          getDateFromKey: jest.fn(),
          renameTaskPath: jest.fn(),
        },
        getCurrentDateString: () => dateKey,
        parseDateString: (key: string) => new Date(`${key}T00:00:00`),
      })
      await store.ensure(dateKey)

      const linkedInst = makeInstance({ instanceId: 'linked-1' })
      const unlinkedInst = makeInstance({
        instanceId: 'unlinked-1',
        task: {
          path: 'TASKS/solo.md',
          name: '単独タスク',
          displayTitle: '単独タスク',
          frontmatter: {},
        },
      } as unknown as Partial<TaskInstance>)
      const instances = [linkedInst, unlinkedInst]
      const pendingSyncs: Array<Promise<unknown>> = []
      let lastNotification!: () => void
      const notified = new Promise<void>(resolve => { lastNotification = resolve })

      const root = document.createElement('div')
      document.body.appendChild(root)
      const area = root.createDiv({ cls: 'taskchute-list-area' })
      const list = area.createDiv()

      // eslint-disable-next-line prefer-const -- referenced by rerender callback
      let controller: CommentsController
      const rerender = () => {
        list.empty()
        for (const inst of instances) {
          const panel = controller.renderPanel(inst)
          if (panel) list.appendChild(panel)
        }
        controller.renderDay()
      }

      controller = new CommentsController({
        app: {} as App,
        tv: (_key, fallback) => fallback,
        store,
        getDateKey: () => dateKey,
        isViewingToday: () => true,
        getRoot: () => root,
        getDayLabel: () => '12/6 Sun',
        rerender,
        getInstanceTitle: (id) => instances.find((i) => i.instanceId === id)?.task.name ?? '',
        getCommandTargetInstanceId: () => linkedInst.instanceId,
        getRunningInstanceIds: () => instances.map((i) => i.instanceId),
        isNarrow: () => false,
        isPhone: () => false,
        isDayCommentsEnabled: () => false,
        isRowCommentsEnabled: () => false,
        onRunningCommentChanged: (change) => {
          if (change.comment.instanceId === unlinkedInst.instanceId) lastNotification()
          const target = instances.find((i) => i.instanceId === change.comment.instanceId)
          if (!target) return
          const path = service.getProjectNotePath(target)
          if (!path) return
          const p = service.syncRunningComment(path, target, change)
          pendingSyncs.push(p)
          return p.then(() => undefined)
        },
        registerCleanup: () => undefined,
      })
      controller.mountDay(area)

      jest.useFakeTimers()
      try {
        // 1. Add two running comments on the linked task
        jest.setSystemTime(new Date(2026, 11, 6, 15, 34, 0))
        controller.togglePanel(linkedInst)
        const getComposer = () => list.querySelector<HTMLTextAreaElement>('.taskchute-day-comments-window__input textarea')!
        getComposer().value = '今登壇中です。すごい緊張しています'
        getComposer().dispatchEvent(new Event('input'))
        getComposer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
        await Promise.resolve()
        await Promise.resolve()

        jest.setSystemTime(new Date(2026, 11, 6, 15, 40, 0))
        getComposer().value = '消す予定のメモ'
        getComposer().dispatchEvent(new Event('input'))
        getComposer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
        await Promise.resolve()
        await Promise.resolve()

        // 2. Edit first running comment
        list.querySelectorAll<HTMLButtonElement>('.taskchute-comment-edit')[0].click()
        const editInput = list.querySelector<HTMLTextAreaElement>('li.is-editing textarea')!
        editInput.value = '今登壇中です。落ち着いてきた'
        editInput.dispatchEvent(new Event('input'))
        editInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))

        // 3. Delete second running comment
        ;(showConfirmModal as jest.Mock).mockResolvedValueOnce(true)
        list.querySelectorAll<HTMLButtonElement>('.taskchute-comment-delete')[1].click()
        await Promise.resolve()
        await Promise.resolve()

        // 4. Add running comment on unlinked task (should not touch project note)
        controller.togglePanel(unlinkedInst)
        getComposer().value = 'プロジェクトなしメモ'
        getComposer().dispatchEvent(new Event('input'))
        getComposer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
        await notified
        expect(pendingSyncs).toHaveLength(4)
        await Promise.all(pendingSyncs)
        const modifiesBeforeCompletion = vault.process.mock.calls.length

        // 5. Save post-execution comment on linked task
        await service.updateProjectNote(projectPath, linkedInst, {
          executionComment: '最後までやり切った',
        })

        expect(vault.process.mock.calls.length).toBe(modifiesBeforeCompletion + 1)
        expect(storage.get(projectPath)).toBe(
          [
            '# Launch',
            '',
            '## ログ',
            '- [[2026-12-06]]',
            '    - 登壇',
            '        - 15:34 今登壇中です。落ち着いてきた',
            '        - ✓ 最後までやり切った',
            '',
          ].join('\n'),
        )
      } finally {
        jest.useRealTimers()
        document.body.empty()
      }
    })

    it('preserves existing legacy execution comments (without checkmark) and appends multiple same-day runs chronologically', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: [
          '## ログ',
          '- [[2026-12-05]]',
          '    - 登壇',
          '        - 以前の印なし実行後コメント',
          '',
        ].join('\n'),
      })
      const run1 = makeInstance({ instanceId: 'run-1', startTime: new Date(2026, 11, 6, 10, 0, 0) })
      const run2 = makeInstance({ instanceId: 'run-2', startTime: new Date(2026, 11, 6, 15, 0, 0) })

      await service.syncRunningComment(projectPath, run1, {
        type: 'add',
        comment: { at: at(2026, 12, 6, 10, 15), text: '1回目メモ' },
      })
      await service.updateProjectNote(projectPath, run1, { executionComment: '1回目完了' })
      await service.syncRunningComment(projectPath, run2, {
        type: 'add',
        comment: { at: at(2026, 12, 6, 15, 20), text: '2回目メモ' },
      })
      await service.updateProjectNote(projectPath, run2, { executionComment: '2回目完了' })

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 10:15 1回目メモ',
          '        - ✓ 1回目完了',
          '        - 15:20 2回目メモ',
          '        - ✓ 2回目完了',
          '',
          '- [[2026-12-05]]',
          '    - 登壇',
          '        - 以前の印なし実行後コメント',
          '',
        ].join('\n'),
      )
    })

    it('replaces the post-execution comment in place when it is edited, and removes it when emptied', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({ [projectPath]: '## ログ\n' })
      const inst = makeInstance({ state: 'done' })

      await service.syncRunningComment(projectPath, inst, {
        type: 'add',
        comment: { at: at(2026, 12, 6, 15, 34), text: '途中メモ' },
      })
      await service.updateProjectNote(projectPath, inst, { executionComment: '最初の振り返り' })
      await service.updateProjectNote(projectPath, inst, {
        executionComment: '直した振り返り\n2行目',
        previousExecutionComment: '最初の振り返り',
      })

      expect(storage.get(projectPath)).toBe(
        [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 途中メモ',
          '        - ✓ 直した振り返り',
          '            - 2行目',
          '',
        ].join('\n'),
      )

      await service.updateProjectNote(projectPath, inst, {
        executionComment: '',
        previousExecutionComment: '直した振り返り\n2行目',
      })
      expect(storage.get(projectPath)).toBe(
        ['## ログ', '- [[2026-12-06]]', '    - 登壇', '        - 15:34 途中メモ', ''].join('\n'),
      )
    })

    it('replaces a one-line post-execution comment written before the ✓ mark', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: ['## ログ', '- [[2026-12-06]]', '    - 登壇', '        - 印なしの振り返り', ''].join('\n'),
      })
      const inst = makeInstance({ state: 'done' })

      await service.updateProjectNote(projectPath, inst, {
        executionComment: '直した',
        previousExecutionComment: '印なしの振り返り',
      })

      expect(storage.get(projectPath)).toBe(
        ['## ログ', '- [[2026-12-06]]', '    - 登壇', '        - ✓ 直した', ''].join('\n'),
      )
    })

    it('keeps the task line when a handwritten note follows the deleted comment after a blank line', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, storage } = createService({
        [projectPath]: [
          '## ログ',
          '- [[2026-12-06]]',
          '    - 登壇',
          '        - 15:34 消すコメント',
          '',
          '        - 手書きのメモ',
          '',
        ].join('\n'),
      })

      await service.syncRunningComment(projectPath, makeInstance(), {
        type: 'delete',
        comment: { at: at(2026, 12, 6, 15, 34), text: '消すコメント' },
      })

      expect(storage.get(projectPath)).toBe(
        ['## ログ', '- [[2026-12-06]]', '    - 登壇', '        - 手書きのメモ', ''].join('\n'),
      )
    })

    it('writes through vault.process, never a read and a separate modify', async () => {
      const projectPath = 'PROJECTS/Launch.md'
      const { service, vault } = createService({ [projectPath]: '## ログ\n' })

      await service.syncRunningComment(projectPath, makeInstance(), {
        type: 'add',
        comment: { at: at(2026, 12, 6, 15, 34), text: 'メモ' },
      })
      await service.updateProjectNote(projectPath, makeInstance({ state: 'done' }), { executionComment: '完了' })

      expect(vault.process).toHaveBeenCalledTimes(2)
      expect(vault.modify).not.toHaveBeenCalled()
    })
  })
})
