set -euo pipefail
reject() {
  local expected=$1
  shift
  if "$@" > ../rejected.log 2>&1; then
    cat ../rejected.log
    exit 1
  fi
  cat ../rejected.log
  grep -F "$expected" ../rejected.log
}
reject 'Recheck proposal transitions' node scripts/verification/maintenance.mjs
for file in goalSession.ts proposal/ProposalInbox.ts proposal/openWrittenNotes.ts; do
  grep -F "src/features/goal/$file" ../rejected.log
done
scripts/verification/check.sh current
reject 'Transfer remove,pending' node scripts/verification/replay.mjs

root=$PWD
probe() (
  work=$(mktemp -d)
  cp -R src tests __mocks__ tsconfig*.json jest.config.js package.json "$work/"
  ln -s "$root/node_modules" "$work/node_modules"
  cd "$work"
  dir=src/features/goal/proposal
  units() {
    node node_modules/jest/bin/jest.js --runInBand --runTestsByPath tests/features/goal/{ai-proposal-receive,ai-proposal,ai-create-open-tab}.test.ts
  }
  case "$1" in
    existing)
      sed -i 's/if (!stopped) onProposal(text)/if (!stopped \&\& alive) onProposal(text)/' "$dir/ProposalInbox.ts"
      reject 'hands over each proposal' units
      ;;
    loss)
      sed -i '/let busy = false/a\  let seen = false
        s/if (!stopped) onProposal(text)/if (!stopped \&\& (alive || seen)) onProposal(text)\n        seen = true/' "$dir/ProposalInbox.ts"
      grep 'alive || seen' "$dir/ProposalInbox.ts"
      units
      node "$root/scripts/verification/replay.mjs" current
      cat >> tests/features/goal/proposal.model.cjs <<'JS'
test('last poll', async () => {
  jest.useFakeTimers()
  let file = proposal
  const delivered = []
  const stop = watchProposal({
    path: 'proposal.json', isAlive: () => false, intervalMs: 1,
    adapter: { exists: async () => !!file, read: async () => file, remove: async () => { file = null } },
    onProposal: text => delivered.push(text),
  })
  await jest.advanceTimersByTimeAsync(1)
  stop()
  if (!file && !delivered.length) throw Error('FINAL POLL ' + file + ' ' + JSON.stringify(delivered))
  expect(file || delivered[0]).toEqual(proposal)
})
JS
      reject 'FINAL POLL null []' node node_modules/jest/bin/jest.js --runInBand --testMatch='**/proposal.model.cjs' -t 'last poll'
      ;;
    overlap)
      sed -i "s/(note) => replaceBody(note, content)/(note) => note === 'Manual' ? 'Corrupt' : replaceBody(note, content)/" "$dir/AiProposalApplier.ts"
      reject 'COUNTEREXAMPLE Replay 2 Corrupt' node "$root/scripts/verification/replay.mjs" current
      ;;
    approval)
      sed -i "/^  const count = String/i\  if (Reflect.get(deps, 'isActive')?.() === false) await deps.app.vault.process(target, () => 'Corrupt')" "$dir/receiveProposal.ts"
      grep 'Corrupt' "$dir/receiveProposal.ts"
      units
      node "$root/scripts/verification/replay.mjs" current
      cat >> tests/features/goal/proposal.model.cjs <<'JS'
test('late edit', async () => {
  const run = session({ edit: 'process', end: 'process' })
  await run.receive()
  if (run.writes.length > 1) throw Error('LATE EDIT ' + run.note())
  expect(run.note()).toBe('Manual')
})
JS
      reject 'LATE EDIT Corrupt' node node_modules/jest/bin/jest.js --runInBand --testMatch='**/proposal.model.cjs' -t 'late edit'
      ;;
    improvement)
      sed -i 's/if (!stopped) onProposal(text)/onProposal(text)/' "$dir/ProposalInbox.ts"
      reject 'COUNTEREXAMPLE Transfer pending' node "$root/scripts/verification/replay.mjs" current
      grep -F 'Transfer remove,pending' ../rejected.log
      ;;
  esac
)
for scenario in existing loss overlap approval improvement; do
  echo "CONTROL $scenario"
  probe "$scenario"
done
git diff --exit-code -- src
node scripts/verification/replay.mjs current
