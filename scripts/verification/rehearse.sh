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
reject 'COUNTEREXAMPLE Transfer lost at remove' node scripts/verification/replay.mjs
for finding in 'Transfer partial save' 'Approval no project review' 'Replay 2 Draft'; do
  grep -F "COUNTEREXAMPLE $finding" ../rejected.log
done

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
      reject 'COUNTEREXAMPLE Transfer lost at final' node "$root/scripts/verification/replay.mjs" current
      grep -F 'COUNTEREXAMPLE Transfer lost at remove' ../rejected.log
      grep -F 'COUNTEREXAMPLE Transfer partial save' ../rejected.log
      ;;
    overlap)
      sed -i "s/(note) => replaceBody(note, content)/(note) => note === 'Manual' ? 'Corrupt' : replaceBody(note, content)/" "$dir/AiProposalApplier.ts"
      reject 'COUNTEREXAMPLE Replay 2 Corrupt' node "$root/scripts/verification/replay.mjs" current
      ;;
    approval)
      sed -i "/^  const count = String/i\  if (Reflect.get(deps, 'isActive')?.() === false) await deps.app.vault.process(target, () => 'Corrupt')" "$dir/receiveProposal.ts"
      grep 'Corrupt' "$dir/receiveProposal.ts"
      units
      reject 'COUNTEREXAMPLE Approval [{' node "$root/scripts/verification/replay.mjs" current
      grep -F '"edit":"process","end":"process"' ../rejected.log
      grep -F 'COUNTEREXAMPLE Replay 2 Draft' ../rejected.log
      ;;
    improvement)
      sed -i 's/if (!stopped) onProposal(text)/onProposal(text)/' "$dir/ProposalInbox.ts"
      node "$root/scripts/verification/replay.mjs" current 2>&1 | tee improved.log
      grep -F 'Recheck and retire resolved finding Transfer lost at remove' improved.log
      grep -F 'current checked 7 passed, 3 counterexamples' improved.log
      sed "s/    \.\.\.early,/    'Transfer: pending': 'Transfer partial save',/" "$root/scripts/verification/replay.mjs" > retired.mjs
      node retired.mjs current
      cp "$root/$dir/ProposalInbox.ts" "$dir/ProposalInbox.ts"
      reject 'COUNTEREXAMPLE Transfer lost at remove' node retired.mjs current
      ;;
  esac
)
for scenario in existing loss overlap approval improvement; do
  echo "CONTROL $scenario"
  probe "$scenario"
done
git diff --exit-code -- src
sed -i 's/^Sync: d7d5667d4c1add243d8ed1067fc0c520849c55ba$/Sync: d454a42dd8925ad171f0222ee740e30f145bc7c5/' .agents/skills/proposal-inbox/SKILL.md
git diff -- .agents/skills/proposal-inbox/SKILL.md
node scripts/verification/maintenance.mjs
node scripts/verification/replay.mjs current
reject 'COUNTEREXAMPLE Transfer partial save' node scripts/verification/replay.mjs
