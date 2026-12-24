// 127.0.0.1 だけで待つ、にせの API。Anthropic の Messages と OpenAI の Responses を真似る（crash/lib/fake-api.mjs の写しを、場面どおりに答える形に変えた物）。
// 要求の中の、最後の使用者の発言から場面を見つけ、何段目かは、返した道具の番号（_s<場面>_<段>_<何個目>）から数える。
import http from 'node:http'
import zlib from 'node:zlib'

const event = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
const pieces = (text, size = 400) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? []
const SUMMARY = '<analysis>\n架空の会話を振り返った。\n</analysis>\n<summary>\n1. 主な依頼: みなと珈琲の品書きを直す。\n2. 決めた事: 値段は税込みで書く。\n3. 次にする事: 冬の品書きを足す。\n</summary>'
const isCompaction = (text) => /create a detailed summary|CONTEXT CHECKPOINT COMPACTION|detailed summary of (the|our|this) conversation/i.test(text)
const flatten = (tools) => (tools ?? []).flatMap((t) => (Array.isArray(t.tools) ? flatten(t.tools) : [t]))
const usage = { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }

/** 最後の、場面のある使用者の発言と、その後に返した段の数。 */
function place(scenes, turns) {
  let step = 0
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const { texts, ids } = turns[i]
    for (const id of ids) { const m = /_s\d+_(\d+)_\d+$/.exec(id); if (m) step = Math.max(step, Number(m[1]) + 1) }
    for (const text of texts.toReversed()) {
      if (isCompaction(text)) return { compaction: true }
      const scene = scenes.find((s) => text.includes(s.key))
      if (scene) return { scene, step }
    }
  }
  return {}
}
const stepOf = ({ scene, step, compaction }, context) => {
  if (compaction) return { say: SUMMARY }
  if (!scene) return { say: '{"title":"架空の会話"}' }
  const found = scene.steps[step]
  return (typeof found === 'function' ? found(context) : found) ?? { say: 'この先の台本はありません。' }
}

function anthropic(req, res, body, scenes, entry) {
  const names = new Set((body.tools ?? []).map((t) => t.name))
  const turns = (body.messages ?? []).map((m) => {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content
    return { texts: m.role === 'user' ? blocks.filter((b) => b.type === 'text').map((b) => b.text) : [], ids: blocks.filter((b) => b.type === 'tool_use').map((b) => b.id) }
  })
  const found = names.size > 0 || turns.some((t) => t.texts.some(isCompaction)) ? place(scenes, turns) : {}
  const { think, say, tools = [], stall } = stepOf(found, { host: 'claude', names })
  entry.scene = found.compaction ? 'compaction' : found.scene ? `${found.scene.key.slice(0, 24)}#${found.step}` : 'none'
  const mark = found.scene ? `s${found.scene.index}_${found.step}` : `x${entry.n}`
  const id = `msg_${mark}`
  const content = [
    ...(think ? [{ type: 'thinking', thinking: think, signature: 'ZHVtbXk=' }] : []), ...(say ? [{ type: 'text', text: say }] : []),
    ...tools.map((t, i) => ({ type: 'tool_use', id: `toolu_${mark}_${i}`, name: t.name, input: t.input })),
  ]
  const stop = tools.length > 0 ? 'tool_use' : 'end_turn'
  if (body.stream !== true) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage }))
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  event(res, 'message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } })
  content.forEach((block, index) => {
    const start = block.type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' } : block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} }
    event(res, 'content_block_start', { index, content_block: start })
    if (block.type === 'thinking') {
      for (const p of pieces(block.thinking)) event(res, 'content_block_delta', { index, delta: { type: 'thinking_delta', thinking: p } })
      event(res, 'content_block_delta', { index, delta: { type: 'signature_delta', signature: block.signature } })
    } else if (block.type === 'text') for (const p of pieces(block.text)) event(res, 'content_block_delta', { index, delta: { type: 'text_delta', text: p } })
    else event(res, 'content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
    if (!stall) event(res, 'content_block_stop', { index })
  })
  if (stall) return undefined // 途中で止まった返事。相手が切るまで、つないだまま。
  event(res, 'message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } })
  event(res, 'message_stop', {})
  return res.end()
}

/** 道具は `tools` か、入力の中の知らせに入って来る。 */
const codexTools = (body) => flatten([...(body.tools ?? []), ...(Array.isArray(body.input) ? body.input.flatMap((i) => (Array.isArray(i.tools) ? i.tools : [])) : [])])
/** Codex の道具。`exec`（コードを書いて道具を呼ぶ形）と、道具を直接呼ぶ形の両方。 */
function codexCall(t, offers, id) {
  const direct = { shell: 'exec_command', patch: 'apply_patch', plan: 'update_plan', image: 'view_image' }[t.kind]
  if (direct && offers(direct) && t.kind !== 'patch') return { type: 'function_call', id: `fc_${id}`, call_id: `call_${id}`, name: direct, arguments: JSON.stringify(t.input) }
  const js = t.kind === 'shell' ? `const r = await tools.exec_command(${JSON.stringify({ yield_time_ms: 30000, ...t.input })}); text(r.output)`
    : t.kind === 'shells' ? `const rs = await Promise.all(${JSON.stringify(t.input)}.map((i) => tools.exec_command({ yield_time_ms: 30000, ...i }))); for (const r of rs) text(r.output)`
      : t.kind === 'patch' ? `const r = await tools.apply_patch(${JSON.stringify(t.input)}); text(typeof r === "string" ? r : JSON.stringify(r))`
        : t.kind === 'plan' ? `await tools.update_plan(${JSON.stringify(t.input)}); text("ok")`
          : t.kind === 'image' ? `const r = await tools.view_image(${JSON.stringify(t.input)}); image(r)`
            : t.input
  return { type: 'custom_tool_call', id: `ctc_${id}`, call_id: `call_${id}`, name: 'exec', input: js }
}

function openai(req, res, body, scenes, entry) {
  const tools = codexTools(body)
  const offers = (name) => tools.some((t) => t.name === name)
  const input = typeof body.input === 'string' ? [{ type: 'message', role: 'user', content: [{ text: body.input }] }] : (body.input ?? [])
  const turns = input.map((item) => ({ texts: item.role === 'user' && Array.isArray(item.content) ? item.content.flatMap((c) => (typeof c.text === 'string' ? [c.text] : [])) : [], ids: typeof item.call_id === 'string' && item.type.endsWith('_call') ? [item.call_id] : [] }))
  const found = place(scenes, turns)
  const { think, say, tools: calls = [], search, stall } = stepOf(found, { host: 'codex', offers })
  entry.scene = found.compaction ? 'compaction' : found.scene ? `${found.scene.key.slice(0, 24)}#${found.step}` : 'none'
  const mark = found.scene ? `s${found.scene.index}_${found.step}` : `x${entry.n}`
  const id = `resp_${mark}`
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  event(res, 'response.created', { response: { id, object: 'response', status: 'in_progress', output: [] } })
  let index = 0
  const done = (item) => { event(res, 'response.output_item.added', { output_index: index, item: { ...item, status: 'in_progress' } }); event(res, 'response.output_item.done', { output_index: index, item: { ...item, status: 'completed' } }); index += 1 }
  if (think) done({ type: 'reasoning', id: `rs_${mark}`, summary: [{ type: 'summary_text', text: think }], encrypted_content: null })
  if (search) done({ type: 'web_search_call', id: `ws_${mark}`, action: { type: 'search', query: search } })
  if (say) {
    const item = { type: 'message', id: `msg_${mark}`, role: 'assistant' }
    event(res, 'response.output_item.added', { output_index: index, item: { ...item, status: 'in_progress', content: [] } })
    event(res, 'response.content_part.added', { item_id: item.id, output_index: index, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })
    for (const p of pieces(say)) event(res, 'response.output_text.delta', { item_id: item.id, output_index: index, content_index: 0, delta: p })
    if (stall) return undefined
    event(res, 'response.output_item.done', { output_index: index, item: { ...item, status: 'completed', content: [{ type: 'output_text', text: say, annotations: [] }] } })
    index += 1
  }
  calls.forEach((t, i) => done(codexCall(t, offers, `${mark}_${i}`)))
  event(res, 'response.completed', { response: { id, object: 'response', status: 'completed', output: [], usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 20 } } })
  return res.end()
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** `state.delayMs` の間だけ、答えるのを遅らせる。`state.log` に、来た時刻と種類を残す。中身は残さない。 */
export async function startFakeApi({ scenes, state, keepTools }) {
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      const path = req.url.split('?')[0]
      const entry = { n: state.log.length, at: Date.now(), method: req.method, path }
      state.log.push(entry)
      if (state.delayMs) await sleep(state.delayMs)
      let body = {}
      try {
        let raw = Buffer.concat(chunks)
        if (req.headers['content-encoding'] === 'zstd') raw = zlib.zstdDecompressSync(raw)
        if (req.headers['content-encoding'] === 'gzip') raw = zlib.gunzipSync(raw)
        if (raw.length > 0) body = JSON.parse(raw.toString('utf8'))
      } catch (e) { entry.unreadable = String(e.message) }
      res.on('error', () => undefined)
      const isModel = req.method === 'POST' && (path.endsWith('/v1/messages') || path.endsWith('/responses'))
      if (isModel) keepTools(codexTools(body), entry)
      try {
        if (req.method === 'POST' && path.endsWith('/v1/messages')) anthropic(req, res, body, scenes(), entry)
        else if (req.method === 'POST' && path.endsWith('/responses')) openai(req, res, body, scenes(), entry)
        else if (path.endsWith('/count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}') }
        else { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"type":"not_found_error","message":"probe"}}') }
      } catch (e) { entry.failed = String(e.stack).slice(0, 600); res.destroy() }
    })
  })
  server.requestTimeout = 0
  return { port: await listen(server), close: () => { server.closeAllConnections(); server.close() } }
}

/** 外へ出ようとした要求を、通さずに、相手の名前と時刻だけ残す。 */
export async function startRefusingProxy(state) {
  const count = (host) => state.outside.push({ at: Date.now(), host: String(host).replace(/:\d+$/, '') })
  const server = http.createServer(async (req, res) => { let host = req.headers.host; try { host = new URL(req.url).hostname } catch { /* 相対の時は Host を使う */ } count(host); if (state.delayMs) await sleep(state.delayMs); res.writeHead(403); res.end() })
  server.on('connect', async (req, socket) => { count(req.url); socket.on('error', () => undefined); if (state.delayMs) await sleep(state.delayMs); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n') })
  return { port: await listen(server), close: () => { server.closeAllConnections(); server.close() } }
}
