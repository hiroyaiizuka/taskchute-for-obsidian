import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { git } from './scope.mjs'

export const covered = [
  'src/features/goal/proposal', 'src/features/goal/goalSession.ts', 'src/features/goal/resumeSessionTask.ts',
  'src/features/project/instructions/ProjectInstructionsStore.ts',
]

// One complete manifest per stage. A per-file allowlist would admit untested mixtures.
export const stages = {
  control: ['0edb7751a54a7ed994716b9c9e2fc229692d8968', '684f04f409a0f5a909fa99a5e2d870ff7b395bc65371a0e8b803f73e5fcdeaad'],
  review: ['03473db4d86a32400aa206b485c8b013ac7ea7c7', 'e1cedeca8db4e55503837774fcb76f2dcb4b254948acdd2cdd893a8bdfb6c19a'],
  selection: ['da8f8cc1d1d5fa049d54735c4b856260932ef6c4', 'a47d783c97cf56b93f852478fff02c57473e1b8c6e41e5735c66b80f15f315c6'],
}

export function syncedStage() {
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', ...covered), '')
  const digest = createHash('sha256').update(git('ls-tree', '-r', 'HEAD', '--', ...covered)).digest('hex')
  console.log('Proposal manifest', digest)
  return Object.keys(stages).find(key => stages[key][1] === digest)
}

// A branch older than the control brings in the control's own code when it takes in main. That merge is not a change.
export function changedAfter(control, head = 'HEAD') {
  return git('log', '--first-parent', '--format=%H', control + '..' + head, '--', ...covered).split('\n').filter(Boolean)
    .find(sha => git('merge-base', control, sha + '^1').trim() === control)
}

export function product(profile) {
  const head = git('rev-parse', 'HEAD').trim()
  const src = git('rev-parse', 'HEAD:src').trim()
  console.log('Replay product', head, src)
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', 'src'), '')
  if (profile === 'integrated') {
    assert.equal(head, 'ed974f9215e3871994f1b9dec1ff74bd10b0b51b')
    return profile
  }
  if (profile === 'control') {
    assert.equal(head, stages.control[0])
    return profile
  }
  if (profile === 'review' || profile === 'selection') assert.equal(head, stages[profile][0])
  else assert(['current', 'strict'].includes(profile), 'Unknown replay profile ' + profile)
  const has = name => existsSync('src/features/goal/proposal/' + name + '.ts')
  if (profile === 'strict' && !has('ProjectUpdateConfirmModal')) {
    assert.equal(src, git('rev-parse', stages.control[0] + ':src').trim())
    return 'strict'
  }
  if (profile === 'current' && !has('ProjectUpdateConfirmModal') && syncedStage() === 'control') {
    // A matching manifest is not enough once reviewed proposal code has landed and been taken out again.
    const changed = changedAfter(stages.control[0])
    assert(!changed, 'Proposal code changed after the pinned control in ' + changed)
    return 'control'
  }
  for (const file of ['ProjectUpdateConfirmModal', 'proposalState', 'proposalRetry']) assert(has(file), file)
  const selection = has('UnappliedProposalImporter')
  for (const file of ['UnappliedProposalWatcher', 'UnappliedProposalModal']) assert.equal(has(file), selection, file)
  if (!selection) {
    const removed = git('log', '-1', '--first-parent', '--diff-filter=D', '--format=%H',
      '--', 'src/features/goal/proposal/UnappliedProposalImporter.ts')
    assert(!removed, 'Selective import disappeared from the current product')
  }
  return selection ? 'selection' : 'review'
}
