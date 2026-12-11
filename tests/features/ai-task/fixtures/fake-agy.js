#!/usr/bin/env node
'use strict'

// Minimal stand-in for `agy -p PROMPT --output-format stream-json`.
// Emits v1.5.28-shaped NDJSON envelopes (`event`: init / step_update / result).

const argv = process.argv.slice(2)

if (argv.includes('--fail-run')) {
  console.log(
    JSON.stringify({
      event: 'init',
      conversation_id: 'agy-fail-session',
      init: { model: 'gemini-4-neon', cwd: process.cwd() },
    }),
  )
  console.log(
    JSON.stringify({
      event: 'result',
      result: {
        conversation_id: 'agy-fail-session',
        status: 'ERROR',
        response: '',
        error: 'Authentication required',
        num_turns: 0,
      },
    }),
  )
  process.exit(1)
}

const resumeIndex = argv.indexOf('--resume')
const resumeId =
  resumeIndex >= 0 && resumeIndex + 1 < argv.length
    ? argv[resumeIndex + 1]
    : undefined
const sessionId = resumeId ?? 'fake-agy-session'

const lines = [
  {
    event: 'init',
    conversation_id: sessionId,
    init: { model: 'gemini-4-neon', cwd: process.cwd() },
  },
  {
    event: 'step_update',
    step_update: {
      conversation_id: sessionId,
      step_index: 0,
      state: 'DONE',
      step_type: 'user_input',
    },
  },
  {
    event: 'step_update',
    step_update: {
      conversation_id: sessionId,
      step_index: 1,
      state: 'ACTIVE',
      step_type: 'agent_response',
      text_delta: resumeId ? 'Follow-up from fake agy' : 'Hello from fake agy',
    },
  },
  {
    event: 'step_update',
    step_update: {
      conversation_id: sessionId,
      step_index: 1,
      state: 'DONE',
      step_type: 'agent_response',
      text_delta: '\n',
    },
  },
  {
    event: 'step_update',
    step_update: {
      conversation_id: sessionId,
      step_index: 2,
      state: 'ACTIVE',
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: {
        name: 'run_command',
        parameters: { command: 'echo hi' },
      },
    },
  },
  {
    event: 'step_update',
    step_update: {
      conversation_id: sessionId,
      step_index: 2,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: {
        name: 'run_command',
        output: 'hi\n',
      },
    },
  },
  {
    event: 'result',
    result: {
      conversation_id: sessionId,
      status: 'SUCCESS',
      response: resumeId ? 'Follow-up from fake agy\n' : 'Hello from fake agy\n',
      num_turns: 2,
    },
  },
]

for (const entry of lines) {
  console.log(JSON.stringify(entry))
}
process.exit(0)
