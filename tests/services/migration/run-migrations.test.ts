import { TFile, type App } from 'obsidian'
import { DATA_KINDS } from '@/services/migration/dataKinds'
import { dataVersionOf } from '@/services/migration/dataVersion'
import { runMigrations, type DataKind, type MigrationStep } from '@/services/migration/runMigrations'

type Data = { version?: number; log: string[] }

function createVault(initial: Record<string, Data | string>) {
  const store = new Map(
    Object.entries(initial).map(([path, data]) => [path, typeof data === 'string' ? data : JSON.stringify(data)]),
  )
  const files = [...store.keys()].map((path) => {
    const file = new TFile()
    file.path = path
    return file
  })
  const vault = {
    read: jest.fn(async (file: TFile) => store.get(file.path)!),
    process: jest.fn(async (file: TFile, change: (content: string) => string) => {
      const next = change(store.get(file.path)!)
      store.set(file.path, next)
      return next
    }),
  }
  const data = (path: string) => JSON.parse(store.get(path)!) as Data
  return { app: { vault } as unknown as App, vault, store, files, data }
}

const step = (to: number): MigrationStep => ({
  to,
  migrate: (content) => {
    const data = JSON.parse(content) as Data
    return JSON.stringify({ version: to, log: [...data.log, `to ${to}`] })
  },
})

const kindOf = (files: TFile[], steps: MigrationStep[]): DataKind => ({
  name: 'test data',
  files: () => files,
  versionOf: (content) => dataVersionOf((JSON.parse(content) as Data).version),
  steps,
})

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  jest.restoreAllMocks()
})

describe('runMigrations', () => {
  it('runs only the steps each file lacks, in order', async () => {
    const { app, files, data } = createVault({ none: { log: [] }, one: { version: 1, log: [] } })

    const report = await runMigrations(app, [kindOf(files, [step(1), step(2), step(3)])])

    expect(data('none')).toEqual({ version: 3, log: ['to 1', 'to 2', 'to 3'] })
    expect(data('one')).toEqual({ version: 3, log: ['to 2', 'to 3'] })
    expect(report).toEqual({ migrated: ['none', 'one'], failed: [] })
  })

  it('writes nothing the second time', async () => {
    const { app, vault, files } = createVault({ a: { log: [] } })
    const kinds = [kindOf(files, [step(1)])]
    await runMigrations(app, kinds)
    vault.process.mockClear()

    expect(await runMigrations(app, kinds)).toEqual({ migrated: [], failed: [] })
    expect(vault.process).not.toHaveBeenCalled()
  })

  it.each([
    ['newer than the last step', JSON.stringify({ version: 9, log: [] })],
    ['not a version', JSON.stringify({ version: 'abc', log: [] })],
  ])('leaves a file alone when its version is %s', async (_name, content) => {
    const { app, vault, store, files } = createVault({ a: content })

    await runMigrations(app, [kindOf(files, [step(1), step(2)])])

    expect(store.get('a')).toBe(content)
    expect(vault.process).not.toHaveBeenCalled()
  })

  it('starts again from what another writer saved while the file was migrated', async () => {
    const { app, store, files, data } = createVault({ a: { log: [] } })
    let interrupted = false
    const slow: MigrationStep = {
      to: 1,
      migrate: (content, file) => {
        if (!interrupted) {
          interrupted = true
          store.set('a', JSON.stringify({ log: ['written meanwhile'] }))
        }
        return step(1).migrate(content, file)
      },
    }

    const report = await runMigrations(app, [kindOf(files, [slow])])

    expect(data('a')).toEqual({ version: 1, log: ['written meanwhile', 'to 1'] })
    expect(report.migrated).toEqual(['a'])
  })

  it('gives up on a file that keeps changing, without writing over it', async () => {
    const { app, store, files, data } = createVault({ a: { log: [] } })
    let writes = 0
    const contested: MigrationStep = {
      to: 1,
      migrate: (content, file) => {
        writes += 1
        store.set('a', JSON.stringify({ log: [`write ${writes}`] }))
        return step(1).migrate(content, file)
      },
    }

    const report = await runMigrations(app, [kindOf(files, [contested])])

    expect(report).toEqual({ migrated: [], failed: ['a'] })
    expect(data('a')).toEqual({ log: [`write ${writes}`] })
  })

  it('leaves a file whose later step fails as it was and goes on with the others', async () => {
    const { app, files, data } = createVault({ a: { log: ['bad'] }, b: { log: [] } })
    const failing: MigrationStep = {
      to: 2,
      migrate: (content, file) => {
        if (file.path === 'a') throw new Error('broken')
        return step(2).migrate(content, file)
      },
    }

    const report = await runMigrations(app, [kindOf(files, [step(1), failing])])

    expect(data('a')).toEqual({ log: ['bad'] })
    expect(data('b')).toEqual({ version: 2, log: ['to 1', 'to 2'] })
    expect(report).toEqual({ migrated: ['b'], failed: ['a'] })
  })

  it('does not save the result of a step that forgot to write its number', async () => {
    const { app, files, data } = createVault({ a: { log: [] } })
    const forgetful: MigrationStep = { to: 1, migrate: () => JSON.stringify({ log: ['changed'] }) }

    const report = await runMigrations(app, [kindOf(files, [forgetful])])

    expect(report.failed).toEqual(['a'])
    expect(data('a')).toEqual({ log: [] })
  })

  it('rejects steps with a gap before touching any file', async () => {
    const { app, vault, files } = createVault({ a: { log: [] } })

    await expect(runMigrations(app, [kindOf(files, [step(1), step(3)])])).rejects.toThrow('not in order')
    expect(vault.read).not.toHaveBeenCalled()
  })

  it('stops between files when the plugin is unloaded', async () => {
    const { app, files, data } = createVault({ a: { log: [] }, b: { log: [] } })
    let checks = 0

    await runMigrations(app, [kindOf(files, [step(1)])], () => (checks += 1) > 1)

    expect(data('a').version).toBe(1)
    expect(data('b').version).toBeUndefined()
  })

  it('has no data to migrate yet, so it reads and writes nothing', async () => {
    const { app, vault } = createVault({ a: { log: [] } })

    expect(await runMigrations(app, DATA_KINDS)).toEqual({ migrated: [], failed: [] })
    expect(vault.read).not.toHaveBeenCalled()
    expect(vault.process).not.toHaveBeenCalled()
  })
})
