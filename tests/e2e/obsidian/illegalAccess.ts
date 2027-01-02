import type { BrowserContext } from "@playwright/test"

// On Linux, Obsidian itself now and then throws "illegal access" just after its settings window
// closes, with no plugin installed as well (32 of 360 closings). Counted, not a failure.
// It arrives with no name and no origin (all 15 looked at); a string thrown by the plugin has the
// origin plugin:taskchute-plus. The stack cannot tell them apart: it is empty for any string.
// A promise rejected with that string can lack an origin as well; launch.ts makes those fail the test.

/** The settings in a window of their own. A window with notes in it is never taken for that one. */
export const SETTINGS_WINDOW = "body:not(:has(.workspace-leaf)) .vertical-tab-content"

const LIMIT_MS = 100

export interface ClosedWindow {
  isSettings: boolean
  closedAt: number
}

export interface ReportedError {
  platform: NodeJS.Platform
  /** An uncaught error of the page, or a console.error line. */
  source: "pageerror" | "error"
  message: string
  /** What stands before the message: "TaskChute" for a thrown "TaskChute: illegal access". */
  name: string
  stack: string
  /** Where it was thrown; an empty url at 0:0 when Chromium gives no trace. */
  location: { url: string; line: number; column: number }
  at: number
  /** The windows closed so far in this run of Obsidian. */
  closedWindows: readonly ClosedWindow[]
}

/** Whether this is Obsidian's own "illegal access". Every condition has to hold; anything else fails the test. */
export function isObsidiansIllegalAccess(error: ReportedError): boolean {
  return (
    error.platform === "linux" &&
    error.source === "pageerror" &&
    error.message === "illegal access" &&
    error.name === "" &&
    error.stack === "" &&
    error.location.url === "" &&
    error.location.line === 0 &&
    error.location.column === 0 &&
    error.closedWindows.some(({ isSettings, closedAt }) => {
      const elapsed = error.at - closedAt
      return isSettings && elapsed >= 0 && elapsed <= LIMIT_MS
    })
  )
}

/** The windows that close from now on. What a window holds is looked at while it is open. */
export function watchClosedWindows(context: BrowserContext): readonly ClosedWindow[] {
  const closedWindows: ClosedWindow[] = []
  context.on("page", (opened) => {
    let isSettings = false
    opened.waitForSelector(SETTINGS_WINDOW, { state: "attached", timeout: 0 }).then(
      () => (isSettings = true),
      // Closed without ever showing the settings.
      () => undefined,
    )
    opened.once("close", () => closedWindows.push({ isSettings, closedAt: performance.now() }))
  })
  return closedWindows
}
