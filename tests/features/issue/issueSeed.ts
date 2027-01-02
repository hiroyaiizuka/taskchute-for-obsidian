import type { HypothesisStatus } from '@/features/issue/IssueConfig'
import { IssueVault } from './issueVault'

/** The example the issue tree was designed with: 4 goals, 4 projects, 15 issues and hypotheses, and tasks. */
interface SeedNote {
  title: string
  parent?: string
  goal?: string
  project?: string
  /** Only hypotheses have one here: no issue is answered yet. */
  status?: HypothesisStatus
}

const GOALS: Record<string, string> = {
  g1: '10X行動処理講座を、たくさんの人に届ける',
  g2: '講座に来る人を増やす',
  g3: '受講した人が、最後まで続けられる',
  g4: 'TaskChute を、毎日開きたくなる道具にする',
}

const PROJECTS: Record<string, { title: string; goal: string }> = {
  p1: { title: '講座のローンチ', goal: 'g2' },
  p2: { title: '講座の紹介ページ', goal: 'g2' },
  p3: { title: '受講した人のサポート', goal: 'g3' },
  p4: { title: 'はじめての1週間を作り直す', goal: 'g4' },
}

const ISSUES: Record<string, SeedNote> = {
  n1: { title: '講座に来る人は、なぜ増えないのか', goal: 'g2' },
  n2: { title: '講座の事を、知られていないのか', parent: 'n1', project: 'p1' },
  n3: { title: 'YouTube の終わりで講座を話すと、申し込みが増える', parent: 'n2', status: 'testing' },
  n4: { title: '受講した人に話してもらうと、申し込みが増える', parent: 'n2', status: 'idea' },
  n5: { title: '知っていても、欲しいと思われていないのか', parent: 'n1', project: 'p2' },
  n6: { title: '「朝の迷いが無くなる」と先に書くと、申し込みが増える', parent: 'n5', status: 'won' },
  n7: { title: '値段の理由を書くと、申し込みが増える', parent: 'n5', status: 'unclear' },
  n8: { title: 'おまけを増やすと、申し込みが増える', parent: 'n5', status: 'lost' },
  n9: { title: '欲しいのに、申し込む所で止まるのか', parent: 'n1', project: 'p2' },
  n10: { title: '書いてもらう欄を7つから3つに減らすと、最後まで進む人が増える', parent: 'n9', status: 'idea' },
  n11: { title: '受講した人は、なぜ途中で来なくなるのか', goal: 'g3', project: 'p3' },
  n12: { title: '最初の3日を「5分だけ」にすると、続く人が増える', parent: 'n11', status: 'testing' },
  n13: { title: '同じ日に始めた人どうしで組むと、続く人が増える', parent: 'n11', status: 'idea' },
  n14: { title: '朝のレビューは、なぜ続かないのか' },
  n15: { title: '質問を3つだけにすると、毎日書ける', parent: 'n14', status: 'testing' },
}

const TASKS: Record<string, { title: string; issue?: string }> = {
  t1: { title: '動画の終わりに話す文を書く', issue: 'n3' },
  t2: { title: '終わりの30秒を撮る', issue: 'n3' },
  t4: { title: '講座のスライドを直す' },
  t5: { title: '紹介ページの見出しを変える', issue: 'n6' },
}

const issueName = (id: string) => `${ISSUES[id].status ? 'Hypothesis' : 'Issue'} - ${ISSUES[id].title}`

/** Where the note of an id (`n1`, `g2`, …) is. */
export function seedPath(id: string): string {
  if (id in GOALS) return `Goals/Goal - ${GOALS[id]}.md`
  if (id in PROJECTS) return `Projects/${PROJECTS[id].title}.md`
  if (id in TASKS) return `Tasks/${TASKS[id].title}.md`
  return `Issues/${issueName(id)}.md`
}

/** The id of a note by its path. */
export function seedId(path: string): string {
  return SEED_IDS.find((id) => seedPath(id) === path) ?? path
}

export const SEED_PLACES = { goals: Object.keys(GOALS), projects: Object.keys(PROJECTS) }
export const SEED_ISSUES = Object.keys(ISSUES)
const SEED_IDS = [...SEED_PLACES.goals, ...SEED_PLACES.projects, ...SEED_ISSUES, ...Object.keys(TASKS)]

const link = (key: string, id: string | undefined) =>
  id ? [`${key}: "[[${seedPath(id).replace(/^.*\//, '').replace(/\.md$/, '')}]]"`] : []
/** A link with the mark of its note beside it: the id of an issue here is its mark too. */
const ref = (key: string, idKey: string, id: string | undefined) => [...link(key, id), ...(id ? [`${idKey}: ${id}`] : [])]
const note = (lines: string[]) => (lines.length > 0 ? `---\n${lines.join('\n')}\n---\n` : '')

export function seedVault(): IssueVault {
  const vault = new IssueVault()
  for (const id of SEED_PLACES.goals) vault.add(seedPath(id), '')
  for (const id of SEED_PLACES.projects) vault.add(seedPath(id), note(link('goal', PROJECTS[id].goal)))
  for (const [index, id] of SEED_ISSUES.entries()) {
    const { parent, goal, project, status } = ISSUES[id]
    vault.add(
      seedPath(id),
      note([
        `issue_type: ${status ? 'hypothesis' : 'question'}`,
        `status: ${status ?? 'open'}`,
        `note_id: ${id}`,
        ...ref('parent_issue', 'parent_issue_id', parent),
        ...link('goal', goal),
        ...link('project', project),
        `order: ${(index + 1) * 10}`,
      ]),
    )
  }
  for (const [id, { issue }] of Object.entries(TASKS)) vault.add(seedPath(id), note(ref('issue', 'issue_id', issue)))
  return vault
}
