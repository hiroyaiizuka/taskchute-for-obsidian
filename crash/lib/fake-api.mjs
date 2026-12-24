// 127.0.0.1 だけで待つ、にせの API。Anthropic の Messages と OpenAI の Responses を真似る。
// 道具を1回だけ頼み、道具の結果が来たら文だけ返す。
import http from 'node:http'
import zlib from 'node:zlib'

const event = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)

function anthropic(res, body, command) {
  const names = (body.tools ?? []).map((t) => t.name)
  const seen = JSON.stringify(body.messages ?? [])
  const wantsTool = names.includes('Bash') && seen.includes('RUN_TOOL') && !seen.includes('"tool_result"')
  const id = `msg_probe_${Date.now()}`
  if (body.stream !== true) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }))
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  event(res, 'message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
  if (wantsTool) {
    event(res, 'content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_probe_1', name: 'Bash', input: {} } })
    event(res, 'content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'probe' }) } })
  } else {
    event(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    event(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } })
  }
  event(res, 'content_block_stop', { index: 0 })
  event(res, 'message_delta', { delta: { stop_reason: wantsTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
  event(res, 'message_stop', {})
  res.end()
  return wantsTool ? 'Bash' : 'text'
}

const flatten = (tools) => (tools ?? []).flatMap((t) => (Array.isArray(t.tools) ? flatten(t.tools) : [t]))

function openai(res, body, command, askFirst) {
  const tools = flatten(body.tools)
  const has = (name) => tools.some((t) => t.name === name)
  const seen = JSON.stringify(body.input ?? [])
  const done = /"type":"(function_call_output|custom_tool_call_output)"/.test(seen)
  const escalate = askFirst ? { sandbox_permissions: 'require_escalated', justification: 'probe' } : {}
  const fn = (name, args) => ({ type: 'function_call', id: 'fc_probe_1', call_id: 'call_probe_1', name, arguments: JSON.stringify({ ...args, ...escalate }) })
  let item = null
  if (seen.includes('RUN_TOOL') && !done) {
    if (has('exec_command')) item = fn('exec_command', { cmd: command, yield_time_ms: 30000 })
    else if (has('shell_command')) item = fn('shell_command', { command, timeout_ms: 120000 })
    else if (has('shell')) item = fn('shell', { command: ['bash', '-lc', command], timeout_ms: 120000 })
    else if (has('exec') || /"name":"exec"/.test(JSON.stringify(body))) item = { type: 'custom_tool_call', id: 'ctc_probe_1', call_id: 'call_probe_1', name: 'exec', input: `const r = await tools.exec_command(${JSON.stringify({ cmd: command, yield_time_ms: 30000, ...escalate })}); text(r.output)` }
  }
  const sent = item?.name ?? 'text'
  item ??= { type: 'message', id: 'msg_probe_1', role: 'assistant', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }
  const id = `resp_probe_${Date.now()}`
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  event(res, 'response.created', { response: { id, object: 'response', status: 'in_progress', output: [] } })
  event(res, 'response.output_item.done', { output_index: 0, item: { ...item, status: 'completed' } })
  event(res, 'response.completed', { response: { id, object: 'response', status: 'completed', output: [], usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } })
  res.end()
  return sent
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

/** 道具に流させる命令は `command`。`log` に、来た要求の種類と、渡された道具の名前を残す。 */
export async function startFakeApi({ command, askFirst, log, keepBody }) {
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const path = req.url.split('?')[0]
      let body = {}
      try {
        let raw = Buffer.concat(chunks)
        if (req.headers['content-encoding'] === 'zstd') raw = zlib.zstdDecompressSync(raw)
        if (req.headers['content-encoding'] === 'gzip') raw = zlib.gunzipSync(raw)
        if (raw.length > 0) body = JSON.parse(raw.toString('utf8'))
      } catch (e) { log.push({ path, unreadable: String(e.message) }) }
      const entry = { method: req.method, path, tools: flatten(body.tools).map((t) => t.name ?? t.type) }
      log.push(entry)
      if (req.method === 'POST' && path.endsWith('/v1/messages')) { keepBody(body); entry.answered = anthropic(res, body, command) } else if (req.method === 'POST' && path.endsWith('/responses')) { keepBody(body); entry.answered = openai(res, body, command, askFirst) } else if (path.endsWith('/count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}') } else { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"type":"not_found_error","message":"probe"}}') }
    })
  })
  return { port: await listen(server), close: () => { server.closeAllConnections(); server.close() } }
}

/** 外へ出ようとした要求を、通さずに、相手の名前だけ数える。 */
export async function startRefusingProxy(hosts) {
  const count = (host) => { const name = String(host).replace(/:\d+$/, ''); hosts[name] = (hosts[name] ?? 0) + 1 }
  const server = http.createServer((req, res) => { let host = req.headers.host; try { host = new URL(req.url).hostname } catch { /* 相対の時は Host を使う */ } count(host); res.writeHead(403); res.end() })
  server.on('connect', (req, socket) => { count(req.url); socket.on('error', () => undefined); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n') })
  return { port: await listen(server), close: () => { server.closeAllConnections(); server.close() } }
}
