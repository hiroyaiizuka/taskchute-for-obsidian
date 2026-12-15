import { createAgentCliDetector } from '@/features/ai-task/services/detectAgentCli'

const resolveMock = jest.fn<Promise<string>, [string, { forceRefresh?: boolean }?]>()
const constructed: unknown[] = []

jest.mock('@/features/ai-task/services/BinaryLocator', () => ({
  BinaryLocator: jest.fn().mockImplementation(() => {
    const instance = { resolve: resolveMock, invalidateCache: jest.fn() }
    constructed.push(instance)
    return instance
  }),
}))
jest.mock('@/features/ai-task/services/NodeProcessGateway', () => ({
  NodeProcessGateway: jest.fn(),
}))

describe('createAgentCliDetector', () => {
  beforeEach(() => {
    resolveMock.mockReset()
    constructed.length = 0
  })

  test('after invalidate, detection asks a new locator, not a lookup still running with the old path', async () => {
    let finishOld: (value: string) => void = () => undefined
    resolveMock.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve }))
    const detector = createAgentCliDetector(() => ({}))

    const stale = detector.detect('antigravity', { forceRefresh: true })
    detector.invalidate('antigravity')
    resolveMock.mockResolvedValueOnce('/custom/bin/agy')
    await expect(detector.detect('antigravity', { forceRefresh: true })).resolves.toBe(true)

    expect(constructed).toHaveLength(2)
    finishOld('/old/agy')
    await stale
  })

  test('reports a CLI the locator cannot find as missing', async () => {
    resolveMock.mockRejectedValueOnce(new Error('not found'))
    const detector = createAgentCliDetector(() => ({}))
    await expect(detector.detect('cursor')).resolves.toBe(false)
  })
})
