import { AcpConnection } from '@/features/ai-task/acp/AcpConnection'

function setUp() {
  const sent: unknown[] = []
  const onNotification = jest.fn()
  const connection = new AcpConnection((line) => sent.push(JSON.parse(line)), {
    onRequest: (method) => (method === 'fails' ? Promise.reject(new Error('no')) : undefined),
    onNotification,
  })
  const receive = (message: unknown) => connection.receive(`${JSON.stringify(message)}\n`)
  return { connection, sent, onNotification, receive }
}

describe('AcpConnection', () => {
  test('matches answers to requests in any order, however they are cut', async () => {
    const { connection, sent } = setUp()
    const first = connection.request('one', {})
    const second = connection.request('two', {})
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 0, method: 'one', params: {} },
      { jsonrpc: '2.0', id: 1, method: 'two', params: {} },
    ])
    const answers = '{"id":1,"result":"b"}\r\n{"id":0,"result":"a"}\n'
    for (const character of answers) connection.receive(character)
    await expect(Promise.all([first, second])).resolves.toEqual(['a', 'b'])
  })

  test('ignores lines that are not messages and answers nobody waits for', () => {
    const { connection, onNotification, sent } = setUp()
    connection.receive('Update available!\n\n[1]\nnull\n{"id":7,"result":1}\n{"method":"hello","params":1}\n')
    expect(onNotification.mock.calls).toEqual([['hello', 1]])
    expect(sent).toEqual([])
  })

  test('uses the details of an internal error as its message', async () => {
    const { connection, receive } = setUp()
    const request = connection.request('one', {})
    receive({ id: 0, error: { code: -32603, message: 'Internal error', data: { details: 'Rate limited' } } })
    await expect(request).rejects.toMatchObject({ code: -32603, message: 'Rate limited' })
  })

  test('answers a request it cannot serve with an error', async () => {
    const { sent, receive } = setUp()
    receive({ id: 'a', method: 'unknown' })
    receive({ id: 'b', method: 'fails' })
    await Promise.resolve()
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 'a', error: { code: -32601, message: 'Method not found: unknown' } },
      { jsonrpc: '2.0', id: 'b', error: { code: -32603, message: 'no' } },
    ])
  })

  test('fails open and later requests once closed', async () => {
    const { connection, sent } = setUp()
    const open = connection.request('one', {})
    connection.close(new Error('gone'))
    await expect(open).rejects.toThrow('gone')
    await expect(connection.request('two', {})).rejects.toThrow('gone')
    connection.notify('three', {})
    expect(sent).toHaveLength(1)
  })
})
