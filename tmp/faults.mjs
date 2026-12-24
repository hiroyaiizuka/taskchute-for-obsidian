// 使い捨ての測定：製品に故障を1つずつ入れ、既存の単体試験と #428 の再生のどちらが見つけるかを数える。
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { more } from './more.mjs'
const dir = 'src/features/goal/proposal/'
const F = (name, file, from, to = '') => ({ name, file: file.includes('/') ? file : dir + file, from, to })
export const faults = [
  F('01 届ける前に案を消す', 'ProposalInbox.ts', '        previous = text\n', '        previous = text\n        await adapter.remove(path)\n'),
  F('02 保存直前の照合を抜く(プロジェクト)', 'AiProposalApplier.ts', '          deps.checkProjectContent?.(note)\n'),
  F('03 保存直前の照合を抜く(ゴール)', 'AiProposalApplier.ts', '        deps.checkGoalContent?.(note)\n'),
  F('04 反映済みの本文をもう一度書く', 'openWrittenNotes.ts', ' delete update[field]', ' void 0'),
  F('05 作成済みのタスクをもう一度作る', 'openWrittenNotes.ts', 'proposal.tasks.filter((task) => !written.has(taskKey(task)))', 'proposal.tasks'),
  F('06 消す前に案の中身を比べない', 'ProposalInbox.ts', '          if (previous !== text || await adapter.read(path) !== text) return\n'),
  F('07 再読み込みの前後で担当の印を共有しない', 'ProposalInbox.ts', "Symbol.for('taskchute-plus.proposalClaims')", "Symbol('taskchute-plus.proposalClaims')"),
  F('08 失敗した項目を書き残さない', 'proposalRetry.ts', "if (items.size) await adapter.write(file, [...items].map(item => token(item)).join('\\n'))\n        else if", 'if'),
  F('09 整形だけ違う再送を別の案とみなす', 'proposalRetry.ts', 'const sources = [revision, digest(text), ...(resumed ? [digest(previous)] : [])]', 'const sources = [digest(text)]'),
  F('10 反映の記録を書かない(会話)', 'ProposalInbox.ts', '    await adapter.write(path, JSON.stringify(keys))\n', '    await Promise.resolve(keys)\n'),
  F('11 選ばなかった項目が残っていても案を消す', 'UnappliedProposalImporter.ts', 'if (complete && !rewritten && this.available())', 'if (!rewritten && this.available())'),
  F('12 保存中に書き換わった案を消す', 'UnappliedProposalImporter.ts', 'if (complete && !rewritten && this.available())', 'if (complete && this.available())'),
  F('13 選んだ事の印を先に付けない', 'UnappliedProposalImporter.ts', '      await retry.mark()\n', '      await Promise.resolve()\n'),
  F('14 確認が中断しても案を消す', 'src/features/goal/goalSession.ts', '        if (done) await consume()', '        await consume()'),
  F('15 一覧からの反映の記録を書かない', 'UnappliedProposalImporter.ts', '      await adapter.write(this.record, record)\n      if (await adapter.read(this.record) !== record) throw new StaleTargetError(this.record)\n', '      void record\n'),
  F('16 保存が終わる前に担当を手放す', 'src/features/goal/goalSession.ts', 'if (release) void shared.queue.then(release, release)', 'release?.()'),
  F('17 確認を待つ間に作った物を記録しない', 'src/features/goal/goalSession.ts', '              await recordWrites(pending.kept, result)\n            },', '            },'),
  F('18 停止した後もタスクを作り続ける', 'AiProposalApplier.ts', '  for (const task of proposal.tasks) {\n    if (deps.isActive?.() === false) return result\n', '  for (const task of proposal.tasks) {\n'),
  F('19 同じ案を毎回届ける', 'ProposalInbox.ts', '        if (text === previous && !retry) {', '        if (text === previous && !retry && !alive) {'),
  F('20 承認の後に本文を照合しない', 'receiveProposal.ts', '  if (project) await verifyFileSnapshot(vault, project)\n'),
  F('21 失敗した項目を2回目の失敗で忘れる', 'proposalRetry.ts', "...kept.tasks.filter(task => !created.has(creationKey('task', task.name))).map(taskItem),", "...(previous === undefined ? kept.tasks.filter(task => !created.has(creationKey('task', task.name))).map(taskItem) : []),"),
  F('22 記録を読まずに再開する', 'src/features/goal/goalSession.ts', 'const refresh = async () => shared.revisions.merge(await readWrittenRecord(app.vault.adapter, proposalPath))', 'const refresh = async () => { await readWrittenRecord(app.vault.adapter, proposalPath) }'),
  F('23 再開した案の前の文面を忘れる', 'ProposalInbox.ts', '  let previous = options.previous\n', '  let previous: string | undefined\n'),
  F('24 記入済みのゴールの節を確認せず置き換える', 'receiveProposal.ts', "    const part = raw === null || replacesGoalText(raw, { [field]: value }) ? replacing : blank\n", '    const part = raw === null ? replacing : blank\n'),
  F('25 残った案を起動時に知らせない', 'src/main.ts', 'if (this.aiTaskLifecycleActive) this.register(watchUnappliedProposals(this))', 'if (this.aiTaskLifecycleActive) void watchUnappliedProposals'),
  F('26 停止の時に担当中の案を一覧が取る', 'ProposalInbox.ts', 'return sessionOwnsProposal(adapter, path) || activeWatches.get(adapter)?.has(path) === true', 'return activeWatches.get(adapter)?.has(path) === true'),
]
faults.push(...more.map(([name, file, from, to]) => ({ name, file, from, to })))
export function inject(fault) {
  const text = readFileSync(fault.file, 'utf8')
  if (text.split(fault.from).length !== 2) throw new Error('Fault does not apply exactly once: ' + fault.name)
  writeFileSync(fault.file, text.replace(fault.from, () => fault.to))
  return () => writeFileSync(fault.file, text)
}
function jest(label, args) {
  const out = '/tmp/jest-' + label + '.json'
  writeFileSync(out, '')
  const { stderr } = spawnSync(process.execPath, ['node_modules/jest/bin/jest.js', '--json', '--outputFile=' + out, ...args],
    { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 240000 })
  const text = readFileSync(out, 'utf8')
  if (!text) return { failed: -1, total: 0, titles: ['NO RESULT ' + stderr.slice(-600)] }
  const r = JSON.parse(text)
  const titles = r.testResults.flatMap(s => s.assertionResults.filter(a => a.status === 'failed').map(a => s.name.replace(/.*\//, '') + ' > ' + a.title))
  const broken = r.testResults.filter(s => s.status === 'failed' && !s.assertionResults.length).map(s => 'SUITE ' + s.name + ' ' + s.message.slice(0, 300))
  return { failed: r.numFailedTests, total: r.numTotalTests, titles: [...titles, ...broken] }
}
if (process.argv[2] === 'check') {
  for (const f of faults) { const undo = inject(f); undo(); console.log('ok', f.name) }
} else if (process.argv[2] === 'inject') {
  const fault = faults.find(f => f.name.startsWith(process.argv[3] + ' '))
  if (fault) inject(fault)
  console.log('injected', fault?.name ?? 'nothing')
} else {
  const [i, n] = process.argv.slice(2).map(Number)
  const jobs = [{ name: '00 故障なし' }, ...faults].filter((_, k) => k % n === i)
  for (const f of jobs) {
    const undo = f.file ? inject(f) : () => {}
    try {
      const unit = jest('unit', ['tests/features/goal', 'tests/app'])
      const replay = jest('replay', ['--testMatch', '**/tests/features/goal/proposal.{model,saves,selection}.cjs'])
      const sweep = jest('sweep', ['--testMatch', '**/tests/features/goal/proposal-save.replay.ts'])
      console.log('RESULT ' + JSON.stringify({ fault: f.name, unit, replay, sweep }))
    } finally { undo() }
  }
  execFileSync('git', ['diff', '--exit-code', '--', 'src'], { stdio: 'inherit' })
}
