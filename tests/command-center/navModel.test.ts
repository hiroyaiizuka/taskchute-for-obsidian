import { buildNavGroups, runDot } from '@/features/command-center/navModel'
import type { AiRunRecord } from '@/features/ai-task/types'

function run(id: string, extra: Partial<AiRunRecord> = {}): AiRunRecord {
  return {
    id,
    taskPath: '',
    taskName: id,
    host: 'claude',
    status: 'running',
    mode: 'terminal',
    startedAt: Number(id.replace(/\D/gu, '')) || 1,
    events: [],
    ...extra,
  }
}

const site = { path: 'Projects/Site.md', name: 'Site', hasInstructions: true, status: 'in-progress' as const }
const course = { path: 'Projects/Course.md', name: 'Course', hasInstructions: false, status: 'todo' as const }
const old = { path: 'Projects/Old.md', name: 'Old', hasInstructions: false, status: 'done' as const }

describe('buildNavGroups', () => {
  it('puts each AI under its project and the rest under "No project" at the bottom', () => {
    const groups = buildNavGroups(
      [course, site, old],
      [run('r1', { projectPath: site.path }), run('r2'), run('r3', { projectPath: course.path, status: 'succeeded' })],
    )
    expect(groups.map((g) => g.project?.name ?? null)).toEqual(['Site', 'Course', null])
    expect(groups[0].runs.map((r) => r.id)).toEqual(['r1'])
    expect(groups[2].runs.map((r) => r.id)).toEqual(['r2'])
  })

  it('leaves terminals opened beside a run out of the list', () => {
    const groups = buildNavGroups([site], [run('r1', { projectPath: site.path }), run('r2', { parentRunId: 'r1', host: 'shell', projectPath: site.path })])
    expect(groups[0].runs.map((r) => r.id)).toEqual(['r1'])
  })

  it('shows a done project only while an AI works for it', () => {
    expect(buildNavGroups([old], []).length).toBe(0)
    expect(buildNavGroups([old], [run('r1', { projectPath: old.path })])[0].project?.name).toBe('Old')
  })

  it('names a project it does not know from the run', () => {
    const groups = buildNavGroups([], [run('r1', { projectPath: 'Elsewhere/Launch.md', projectName: 'Launch' })])
    expect(groups[0].project?.name).toBe('Launch')
  })

  it('orders active runs first, newest first', () => {
    const groups = buildNavGroups(
      [site],
      [
        run('r1', { projectPath: site.path, status: 'succeeded', startedAt: 9 }),
        run('r2', { projectPath: site.path, startedAt: 2 }),
        run('r3', { projectPath: site.path, startedAt: 5 }),
      ],
    )
    expect(groups[0].runs.map((r) => r.id)).toEqual(['r3', 'r2', 'r1'])
  })
})

describe('runDot', () => {
  it('maps statuses to the dot colour', () => {
    expect(runDot('running')).toBe('active')
    expect(runDot('succeeded')).toBe('ended')
    expect(runDot('failed')).toBe('failed')
  })
})
