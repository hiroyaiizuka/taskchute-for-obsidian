#!/usr/bin/env bash
set -euo pipefail

root=$PWD
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/model"
cp .agents/skills/proposal-inbox/{Inbox,Receipts}.{tla,cfg} "$work/model/"
(
  cd "$work/model"
  fetch_package() {
    curl -fsSL --retry 2 -o package.tgz "https://registry.npmjs.org/$1"
    [[ "$(openssl dgst -sha512 -binary package.tgz | openssl base64 -A)" == "$3" ]] || {
      echo "Integrity check failed for $1" >&2
      exit 1
    }
    mkdir -p "node_modules/$2"
    tar -xzf package.tgz -C "node_modules/$2" --strip-components=1
  }
  fetch_package tla/-/tla-0.0.24.tgz tla s02uOpbVp5R1N9en4KEKn+vpHTewPT5D1Ik/lwcE/l7OZkUYPYjw5Y4h+zY4bjoKi8QlYiGaV7EtmV3nblLx9A==
  fetch_package @typescript/typescript6/-/typescript6-6.0.2.tgz @typescript/typescript6 mbCddXd+jm7hfx7w2YU64/Av4/NqqeG3GoRZgxPcgoTxYjhrcfJRw9ULch71SS4G+Q3bOXFhRvPqjguN0Hyp5w==
  fetch_package typescript/-/typescript-6.0.2.tgz @typescript/old bGdAIrZ0wiGDo5l8c++HWtbaNCWTS4UTv7RaTH/ThVIgjkveJt83m74bBHMJkuCbslY8ixgLBVZJIOiQlQTjfQ==
  node "$root/scripts/verification/check-inbox.mjs"
)

if [[ ${1:-strict} == integrated ]]; then
  # Scratch copy only. Exercise the same entry points after all three edits.
  cp -R src tests __mocks__ tsconfig*.json jest.config.js package.json "$work/"
  ln -s "$root/node_modules" "$work/node_modules"
  (
    cd "$work"
    dir=src/features/goal/proposal
    sed -i.bak '/^        previous = text$/a\
        await adapter.remove(path)
' "$dir/ProposalInbox.ts"
    sed -i.bak '/deps.checkProjectContent?.(note)/d' "$dir/AiProposalApplier.ts"
    sed -i.bak '/delete update\[field\]/d' "$dir/openWrittenNotes.ts"
    node "$root/scripts/verification/replay.mjs" mutated
  )
fi
if [[ ${1:-strict} == current ]]; then
  control=0edb7751a54a7ed994716b9c9e2fc229692d8968
  if [[ $(git rev-parse HEAD:src) == "$(git rev-parse "$control:src")" ]]; then
    # Only an unchanged product can use the pinned control in place of a second identical replay.
    git diff --exit-code "$control" -- src
    test -z "$(git ls-files --others -- src)"
    changes=$(git log -1 --format=%H --first-parent "$control..HEAD" -- src/features/goal/proposal)
    test -z "$changes"
    git clone --quiet --shared --no-checkout . "$work/control"
    git -C "$work/control" checkout --quiet --detach "$control"
    cp tests/features/goal/proposal.model.cjs "$work/control/tests/features/goal/"
    ln -s "$root/node_modules" "$work/control/node_modules"
    echo "Identical src at $(git rev-parse HEAD) and control $control"
    cd "$work/control"
    node "$root/scripts/verification/replay.mjs" control
    exit
  fi
fi
PROPOSAL_DUMP="$work/model/Receipts.dump" node scripts/verification/replay.mjs "${1:-strict}"
