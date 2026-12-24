import { createAgentCliDetector } from '@/features/ai-task/services/detectAgentCli'

const resolveMock = jest.fn<Promise<string>, [string, { forceRefresh?: boolean }?]>()

jest.mock('@/features/ai-task/services/BinaryLocator', () => ({
  BinaryLocator: jest.fn().mockImplementation(() => ({ resolve: resolveMock })),
}))
jest.mock('@/features/ai-task/services/NodeProcessGateway', () => ({
  NodeProcessGateway: jest.fn(),
}))

describe('createAgentCliDetector', () => {
  beforeEach(() => {
    resolveMock.mockReset()
  })

  test('reports a CLI the locator cannot find as missing', async () => {
    resolveMock.mockRejectedValueOnce(new Error('not found'))
    const detector = createAgentCliDetector(() => ({}))
    await expect(detector.detect('cursor')).resolves.toBe(false)
  })
})
