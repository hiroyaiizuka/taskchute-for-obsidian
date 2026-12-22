// Appended to the helpers of filter-tree.spec.ts by home179-filter-race.yml.
// The command that opens TaskChute returns before the tab is in front. With that last step made
// slow, does the TaskChute tab come back over a tree opened right after it?
for (const late of [0, 1_500]) {
  test(`the tree opened right after TaskChute, whose reveal ends ${late} ms late`, async ({ obsidian }) => {
    const { page } = obsidian
    await setUp(page)
    await page.evaluate((ms) => {
      const workspace = window.app.workspace as any
      const reveal = workspace.revealLeaf.bind(workspace)
      workspace.revealLeaf = async (leaf: any) => {
        await reveal(leaf)
        if (ms && leaf.view.getViewType() !== "taskchute-goal-tree") await new Promise((done) => setTimeout(done, ms))
      }
    }, late)
    await openTaskChute(page)
    await openGoalTree(page)
    await page.waitForTimeout(3_000)
    const shown = await button(page).isVisible()
    console.log(`RACE late=${late} tree shown=${shown}`)
    expect(shown).toBe(late === 0)
  })
}
