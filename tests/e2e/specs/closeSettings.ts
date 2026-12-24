import type { Page } from "@playwright/test"

// Measuring only. Opens the settings, closes them, and has a file written at a chosen moment of
// the closing: another program waits for that file and answers at once.

export type Moment =
  /** In the closing window's own farewell, and then the thread is kept busy for `busyMs`. */
  | { kind: "pagehide"; busyMs: number }
  /** `atMs` after the closing began, with the thread kept busy from 10 ms to 500 ms. */
  | { kind: "busy"; atMs: number }
  /** `atMs` after the closing began, nothing else. */
  | { kind: "plain"; atMs: number }

export const MOMENTS: Moment[] = [
  { kind: "pagehide", busyMs: 80 },
  { kind: "busy", atMs: 300 },
  { kind: "plain", atMs: 80 },
  { kind: "busy", atMs: 100 },
  { kind: "pagehide", busyMs: 250 },
  { kind: "plain", atMs: 100 },
  { kind: "busy", atMs: 40 },
  { kind: "plain", atMs: 60 },
]

type SettingsApp = { setting: { open(): void; close(): void; containerEl?: HTMLElement; activeTab?: { containerEl?: HTMLElement } } }

export async function closeSettingsWith(page: Page, file: string, moment: Moment): Promise<"own window" | "vault window"> {
  const opened = page.context().waitForEvent("page", { timeout: 3_000 }).catch(() => null)
  await page.evaluate(() => (window.app as unknown as SettingsApp).setting.open())
  const own = await opened
  await page.waitForTimeout(400)
  const closed = own?.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
  await page.evaluate(
    ([path, when]) => {
      const fs = (window as unknown as { require(id: string): { writeFileSync(path: string, text: string): void } }).require("fs")
      const { setting } = window.app as unknown as SettingsApp
      const send = () => fs.writeFileSync(path, "")
      const busyUntil = (end: number, during?: () => void) => {
        while (Date.now() < end) during?.()
      }
      const other = (setting.activeTab?.containerEl ?? setting.containerEl)?.ownerDocument.defaultView
      if (when.kind === "pagehide") {
        if (other && other !== window) {
          other.addEventListener("pagehide", () => {
            send()
            busyUntil(Date.now() + when.busyMs)
          })
        } else setTimeout(send, 50)
      }
      const began = Date.now()
      setting.close()
      if (when.kind === "plain") setTimeout(send, when.atMs)
      if (when.kind === "busy") {
        setTimeout(() => {
          let sent = false
          busyUntil(began + 500, () => {
            if (sent || Date.now() < began + when.atMs) return
            sent = true
            send()
          })
        }, 10)
      }
    },
    [file, moment] as const,
  )
  await closed
  return own ? "own window" : "vault window"
}
