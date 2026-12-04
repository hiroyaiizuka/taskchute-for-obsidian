import type { Page } from "@playwright/test"
import { expect } from "../fixtures"

/**
 * Closes an Obsidian menu with Escape. The menu takes the keys a moment after
 * it shows, so one press can come too early: press until it is gone.
 */
export async function closeMenu(page: Page): Promise<void> {
  await expect(async () => {
    await page.keyboard.press("Escape")
    await expect(page.locator(".menu")).toHaveCount(0, { timeout: 500 })
  }).toPass({ timeout: 10_000 })
}
