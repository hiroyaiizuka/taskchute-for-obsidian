
// Throwaway, on ci/grip252-check only: window.open is held for one address and one stretch, and is put back even after a failure.
test("throwaway: window.open is put back", async ({ obsidian }) => {
  test.setTimeout(4 * 60_000)
  const { page } = obsidian
  const first = await page.evaluateHandle(() => ({ open: window.open, names: Object.getOwnPropertyNames(window) }))
  const isBack = () => first.evaluate((f) => window.open === f.open)

  const opening = openMixedDayWithoutBrowser(page)
  await page.waitForFunction((f) => window.open !== f.open, first)
  await page.evaluate(() => void window.open("https://example.com/elsewhere"))
  await opening
  expect(await isBack(), "put back after the day is open").toBe(true)
  const added = await first.evaluate((f) => Object.getOwnPropertyNames(window).filter((n) => !f.names.includes(n)))
  console.log("names added to the window:", JSON.stringify(added))
  await page.evaluate(() => void window.open("https://example.com/put-back"))

  // The notes are there already, so opening the day a second time fails halfway.
  await expect(openMixedDayWithoutBrowser(page)).rejects.toThrow(/exist/i)
  expect(await isBack(), "put back after a failure").toBe(true)
  await page.evaluate(() => void window.open("https://example.com/put-back-after-a-failure"))
  await page.waitForTimeout(8_000)
})
