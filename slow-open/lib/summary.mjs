// 計測の結果を、読める表にする。
const numbers = (list) => list.filter((n) => typeof n === 'number').sort((a, b) => a - b)
export function median(list) {
  const s = numbers(list)
  if (s.length === 0) return null
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
/** 中央値（最小〜最大） */
export function spread(list) {
  const s = numbers(list)
  return s.length === 0 ? '–' : `${Math.round(median(s))}（${Math.round(s[0])}〜${Math.round(s[s.length - 1])}）`
}
const FIELDS = [
  ['起動', 'boot'], ['initialize', 'initialize'], ['auth/status', 'authStatus'], ['session/load の応答', 'load'],
  ['製品の組み立て', 'apply'], ['合計', 'total'], ['最初の更新が届いた時', 'firstUpdate'], ['最後の更新が届いた時', 'lastUpdate'],
]
const row = (label, list) => `| ${label} | ${list.length} | ${FIELDS.map(([, k]) => spread(list.map((r) => r[k]))).join(' | ')} |`
const megabytes = (processes) => Math.round((processes ?? []).reduce((s, p) => s + p.rssKb, 0) / 1024)

export function summaryOf({ title, machine, main, others, slow, baselines, checks, recorded, hosts, notes }) {
  const ok = (set) => (set?.results ?? []).filter((r) => !r.failed)
  const opens = (pick) => ok(main).filter((r) => r.step.kind === 'open' && pick(r.step))
  const of = (kind) => ok(others).filter((r) => r.step.kind === kind)
  const both = ['short-1', 'long'].filter((name) => opens((s) => s.name === name).length > 0)
  const warm = (name) => opens((s) => s.name === name && !s.cold && !s.warmup && !s.plain)
  const one = of('oneProcess')[0]
  const loads = (one?.loads ?? []).filter((l) => !l.failed)
  const reads = of('sessionRead')
  const warmReads = (reads.find((r) => r.step.warm)?.reads ?? []).filter((l) => !l.failed && l.round > 0)
  const coldReads = reads.filter((r) => !r.step.warm).flatMap((r) => r.reads).filter((l) => !l.failed)
  const isLong = (l) => l.name === 'long'
  const isShort = (l) => l.name !== 'long'
  const all = [main, others, slow].flatMap((set) => set?.results ?? [])
  const failures = all.flatMap((r) => [r.failed, ...(r.loads ?? []).map((l) => l.failed), ...(r.reads ?? []).map((l) => l.failed)].filter(Boolean).map((f) => `${r.step.kind}: ${String(f).slice(0, 300).replaceAll('\n', ' ')}`))
  const different = (list) => list.filter((r) => r.check && !r.check.same).length
  const cpu = (list, role) => spread(list.map((r) => r.processes.filter((p) => p.role === role).reduce((s, p) => s + (p.cpuMs ?? 0), 0)))
  return [
    `# 過去の会話を開く時間: ${title}`, '', `${machine}。ms は 中央値（最小〜最大）。`, '',
    `| 条件 | 回 | ${FIELDS.map(([l]) => l).join(' | ')} |`, `|---|---|${FIELDS.map(() => '---').join('|')}|`,
    ...both.flatMap((name) => [row(`${name} 冷えた1回目`, opens((s) => s.name === name && s.cold)), row(`${name} 2回目から`, warm(name))]),
    row('short-1 起動を分ける一言なし', opens((s) => s.plain)),
    row('short-1 外と API を1.5秒遅らせた', ok(slow)), '',
    '| 形 | 回 | ms |', '|---|---|---|',
    `| 5つ切り替え（見えてから次）: 5つ目が見えるまで | ${of('switchWait').length} | ${spread(of('switchWait').map((r) => r.total))} |`,
    `| 同じ: 1つあたり | ${of('switchWait').length * 5} | ${spread(of('switchWait').flatMap((r) => r.each))} |`,
    `| 5つ切り替え（300ms ごとに押す）: 最後に押してから | ${of('switchFast').length} | ${spread(of('switchFast').map((r) => r.fromLastClick))} |`,
    `| C 起こしたまま session/load: 短い | ${loads.filter(isShort).length} | ${spread(loads.filter(isShort).map((l) => l.ms))} |`,
    `| C 起こしたまま session/load: 長い | ${loads.filter(isLong).length} | ${spread(loads.filter(isLong).map((l) => l.ms))} |`,
    `| C の、最後の更新が届いた時: 短い | ${loads.filter(isShort).length} | ${spread(loads.filter(isShort).map((l) => l.lastUpdate))} |`,
    `| C の、最後の更新が届いた時: 長い | ${loads.filter(isLong).length} | ${spread(loads.filter(isLong).map((l) => l.lastUpdate))} |`,
    `| 足し 起こしたまま _session/read: 短い | ${warmReads.filter(isShort).length} | ${spread(warmReads.filter(isShort).map((l) => l.ms))} |`,
    `| 足し 起こしたまま _session/read: 長い | ${warmReads.filter(isLong).length} | ${spread(warmReads.filter(isLong).map((l) => l.ms))} |`,
    ...both.map((name) => { const list = coldReads.filter((l) => l.name === name); return `| 足し 起こす所から _session/read: ${name} | ${list.length} | ${spread(list.map((l) => l.sinceSpawn))} |` }),
    ...ok(main).filter((r) => r.step.kind === 'readFile').flatMap((r) => [
      `| A の下限 ${r.step.name}: 全部（${r.bytes} バイト ${r.lines} 行） | ${r.whole.length} | ${spread(r.whole)} |`,
      `| A の下限 ${r.step.name}: 最後の 256KB（${r.tailLines} 行） | ${r.tail.length} | ${spread(r.tail)} |`,
    ]),
    ...Object.entries(baselines).map(([k, v]) => `| 物差し ${k} | ${v.length} | ${spread(v)} |`), '',
    ...both.map((name) => { const [r] = warm(name); return `- ${name}: 更新 ${r?.updates} 件 ${r?.updateBytes} バイト → 項目 ${r?.items}。CPU ms アダプター ${cpu(warm(name), 'adapter')}、CLI ${cpu(warm(name), 'cli')}。開いている間の要求 ${JSON.stringify(r?.requests ?? {})}` }),
    `- C のメモリ（全プロセスの RSS）: 最初 ${megabytes(one?.memory[0])} MB、最後 ${megabytes(one?.memory[1])} MB`,
    `- 外への要求（proxy で断った）の全部: ${JSON.stringify(hosts)}`,
    `- 同時に動いたアダプターの最大: ${Math.max(main?.mostAlive ?? 0, others?.mostAlive ?? 0)}`,
    `- 送り直しが、最初に開いた時と違った回: 毎回起こす ${different(opens(() => true))}、C ${different(loads)}、_session/read ${different([...warmReads, ...coldReads])}`,
    `- 失敗した回: ${failures.length}`, ...failures.slice(0, 10).map((f) => `  - ${f}`), '',
    '## 録った会話', '', '| 会話 | 往復 | バイト | ふつうに終わらなかった所 | 失敗 |', '|---|---|---|---|---|',
    ...recorded.map((r) => `| ${r.name} | ${r.turns ?? '–'} | ${r.bytes ?? 0} | ${r.made ? '写しに枝を足した' : (r.scenes ?? []).filter((s) => s.end !== 'end:end_turn').map((s) => `${String(s.key).slice(0, 16)}: ${s.end}`).join('、').replaceAll('|', ' ').replaceAll('\n', ' ').slice(0, 300)} | ${String(r.failed ?? '').replaceAll('|', ' ').replaceAll('\n', ' ').slice(0, 200)} |`), '',
    '## 正解のデータ', '', '| 会話 | 記録のバイト | ファイル | 更新 | 項目 | 更新から同じ項目が作れる | 消し残し |', '|---|---|---|---|---|---|---|',
    ...Object.entries(checks).map(([n, c]) => `| ${n} | ${c.recordBytes ?? '–'} | ${c.files ?? '–'} | ${c.failed ?? JSON.stringify(c.updates)} | ${c.items ?? '–'} | ${c.rebuildsSameItems ?? '–'} | ${c.leftOver ?? '–'} |`), '',
    ...notes.map((n) => `- ${n}`), '',
  ].join('\n')
}
