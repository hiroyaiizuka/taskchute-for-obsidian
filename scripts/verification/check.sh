#!/usr/bin/env bash
set -euo pipefail

root=$PWD
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp .agents/skills/proposal-inbox/Inbox.{tla,cfg} "$work"
cd "$work"
curl --fail --location --retry 2 --output tla2tools.jar https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar
echo 'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7  tla2tools.jar' | sha256sum -c -

check() {
  java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC -workers 1 -config "$1" Inbox.tla
}

# Check each property separately so the first failure cannot hide the second.
for rule in Transfer RetainPending; do
  sed -e 's/= FALSE/= TRUE/' -e "s/^INVARIANT .*/INVARIANT $rule/" Inbox.cfg > Early.cfg
  if check Early.cfg > "$rule.log" 2>&1; then
    cat "$rule.log"
    exit 1
  fi
  cat "$rule.log"
  grep -F "Invariant $rule is violated" "$rule.log"
done
check Inbox.cfg
cd "$root"

if [[ ${1:-strict} == integrated ]]; then
  # Scratch copy only. Exercise the same entry points after all three edits.
  cp -R src tests __mocks__ tsconfig*.json jest.config.js package.json "$work/"
  ln -s "$root/node_modules" "$work/node_modules"
  (
    cd "$work"
    dir=src/features/goal/proposal
    sed -i '/^        previous = text$/a\        await adapter.remove(path)' "$dir/ProposalInbox.ts"
    sed -i '/deps.checkProjectContent?.(note)/d' "$dir/AiProposalApplier.ts"
    sed -i '/delete update\[field\]/d' "$dir/openWrittenNotes.ts"
    node "$root/scripts/verification/replay.mjs" mutated
  )
fi
node scripts/verification/replay.mjs "${1:-strict}"
