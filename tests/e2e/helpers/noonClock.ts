import type { Page } from "@playwright/test"

/**
 * Obsidian's clock, put to noon of the day the test runs on, so that no test
 * is near midnight whenever it runs, and then on by days or minutes. Time goes
 * on from there. A window that is opened again has the real clock: set it
 * there before `enableAiTasks`, which starts what looks at it.
 */
export class NoonClock {
  private toNoon: number | undefined

  async set(page: Page, { days = 0, minutes = 0 } = {}): Promise<void> {
    this.toNoon ??= await page.evaluate(() => new Date().setHours(12, 0, 0, 0) - Date.now())
    await page.evaluate((offset) => {
      const clocked = window as unknown as { Date: DateConstructor; realDate?: DateConstructor }
      const Real = (clocked.realDate ??= clocked.Date)
      const now = () => Real.now() + offset
      clocked.Date = new Proxy(Real, {
        construct: (target, args: unknown[], newTarget) => Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget) as Date,
        apply: () => new Real(now()).toString(),
        get: (target, key) => (key === "now" ? now : Reflect.get(target, key)) as unknown,
      })
    }, this.toNoon + (days * 24 * 60 + minutes) * 60_000)
  }
}
