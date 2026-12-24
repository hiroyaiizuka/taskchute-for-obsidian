// 使い捨て：見落としやすい故障を足す。faults.mjs の一覧に続けて読む。
const G = 'src/features/goal/goalSession.ts'
const P = 'src/features/goal/proposal/'
export const more = [
  ['27 消す前に読み直さない', P + 'ProposalInbox.ts', '|| await adapter.read(path) !== text) return', ') return'],
  ['28 承認の時に案が差し替わったか見ない', P + 'receiveProposal.ts', '  if (deps.proposalCurrent && !await deps.proposalCurrent()) throw new StaleTargetError(path)\n', ''],
  ['29 一覧の保存前に案と記録を見直さない', P + 'UnappliedProposalImporter.ts', '    await this.verifyInbox(preview)\n', ''],
  ['30 一覧で書いた物を共有の記録に足さない', P + 'UnappliedProposalImporter.ts', '    if (result) revisions.remember(selected, result)\n', ''],
  ['31 停止した後も確認画面を出す', P + 'receiveProposal.ts', '  if (review && deps.isActive?.() !== false) {', '  if (review) {'],
  ['32 停止しても確認画面を閉じない', G, '      for (const cleanup of cleanups) cleanup()\n', ''],
  ['33 直前の照合で本文を比べない', P + 'receiveProposal.ts', 'if (!project || raw !== project.raw) throw', 'if (!project) throw'],
  ['34 読んだ後に停止を見ない', P + 'ProposalInbox.ts', '        if (stopped) return\n        previous = text', '        previous = text'],
  ['35 読み取り中に次の読み取りを始める', P + 'ProposalInbox.ts', 'if (stopped || busy) return', 'if (stopped) return'],
  ['36 記録を書く前に最新を読まない', G, '          await refresh().catch(refresh)\n', ''],
  ['37 途中で止まると作った物を忘れる', P + 'AiProposalApplier.ts', '  for (const task of proposal.tasks) {\n    if (deps.isActive?.() === false) return result\n', '  for (const task of proposal.tasks) {\n    if (deps.isActive?.() === false) return { ...result, updated: result.updated, created: [], createdKeys: [] }\n'],
  ['38 停止したら記録を書かない(会話)', G, '        if (result) await recordWrites(pending.kept, result)\n', '        if (result && active()) await recordWrites(pending.kept, result)\n'],
  ['39 停止したら記録を書かない(一覧)', P + 'UnappliedProposalImporter.ts', "    await retry.save(selected, result, undefined, false, revisions.keepNew(preview.proposal))\n", "    await retry.save(selected, result, undefined, false, revisions.keepNew(preview.proposal))\n    if (!this.active()) return 'failed'\n"],
  ['40 記録より先に案を消す(会話)', G, '        if (result) await recordWrites(pending.kept, result)\n        if (!active()) return\n        if (done) await consume()\n', '        if (done && active()) await consume()\n        if (result) await recordWrites(pending.kept, result)\n        if (!active()) return\n'],
  ['41 新しい案が来ていても確認の選択を終わりとする', P + 'UnappliedProposalWatcher.ts', 'notified.get(path) === text ||', 'notified.has(path) ||'],
]
