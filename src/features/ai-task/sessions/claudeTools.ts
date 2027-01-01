/**
 * AI Task - how a tool call of a Claude Code session is shown
 *
 * The same titles, kinds and contents as claude-agent-acp 0.119.0 gives them
 * when it replays the session.
 */

import type { ToolCallContent, ToolKind } from '@agentclientprotocol/sdk'
import { numberAt, recordAt, recordsAt, shown, shownText, stringAt, unknownForm } from './conversationRecords'
import type { JsonRecord } from './jsonLines'

export interface ClaudeCall {
  name: string
  input: JsonRecord
}

interface CallFacts {
  title: string
  kind: ToolKind
  content?: ToolCallContent[]
}

/** `text` in a code fence longer than any inside it. */
function fenced(text: string, info = ''): string {
  let fence = '```'
  for (const [, inner] of text.matchAll(/^ {0,3}(`{3,})/gmu)) {
    if (inner.length >= fence.length) fence = '`'.repeat(inner.length + 1)
  }
  return `${fence}${info}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`
}

/** Relative to the folder the session is opened in, when it is inside. */
function displayPath(path: string, cwd: string): string {
  const separator = /^[A-Za-z]:|^\\\\/u.test(cwd) ? '\\' : '/'
  const isAbsolute = separator === '/' ? path.startsWith('/') : /^[A-Za-z]:[\\/]|^\\\\/u.test(path)
  const partsOf = (whole: string) => {
    const parts: string[] = []
    for (const part of whole.split(separator === '/' ? '/' : /[\\/]/u)) {
      if (part === '..') parts.pop()
      else if (part !== '' && part !== '.') parts.push(part)
    }
    return parts
  }
  const folder = partsOf(cwd)
  const file = partsOf(isAbsolute ? path : `${cwd}/${path}`)
  return folder.every((part, index) => part === file[index]) ? file.slice(folder.length).join(separator) : path
}

export function claudeCall({ name, input }: ClaudeCall, cwd: string): CallFacts {
  const text = (key: string) => stringAt(input, key)
  const optionalText = (value: string | undefined) => (value ? { content: [shownText(value)] } : {})
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return {
        title: text('command') || 'Terminal',
        kind: 'execute',
        ...optionalText(text('description') ?? text('command_description')),
      }
    case 'Read': {
      const path = text('file_path')
      const offset = numberAt(input, 'offset')
      const limit = numberAt(input, 'limit') ?? 0
      const from = offset ?? 1
      const range = limit > 0 ? ` (${from} - ${from + limit - 1})` : offset ? ` (from line ${offset})` : ''
      return { title: `Read ${path ? displayPath(path, cwd) : 'File'}${range}`, kind: 'read' }
    }
    case 'Write': {
      const path = text('file_path')
      const newText = text('content')
      if (!path || newText === undefined) return unknownForm('Write')
      return {
        title: `Write ${displayPath(path, cwd)}`,
        kind: 'edit',
        content: [{ type: 'diff', path, oldText: null, newText }],
      }
    }
    case 'Edit': {
      const path = text('file_path')
      if (!path) return unknownForm('Edit')
      const oldText = text('old_string') || null
      const newText = text('new_string') ?? ''
      return {
        title: `Edit ${displayPath(path, cwd)}`,
        kind: 'edit',
        ...(oldText || newText ? { content: [{ type: 'diff', path, oldText, newText }] } : {}),
      }
    }
    case 'Glob':
      return {
        title: ['Find', ...[text('path'), text('pattern')].filter(Boolean).map((part) => `\`${part}\``)].join(' '),
        kind: 'search',
      }
    case 'Grep':
      return { title: grepTitle(input), kind: 'search' }
    case 'WebFetch': {
      const url = text('url')
      const offset = numberAt(input, 'offset')
      return {
        title: url ? `Fetch ${url}${offset ? ` (from char ${offset})` : ''}` : 'Fetch',
        kind: 'fetch',
        ...optionalText(text('prompt')),
      }
    }
    case 'WebSearch': {
      const query = text('query')
      return { title: query ? `Search "${query}"` : 'Web search', kind: 'fetch' }
    }
    case 'Agent':
    case 'Task': {
      const effort = text('subagent_type') === 'fork' ? undefined : text('effort')
      const prompt = text('prompt')
      return {
        title: `${text('description') || 'Task'}${effort ? ` (${effort} effort)` : ''}`,
        kind: 'think',
        ...(prompt === undefined ? {} : { content: [shownText(prompt)] }),
      }
    }
    case 'EnterPlanMode':
      return { title: 'EnterPlanMode', kind: 'switch_mode' }
    case 'ExitPlanMode':
      return { title: 'Approve Plan', kind: 'switch_mode', ...optionalText(text('plan')) }
    case 'AskUserQuestion': {
      const questions = recordsAt(input, 'questions').map((each) => stringAt(each, 'question') ?? unknownForm('question'))
      return {
        title: (questions.length === 1 && questions[0]) || 'Asking for your input',
        kind: 'other',
        ...(questions.length > 0 ? { content: questions.map(shownText) } : {}),
      }
    }
    case 'Skill': {
      const skill = text('skill')
      return { title: skill ? `Load skill: ${skill}` : 'Load skill', kind: 'other' }
    }
    case '':
    case 'Other':
    case 'ReportFindings':
      return unknownForm(name)
    default: {
      const mcp = /^mcp__((?:(?!__)[^])+)__([^]+)$/u.exec(name)
      return { title: mcp ? `${mcp[1]}: ${mcp[2]}` : name, kind: 'other' }
    }
  }
}

function grepTitle(input: JsonRecord): string {
  const parts = ['grep']
  for (const flag of ['-i', '-n']) if (input[flag]) parts.push(flag)
  for (const flag of ['-A', '-B', '-C']) {
    const lines = numberAt(input, flag)
    if (lines !== undefined) parts.push(`${flag} ${lines}`)
  }
  const isOn = (flag: string) => input[flag] === true || input[flag] === 'true'
  const mode = stringAt(input, 'output_mode') ?? (isOn('-l') ? 'files_with_matches' : isOn('-c') ? 'count' : '')
  if (mode === 'files_with_matches') parts.push('-l')
  if (mode === 'count') parts.push('-c')
  const limit = numberAt(input, 'head_limit')
  if (limit !== undefined) parts.push(`| head -${limit}`)
  const glob = stringAt(input, 'glob')
  if (glob) parts.push(`--include="${glob}"`)
  const type = stringAt(input, 'type')
  if (type) parts.push(`--type=${type}`)
  if (input['multiline']) parts.push('-P')
  const pattern = stringAt(input, 'pattern')
  if (pattern) parts.push(`"${pattern}"`)
  const path = stringAt(input, 'path') ?? stringAt(input, 'file_path')
  if (path) parts.push(path)
  return parts.join(' ')
}

/** The parts of a `tool_result`. */
export function resultParts(result: JsonRecord): JsonRecord[] {
  const content = result['content']
  if (content === undefined || content === null || content === '') return []
  return typeof content === 'string' ? [{ type: 'text', text: content }] : recordsAt(result, 'content')
}

function textOf(part: JsonRecord): string {
  return stringAt(part, 'text') ?? unknownForm('text')
}

function shownPart(part: JsonRecord, wrap: (text: string) => string): ToolCallContent {
  switch (part['type']) {
    case 'text':
      return shownText(wrap(textOf(part)))
    case 'tool_reference':
      return shownText(wrap(`Tool: ${stringAt(part, 'tool_name') ?? unknownForm('tool_reference')}`))
    case 'image': {
      const source = recordAt(part, 'source')
      const data = stringAt(source, 'data')
      const mimeType = stringAt(source, 'media_type')
      if (source['type'] !== 'base64' || data === undefined || mimeType === undefined) return unknownForm('image')
      return shown({ type: 'image', data, mimeType })
    }
    case 'document':
      return shownText(wrap(documentText(part)))
    default:
      return unknownForm(String(part['type']))
  }
}

function documentText(part: JsonRecord): string {
  const source = recordAt(part, 'source')
  const data = stringAt(source, 'data')
  if (source['type'] !== 'base64' || data === undefined) return unknownForm('document')
  const title = stringAt(part, 'title')
  const bytes = Math.floor((data.length * 3) / 4)
  const size =
    bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `[document${title ? ` "${title}"` : ''}: ${stringAt(source, 'media_type') ?? unknownForm('document')}, ${size}]`
}

/** What the result of `call` changes on it. */
export function claudeResult(call: ClaudeCall, result: JsonRecord): { title?: string; content?: ToolCallContent[] } {
  const parts = resultParts(result)
  const show = (wrap: (text: string) => string) =>
    parts.length > 0 ? { content: parts.map((part) => shownPart(part, wrap)) } : {}
  const asIs = (text: string) => text
  if (result['is_error'] === true && parts.length > 0) return show((text) => fenced(text))
  switch (call.name) {
    case 'Bash':
    case 'PowerShell': {
      if (parts.some((part) => part['type'] !== 'text')) return show(asIs)
      const output = parts.map(textOf).join('\n')
      return output.trim() ? { content: [shownText(fenced(output.trimEnd(), 'console'))] } : {}
    }
    case 'Read':
      if (parts.length === 0) return {}
      return { content: parts.map((part) => shownPart(part, part['type'] === 'text' ? (text) => fenced(text) : asIs)) }
    case 'Edit':
    case 'Write':
    case 'Skill':
      return {}
    case 'ExitPlanMode':
      return { title: 'Exited Plan Mode' }
    case 'Agent':
    case 'Task':
      return typeof result['content'] === 'string' && agentReport(result['content']) === '' ? {} : show(agentReport)
    default:
      return show(asIs)
  }
}

/** Around the report of a subagent: what the model is told of it, and that the agent stopped early. */
const HAND_BACK = /(?:^|\n)\[Subagent hand-back\] [^\n]* The report follows:\n/u
const STOPPED_EARLY = /^(?: {2})?NOTE: this agent stopped at its \d+-turn limit before finishing\./u
const STOPPED_LABEL = '[Agent stopped at its turn limit — the output below is partial]'

/** The report of a subagent, without what the model is told around it. */
function agentReport(text: string): string {
  const report = withoutFrame(withoutTrailer(text))
  if (!STOPPED_EARLY.test(report)) return report
  const end = report.indexOf('\n\n')
  const said = end < 0 ? '' : report.slice(end + 2).trimStart()
  return said ? `${STOPPED_LABEL}\n\n${said}` : STOPPED_LABEL
}

function withoutFrame(text: string): string {
  const frame = HAND_BACK.exec(text)
  if (!frame) return text
  const outdented = (part: string) => part.replace(/^ {2}/gmu, '')
  const notes = outdented(text.slice(0, frame.index)).trimEnd()
  const report = outdented(text.slice(frame.index + frame[0].length))
  return notes ? `${notes}\n\n${report}` : report
}

/** Without the lines about its run after it. */
function withoutTrailer(text: string): string {
  let report = text
  const body = report.trimEnd()
  if (body.endsWith('</usage>')) {
    const start = body.lastIndexOf('<usage>')
    if (start >= 0) report = body.slice(0, start).replace(/\n$/u, '')
  }
  const lines = report.trimEnd().split('\n')
  if (!/^agentId: [\w-]+ \([^)]*\)$/u.test(lines[lines.length - 1])) return report
  return lines.slice(0, -1).join('\n')
}
