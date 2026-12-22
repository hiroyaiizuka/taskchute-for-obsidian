import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
export const range = 'HEAD^1...HEAD^2'

const verification = [
  '.github/workflows/proposals.yml', 'scripts/verification/',
  '.agents/skills/verify/', '.agents/skills/proposal-inbox/',
  'tests/features/goal/proposal.model.cjs', 'tests/features/goal/proposal.saves.cjs',
  'tests/features/goal/proposal.selection.cjs', 'tests/features/goal/proposal.vault.cjs', 'tests/e2e/helpers/proposalProof.ts',
  'tests/e2e/obsidian/version.ts', 'tests/e2e/specs/goals/receive-proposal.spec.ts',
  'tests/e2e/specs/today/time-new-task.spec.ts',
]

const dependencies = [
  'main.ts', 'styles.css', 'manifest.json', 'package.json', 'package-lock.json',
  'esbuild.config.mjs', 'tsconfig.json', 'tsconfig.test.json', 'jest.config.js',
  'src/main.ts', 'src/constants.ts', 'src/app/', 'src/commands/', 'src/i18n/',
  'src/features/goal/', 'src/features/project/', 'src/features/ai-task/', 'src/features/license/',
  'src/features/core/', 'src/features/log/services/', 'src/features/log/constants.ts',
  'src/features/task-actions/TaskActionAiTaskStarter.ts', 'src/features/task-actions/createTaskActionRunner.ts',
  'src/features/task-actions/TaskActionRunner.ts', 'src/features/task-actions/TaskActionsConfig.ts',
  'src/features/recipe/services/', 'src/features/routine/services/RoutineService.ts',
  'src/features/reminder/services/ReminderFrontmatterService.ts', 'src/features/comments/CommentsController.ts',
  'src/services/', 'src/ui/', 'src/types/', 'src/settings/defaults.ts',
  'src/settings/services/aiTaskLifecycle.ts', 'src/settings/sections/goal.ts',
  'src/settings/sections/pro/aiTask.ts', 'src/settings/sections/advanced/taskCreation.ts',
  'src/utils/', 'tests/setup/', '__mocks__/', 'tests/e2e/fixtures.ts', 'tests/e2e/fixtures/', 'tests/e2e/obsidian/',
  'tests/e2e/global-setup.ts', 'tests/e2e/playwright.config.ts', 'tests/e2e/tsconfig.json',
  'tests/e2e/helpers/aiTask.ts', 'tests/e2e/helpers/readJsonFile.ts', 'tests/e2e/helpers/vault.ts',
]

export function scope(event, files) {
  if (!event) return { regression: true, strict: true }
  const matches = paths => file => paths.some(path => path.endsWith('/') ? file.startsWith(path) : file === path)
  const strict = files.some(matches(verification))
  // The edited run reports the same check name on the same commit, so it must repeat every maintenance check.
  if (event.action === 'edited' && !event.changes?.base) return { regression: false, strict }
  const shared = files.filter(file => file !== 'src/ui/navigation/NavigationReviewController.ts')
  const regression = strict || shared.some(matches(dependencies))
  return { regression, strict }
}

// Each pull request into the release branch already showed its own images.
export function isRelease({ base, head }) {
  return base.ref === 'main' && /^release\/\d+\.\d+\.\d+$/.test(head.ref) && head.repo?.full_name === base.repo.full_name
}

export function inspect() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') return scope()
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  // A move out of a watched directory must include the old path.
  const files = git('diff', '--no-renames', '--name-only', '-z', range).split('\0').filter(Boolean)
  return { ...scope(event, files), files, body: event.pull_request.body ?? '', release: isRelease(event.pull_request) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log('regression=' + inspect().regression)
}
