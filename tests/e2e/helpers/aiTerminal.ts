import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "./aiTask"

// Reads what a run printed from the run's own buffer, which replays the
// terminal's output so far: there is no transcript file on Windows, and xterm
// draws on a canvas.

interface ManagerHandle {
  onTerminalData(runId: string, listener: (chunk: string) => void): () => void
}

const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const OSC_SEQUENCE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g")
const CSI_SEQUENCE = new RegExp(`${ESC}\\[[0-9;?<>=]*[ -/]*[@-~]`, "g")
const OTHER_ESCAPE = new RegExp(`${ESC}[()][0-9A-Za-z]|${ESC}[=>78MDEHc]`, "g")

/** Everything the run printed so far, escape sequences and spacing removed. */
export async function printed(page: Page, runId: string): Promise<string> {
  const raw = await page.evaluate(
    ([id, run]) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager?: ManagerHandle }).aiTaskManager
      let text = ""
      manager?.onTerminalData(run, (chunk) => {
        text += chunk
      })()
      return text
    },
    [PLUGIN_ID, runId] as const,
  )
  return raw.replace(OSC_SEQUENCE, "").replace(CSI_SEQUENCE, "").replace(OTHER_ESCAPE, "").replace(/\s+/g, "")
}

