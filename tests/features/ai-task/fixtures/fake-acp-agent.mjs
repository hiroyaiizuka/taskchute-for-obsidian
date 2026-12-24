/**
 * A small ACP agent for the integration tests. What it does depends on the
 * text of the message, and on FAKE_* variables for how it starts.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

if (process.argv.includes('--login')) {
  console.log('Open https://example.com/login?code=1\nLogged in badly')
  process.exit(process.env.FAKE_LOGIN_EXIT ? Number(process.env.FAKE_LOGIN_EXIT) : 0)
}
if (process.env.FAKE_CRASH) {
  console.error('Cannot find module zod')
  process.exit(1)
}

let SESSION = 'session-1'
let sessions = 0
const said = []
let turn = null
let nextRequest = 100
const waiting = new Map()

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const update = (value, sessionId = SESSION) =>
  send({ method: 'session/update', params: { sessionId, update: value } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const ask = (method, params) =>
  new Promise((resolve) => {
    nextRequest += 1
    waiting.set(nextRequest, resolve)
    send({ id: nextRequest, method, params })
  })
const modelOption = (currentValue) => [
  { type: 'select', id: 'model', name: 'Model', currentValue, options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] },
]

const quotaPools = (usedPercent) => [{ poolId: 'plan', state: 'available', meters: [{ meterId: 'weekly', window: 'P7D', usedPercent }] }]

async function prompt(id, text) {
  const finish = (stopReason) => {
    turn = null
    send({ id, result: { stopReason } })
  }
  turn = finish
  if (text === 'permission') {
    const answer = await ask('session/request_permission', {
      sessionId: SESSION,
      toolCall: { toolCallId: 't1', title: 'Write a file' },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
    })
    say(JSON.stringify(answer.result))
    if (turn) finish('end_turn')
  } else if (text === 'unsupported') {
    const answer = await ask('fs/read_text_file', { sessionId: SESSION, path: '/x' })
    say(String(answer.error.code))
    finish('end_turn')
  } else if (text === 'child') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    say(String(child.pid))
  } else if (text === 'late permission') {
    // Asks only once it was told to stop, as when the two cross each other.
    turn = async () => {
      const answer = await ask('session/request_permission', { sessionId: SESSION, toolCall: { toolCallId: 't2' }, options: [] })
      say(answer.result.outcome.outcome)
      finish('cancelled')
    }
  } else if (text === 'quota') {
    send({ method: 'quota/status_update', params: { pools: quotaPools(90) } })
    finish('end_turn')
  } else if (text === 'what happened') {
    say(said.join(', '))
    finish('end_turn')
  } else if (text === 'crash') {
    console.error('out of memory')
    process.exit(3)
  } else if (text !== 'wait') {
    say(`echo: ${text}`)
    finish('end_turn')
  }
}

const handlers = {
  initialize: () => ({
    protocolVersion: 1,
    agentInfo: { name: 'fake', version: '1.2.3' },
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { close: {} },
      ...(process.env.FAKE_AUTH ? { auth: { status: {} } } : {}),
      ...(process.env.FAKE_QUOTA ? { quota: {} } : {}),
    },
    authMethods: [
      { id: 'browser', name: 'Sign in' },
      { id: 'command', name: 'Sign in with a command', type: 'terminal', args: ['--login'] },
      { id: 'screen', name: 'Sign in on a full screen', type: 'terminal', args: ['--cli'] },
      { id: 'key', name: 'Use an API key' },
    ],
  }),
  'auth/status': () => ({ state: process.env.FAKE_AUTH }),
  authenticate: () => ({}),
  'session/close': ({ sessionId }) => {
    said.push(`closed ${sessionId}`)
    return {}
  },
  'session/load': () => {
    say('said before')
    return { configOptions: modelOption('b') }
  },
  'quota/status': () => (process.env.FAKE_QUOTA === '1' ? { pools: quotaPools(40) } : { limits: [] }),
  'session/set_config_option': ({ value }) => ({ configOptions: modelOption(value) }),
}

process.stdout.write('a line that is not a message\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, ...answer } = JSON.parse(line)
  if (method === undefined) {
    waiting.get(id)?.(answer)
    return
  }
  if (method === 'session/new') {
    if (process.env.FAKE_AUTH === 'unauthenticated') {
      send({ id, error: { code: -32000, message: 'Authentication required' } })
      return
    }
    if (process.env.FAKE_SECOND_FAILS && sessions === 1) {
      say('still here')
      send({ id, error: { code: -32603, message: 'Internal error' } })
      return
    }
    sessions += 1
    if (sessions > 1) say('still here')
    SESSION = `session-${sessions}`
    update({ sessionUpdate: 'available_commands_update', availableCommands: [] })
    update({ sessionUpdate: 'plan', entries: [] }, 'another session')
    send({ id, result: { sessionId: SESSION, configOptions: modelOption('a') } })
  } else if (method === 'session/prompt') void prompt(id, params.prompt[0].text)
  else if (method === 'session/cancel') {
    said.push(`cancelled ${params.sessionId}`)
    turn?.('cancelled')
  } else if (method === 'authenticate' && process.env.FAKE_SLOW_LOGIN) said.push('sign-in started')
  else if (method === '$/cancel_request') said.push('withdrawn')
  else send({ id, result: handlers[method](params) })
})
