import { expect, type Locator, type Page } from "@playwright/test"

/** The row with exactly this name in the open menus; the one of the last opened list. */
export function menuRow(page: Page, name: string): Locator {
  return page.locator(".menu .menu-item", {
    has: page.locator(".menu-item-title", { hasText: new RegExp(`^${name}`) }),
  }).last()
}

/** "AI ▾" is open: Advance or Brainstorm where it asks, then the effort, then the AI. */
export async function startFromAiMenu(
  page: Page,
  { mode, ai = "Claude Code", effort }: { mode?: "Advance" | "Brainstorm"; ai?: string; effort?: string } = {},
): Promise<void> {
  if (mode) await menuRow(page, mode).click()
  const row = menuRow(page, ai)
  // Off until its CLI is found.
  await expect(row).not.toHaveClass(/is-disabled/)
  if (effort) {
    await menuRow(page, "Effort").click()
    await menuRow(page, effort).click()
    await expect(menuRow(page, "Effort")).toHaveText(`Effort${effort}`)
  }
  await row.click()
  await expect(page.locator(".menu")).toHaveCount(0)
}
