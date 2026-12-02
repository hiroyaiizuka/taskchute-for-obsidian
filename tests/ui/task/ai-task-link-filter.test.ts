import { filterLinkCandidates, type LinkCandidate } from '@/ui/task/AiTaskLinkRows'

const candidate = (name: string, context?: string): LinkCandidate => ({ id: name, name, context, preview: () => [] })

describe('filterLinkCandidates', () => {
  const all = [
    candidate('10X行動処理講座をローンチする'),
    candidate('講座の LP を公開する', '10X行動処理講座をローンチする'),
    candidate('YouTube を毎日投稿する'),
  ]

  test('an empty query lists every candidate', () => {
    expect(filterLinkCandidates(all, '  ')).toHaveLength(3)
  })

  test('the name matches before the parents, and loose typing still finds it', () => {
    expect(filterLinkCandidates(all, 'ローンチ').map((c) => c.name)).toEqual([
      '10X行動処理講座をローンチする',
      '講座の LP を公開する',
    ])
    expect(filterLinkCandidates(all, 'LP公開').map((c) => c.name)).toEqual(['講座の LP を公開する'])
    expect(filterLinkCandidates(all, 'youtube').map((c) => c.name)).toEqual(['YouTube を毎日投稿する'])
  })

  test('nothing matches', () => {
    expect(filterLinkCandidates(all, 'zzz')).toEqual([])
  })
})
