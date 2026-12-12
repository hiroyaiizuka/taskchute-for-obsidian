import type { Locator, Page } from "@playwright/test"
import { expect } from "../fixtures"

// The parent goal field: the same goal search row as every other goal field
// (AiTaskLinkRows), in the goal dialog and on the goal screen.

export function parentGoalInput(scope: Locator): Locator {
  return scope.locator(".ai-task-link-row--parent-goal .ai-task-link-row__input")
}

/**
 * The goals the field offers, by name, as it lists them when focused. A
 * picked goal narrows the list to itself, so `clear` empties the field first
 * (with its ×, which unpicks it).
 */
export async function parentGoalNames(page: Page, scope: Locator, options: { clear?: boolean } = {}): Promise<string[]> {
  const input = parentGoalInput(scope)
  if (options.clear) await scope.locator(".ai-task-link-row--parent-goal .ai-task-link-row__clear").click()
  else await input.click()
  const list = page.locator(".suggestion-container .ai-task-link-suggest__item")
  await expect(list.first()).toBeVisible()
  const names = await list.locator(".ai-task-link-suggest__name").allTextContents()
  await page.keyboard.press("Escape")
  return names.map((name) => name.replace(/^🎯\s*/, ""))
}

/** Picks `name` as the parent goal. */
export async function pickParentGoal(page: Page, scope: Locator, name: string): Promise<void> {
  const input = parentGoalInput(scope)
  await input.click()
  await input.fill("")
  await input.pressSequentially(name)
  await page
    .locator(".suggestion-container .ai-task-link-suggest__item")
    .filter({ has: page.locator(".ai-task-link-suggest__name", { hasText: new RegExp(`^🎯 ${name}$`) }) })
    .first()
    .click()
  await expect(input).toHaveValue(name)
}
