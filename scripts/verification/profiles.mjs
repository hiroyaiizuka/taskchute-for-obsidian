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
  review: ['432ec36b705e612c2866e018d9455c1074702707', '96dca71c22e73f57757006adbc24433311bdb67e4887d621b1f8534160e43205'],
  selection: ['b3a3c3d7465c0a552f214354eb4138d11490598b', '3476b97e66bc7c5cce0772035b78c485a87ccdbdb4ba0c2df48ca9bc0904479e'],
}

export function syncedStage() {
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', ...covered), '')
  const digest = createHash('sha256').update(git('ls-tree', '-r', 'HEAD', '--', ...covered)).digest('hex')
  console.log('Proposal manifest', digest)
  return Object.keys(stages).find(key => stages[key][1] === digest)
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
