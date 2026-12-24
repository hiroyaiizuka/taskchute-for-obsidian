// 実行ごとに変わる値を、記録と更新の両方で同じ物に置き換える。
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g
const ISO = /\b20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g
const BASE = Date.UTC(2026, 0, 1)

/** 記録の文字列の一覧から、置き換えの関数を作る。`paths` は [元, 先]。 */
export function normaliser(texts, paths) {
  const ids = new Map()
  const times = new Set()
  const idOf = (id) => {
    if (!ids.has(id)) ids.set(id, `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`)
    return ids.get(id)
  }
  for (const text of texts) {
    for (const [id] of text.matchAll(UUID)) idOf(id)
    for (const [t] of text.matchAll(ISO)) times.add(t)
  }
  const sorted = [...times].sort((a, b) => Date.parse(a) - Date.parse(b))
  const order = new Map(sorted.map((t, i) => [t, new Date(BASE + i * 1000).toISOString()]))
  const places = [...paths].sort((a, b) => b[0].length - a[0].length)
  return (text) => {
    let out = text
    for (const [from, to] of places) out = out.replaceAll(from, to)
    return out
      .replace(UUID, idOf)
      .replace(ISO, (t) => order.get(t) ?? new Date(BASE).toISOString())
      .replace(/("[\w-]*(?:_at|At|timestamp)(?:_ms|Ms)?":)\d{13}\b/g, (_, key) => `${key}${BASE}`)
      .replace(/("[\w-]*(?:_at|At|timestamp)":)\d{10}\b/g, (_, key) => `${key}${BASE / 1000}`)
      .replace(/("duration":)\{"secs":\d+,"nanos":\d+\}/g, (_, key) => `${key}{"secs":0,"nanos":1000000}`)
      .replace(/("\w*(?:duration|elapsed|time_to_first_token)\w*":)\d+(?:\.\d+)?/gi, (_, key) => `${key}1`)
      .replace(/Wall time:? [\d.]+ seconds/g, 'Wall time 0.1 seconds')
      .replace(/Chunk ID: [0-9a-f]+/g, 'Chunk ID: 000000')
      .replace(/snapshot-(bash|zsh)-[\w-]+\.sh/g, (_, shell) => `snapshot-${shell}.sh`)
  }
}
