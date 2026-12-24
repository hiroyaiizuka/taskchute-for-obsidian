// 架空の会話の台本。使用者の発言（key）ごとに、にせの API が返す段（steps）を並べる。
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function crc(buffer) { let c = ~0; for (const b of buffer) { c ^= b; for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
/** 小さい縞の PNG。 */
export function stripes(size, colour) {
  const raw = Buffer.concat(Array.from({ length: size }, (_, y) => Buffer.concat([Buffer.from([0]), ...Array.from({ length: size }, (_, x) => Buffer.from((x + y) % 16 < 8 ? colour : [250, 245, 235]))])))
  const part = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(8 + body.length); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 4 + body.length); return out }
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', zlib.deflateSync(raw)), part('IEND', Buffer.alloc(0))])
}

const MENU = '# 品書き\n\n| 品 | 値段 |\n|---|---|\n| 深煎り | 480円 |\n| 浅煎り | 500円 |\n| 焼き菓子 | 260円 |\n'
const beans = ['深煎り', '浅煎り', '中煎り', '水出し', '焼き菓子', '季節の一杯']
export function notesOf(index, bytes) {
  let text = `# 仕入れの記録 ${index}\n\n`
  for (let i = 0; Buffer.byteLength(text) < bytes; i += 1) text += `- ${String(i).padStart(3, '0')} ${beans[(i + index) % beans.length]}を ${((i * 7 + index * 13) % 40) + 1} 袋。担当は架空の店員${(i * 3 + index) % 9}。棚は ${String.fromCharCode(65 + ((i + index) % 6))}-${i % 20}。\n`
  return text
}
const answerOf = (index) => `第${index}回の記録を見ました。\n\n## 分かった事\n\n${Array.from({ length: 12 }, (_, i) => `${i + 1}. ${beans[(i + index) % beans.length]}は、棚の ${i + 1} 段目で数が合いました。**差は ${(i * index) % 5} 袋**です。`).join('\n')}\n\n| 品 | 数 |\n|---|---|\n${beans.map((b, i) => `| ${b} | ${(index * (i + 3)) % 50} |`).join('\n')}\n\n次は \`notes/log-${String((index + 1) % 20).padStart(2, '0')}.txt\` を見ます。`

/** 作業フォルダに置く物。 */
export function writeVault(vault) {
  fs.mkdirSync(path.join(vault, 'notes'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'menu.md'), MENU)
  fs.writeFileSync(path.join(vault, 'notes/plan.md'), '# 冬の計画\n\n- 温かい品を足す\n- 看板を直す\n')
  fs.writeFileSync(path.join(vault, 'sign.png'), stripes(48, [120, 70, 40]))
  for (let i = 0; i < 20; i += 1) fs.writeFileSync(path.join(vault, `notes/log-${String(i).padStart(2, '0')}.txt`), notesOf(i, 9000))
}

/** host ごとの道具の呼び方。 */
function toolsOf(host, vault) {
  const at = (p) => path.join(vault, p)
  if (host === 'claude') {
    const use = (name, input) => ({ name, input })
    return {
      read: (p) => use('Read', { file_path: at(p) }),
      write: (p, content) => use('Write', { file_path: at(p), content }),
      edit: (p, a, b) => use('Edit', { file_path: at(p), old_string: a, new_string: b }),
      shell: (command, description) => use('Bash', { command, description }),
      search: (word) => ({ names }) => ({ tools: [names.has('Grep') ? use('Grep', { pattern: word, path: vault, output_mode: 'content' }) : use('Bash', { command: `grep -rn ${word} --include='*.md' .`, description: '品書きを探す' })] }),
      image: (p) => use('Read', { file_path: at(p) }),
      use,
    }
  }
  const call = (kind, input) => ({ kind, input })
  return {
    read: (p) => call('shell', { cmd: `cat ${p}` }),
    write: (p, content) => call('patch', `*** Begin Patch\n*** Add File: ${p}\n${content.trimEnd().split('\n').map((l) => `+${l}`).join('\n')}\n*** End Patch`),
    edit: (p, a, b) => call('patch', `*** Begin Patch\n*** Update File: ${p}\n@@\n-${a}\n+${b}\n*** End Patch`),
    shell: (command) => call('shell', { cmd: command }),
    search: (word) => () => ({ tools: [call('shell', { cmd: `grep -rn ${word} --include='*.md' .` })] }),
    image: (p) => call('image', { path: at(p) }),
    call,
  }
}

const text = (t) => ({ type: 'text', text: t })
const simple = (key, ...steps) => ({ key, prompt: [text(key)], steps })

function planSteps(host, t) {
  const plan = (a, b, c) => ({ plan: [{ step: '値段を確かめる', status: a }, { step: '看板を直す', status: b }, { step: '冬の品を足す', status: c }] })
  if (host === 'codex') return [
    { say: '順番を決めます。', tools: [t.call('plan', plan('in_progress', 'pending', 'pending'))] },
    { tools: [t.call('plan', plan('completed', 'in_progress', 'pending'))] },
    { say: '1つ目が終わり、2つ目に入りました。' },
  ]
  const todos = (a, b, c) => ({ todos: plan(a, b, c).plan.map(({ step, status }) => ({ content: step, status, activeForm: `${step}途中` })) })
  return [
    { say: '順番を決めます。', tools: [t.use('ToolSearch', { query: 'select:TodoWrite,TaskCreate,TaskUpdate', max_results: 5 })] },
    ({ names }) => ({ tools: names.has('TaskCreate') || !names.has('TodoWrite') ? ['値段を確かめる', '看板を直す', '冬の品を足す'].map((s) => t.use('TaskCreate', { subject: s, description: `${s}。`, activeForm: `${s}途中` })) : [t.use('TodoWrite', todos('in_progress', 'pending', 'pending'))] }),
    ({ names }) => ({ tools: names.has('TaskUpdate') || !names.has('TodoWrite') ? [t.use('TaskUpdate', { taskId: '1', status: 'completed' }), t.use('TaskUpdate', { taskId: '2', status: 'in_progress' })] : [t.use('TodoWrite', todos('completed', 'in_progress', 'pending'))] }),
    { say: '1つ目が終わり、2つ目に入りました。' },
  ]
}

export function conversationsOf(host, vault) {
  const t = toolsOf(host, vault)
  const image = { type: 'image', mimeType: 'image/png', data: stripes(24, [40, 90, 120]).toString('base64') }
  const longText = `品書きを直す前に、決まりを書きます。\n\n1. 値段は税込みで書く\n2. 品の名前は短く\n3. 順番は変えない\n\n\`\`\`md\n${MENU}\`\`\`\n\n${'架空の店の話なので、数字は仮の物です。'.repeat(12)}\n\nこの決まりで進めてください。`
  const short = (n) => ({
    name: `short-${n}`,
    scenes: [
      simple(`短い会話${n}の1つ目です。品書きには何がありますか。`, { tools: [t.read('menu.md')] }, { say: `深煎り、浅煎り、焼き菓子の3つです（会話${n}）。` }),
      simple(`短い会話${n}の2つ目です。いちばん安い物はどれですか。`, { say: '**焼き菓子**が 260円で、いちばん安いです。' }),
      simple(`短い会話${n}の3つ目です。ありがとう。`, { say: `どういたしまして（会話${n}の終わり）。` }),
    ],
  })
  const wait = (marker) => `echo 始めた > ${marker}; sleep 90; echo 終えた`
  const stopped = (name, stop) => {
    const marker = path.join(vault, `${name}.txt`)
    return {
      name,
      scenes: [
        simple(`${name}の1つ目です。おはよう。`, { say: 'おはようございます。' }),
        stop === 'reply'
          ? { ...simple(`${name}の2つ目です。長い話をしてください。`, { say: '昔々、架空の港に、小さな珈琲の店がありました。店の主は、', stall: true }), stop }
          : { ...simple(`${name}の2つ目です。長い仕事をしてください。`, { say: '始めます。', tools: [t.shell(wait(path.basename(marker)), '長い仕事')] }, { say: '終わりました。' }), stop, marker },
        ...(stop === 'kill' ? [] : [simple(`${name}の3つ目です。止めました。続きは要りません。`, { say: '分かりました。ここまでにします。' })]),
      ],
    }
  }
  const rich = {
    name: 'rich', env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' }, // 計画の道具は、この版では頼まないと出ない
    scenes: [
      { key: '品書きを直す前に、決まりを書きます。', prompt: [text(longText), text('\n\n<taskchute-context>\nこれは使用者に見せない伝言です。\n</taskchute-context>')], steps: [{ think: '決まりは3つ。まず品書きを読む。', say: '分かりました。決まりどおりに進めます。' }] },
      { key: '計画の書類を添えます。', prompt: [text('計画の書類を添えます。読んでください。'), { type: 'resource', resource: { uri: `file://${path.join(vault, 'notes/plan.md')}`, text: '# 冬の計画\n\n- 温かい品を足す\n- 看板を直す\n', mimeType: 'text/markdown' } }], steps: [{ tools: [t.read('menu.md')] }, { say: '計画と品書きを読みました。' }] },
      simple('冬の品書きを新しく書いてください。', { think: '新しいファイルにする。', tools: [t.write('winter.md', '# 冬の品書き\n\n- 生姜の紅茶 520円\n- 焼きりんご 430円\n')] }, { say: '`winter.md` を書きました。' }),
      simple('深煎りを500円に直してください。', { tools: [t.read('menu.md')] }, { tools: [t.edit('menu.md', '| 深煎り | 480円 |', '| 深煎り | 500円 |')] }, { say: '深煎りを 500円にしました。' }),
      simple('品書きの行の数を数えてください。', { say: '数えます。', tools: [t.shell('wc -l menu.md winter.md && ls notes | head -3', '行を数える')] }, { say: '数えました。' }),
      simple('焼きの付く品を探してください。', t.search('焼き'), { say: '2つ見つかりました。' }),
      simple('これからの順番を決めてください。', ...planSteps(host, t)),
      simple('春の品書きも見てください。', { tools: [t.read('spring.md')] }, { tools: [t.shell('echo だめでした >&2; exit 3', '必ず失敗する')] }, { say: '春の品書きは、まだありません。' }),
      { key: 'この絵を看板にしたいです。', prompt: [text('この絵を看板にしたいです。どう見えますか。'), image], steps: [{ say: '斜めの縞に見えます。' }] },
      simple('今の看板の絵も見てください。', { tools: [t.image('sign.png')] }, { say: '茶色の縞です。' }),
      simple('2つの記録を一度に見てください。', host === 'claude' ? { say: '一度に見ます。', tools: [t.shell('head -2 notes/log-01.txt', '1つ目'), t.shell('head -2 notes/log-02.txt', '2つ目')] } : { say: '一度に見ます。', tools: [t.call('shells', [{ cmd: 'head -2 notes/log-01.txt' }, { cmd: 'head -2 notes/log-02.txt' }])] }, { think: '2つとも読めた。', say: '2つとも読めました。[品書き](menu.md) も見てください。' }),
      ...(host === 'codex' ? [simple('外の相場も調べてください。', { search: '架空の珈琲 相場', say: '相場を調べました。' })] : []),
      simple('ここまでをまとめてください。', { say: '## まとめ\n\n- 冬の品書きを書いた\n- 深煎りは 500円\n\n```sh\ncat winter.md\n```\n\n以上です。' }),
    ],
  }
  const compacted = {
    name: 'compacted',
    scenes: [
      simple('圧縮の前の1つ目です。品書きを読んでください。', { tools: [t.read('menu.md')] }, { say: '読みました（圧縮の前）。' }),
      simple('圧縮の前の2つ目です。値段は税込みですか。', { say: 'はい、税込みです（圧縮の前）。' }),
      { key: '/compact', prompt: [text('/compact')], steps: [{ say: '圧縮しました。' }] },
      simple('圧縮の後の1つ目です。続けられますか。', { say: 'はい、続けられます（圧縮の後）。' }),
    ],
  }
  const helper = '架空の店の値段を調べる係です。menu.md を読んで、答えてください。'
  const subagent = {
    name: 'subagent',
    scenes: [
      simple('調べる係に頼んで、値段を聞いてください。',
        host === 'claude'
          ? { say: '係に頼みます。', tools: [t.use('Agent', { description: '値段を調べる', prompt: helper, subagent_type: 'general-purpose', run_in_background: false })] }
          : { say: '係に頼みます。', tools: [t.call('js', `const names = Object.keys(tools); const spawn = names.find((n) => /spawn_agent$/.test(n)); if (!spawn) { text("係を呼ぶ道具が無い: " + names.join(",")) } else { let a; for (const input of [${JSON.stringify({ message: helper, task_name: 'price_helper' })}, ${JSON.stringify({ message: helper })}]) { try { a = await tools[spawn](input); break } catch (e) { text(spawn + ': ' + String(e)) } } text(JSON.stringify(a)); const wait = names.find((n) => /(wait_agent|wait)$/.test(n)); if (wait) text(JSON.stringify(await tools[wait]({ timeout_ms: 20000 }))) }`)] },
        { say: '係によると、焼き菓子は 260円です。' }),
    ],
    extra: [{ key: helper, steps: [{ think: '品書きを読む。', tools: [t.read('menu.md')] }, { say: '係の答え: 焼き菓子は 260円です。' }] }],
  }
  const long = {
    name: 'long', isLong: true, minTurns: 210, minBytes: 5.3 * 1024 * 1024, limitMs: 7 * 60000, env: { DISABLE_AUTO_COMPACT: '1' },
    scenes: Array.from({ length: 420 }, (_, i) => simple(`長い会話の第${String(i + 1).padStart(3, '0')}回です。記録を見てください。`, { ...(i % 3 === 0 ? { think: `第${i + 1}回の記録を開く。` } : {}), tools: [t.shell(`cat notes/log-${String(i % 20).padStart(2, '0')}.txt`, '記録を見る')] }, { say: answerOf(i + 1) })),
  }
  const all = [1, 2, 3, 4, 5].map(short).concat([rich, stopped('stopped-reply', 'reply'), stopped('stopped-tool', 'tool'), stopped('killed-tool', 'kill'), compacted, subagent, long])
  let index = 0
  const scripts = all.flatMap((c) => [...c.scenes, ...(c.extra ?? [])]).map((s) => { index += 1; s.index = index; return s })
  return { conversations: all, scripts }
}
