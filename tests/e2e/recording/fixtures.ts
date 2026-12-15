import fs from "node:fs"
import path from "node:path"
import { test as base, expect } from "@playwright/test"
import { type ObsidianLanguage, type ObsidianSession, launchObsidian } from "../obsidian/launch"
import { REPO_ROOT } from "../obsidian/paths"
import { Recorder } from "./recorder"

export { expect }

/** Finished recordings land here (gitignored), one folder per scenario. */
export const RECORDINGS_DIR = path.join(REPO_ROOT, "e2e-results", "recordings")

interface Fixtures {
  /** Obsidian's UI language. Recordings are for Japanese readers by default. */
  language: ObsidianLanguage
  /** On by default: Obsidian gets a fresh, empty home folder (see `home`). Off, it refuses to start. */
  isolatedHome: boolean
  /** That home folder, when isolatedHome is on. */
  home: string | undefined
  /** Files to put into the vault before Obsidian opens it (see LaunchOptions.seedVault). */
  seedVault: Record<string, string | null> | undefined
  /** A fresh Obsidian with the built plugin loaded. */
  obsidian: ObsidianSession
  /** Captions, narration, pointing and clicking; see Recorder. */
  recorder: Recorder
}

function slug(title: string): string {
  return title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "recording"
}

export const test = base.extend<Fixtures>({
  language: ["ja", { option: true }],

  isolatedHome: [true, { option: true }],

  seedVault: [undefined, { option: true }],

  // For scenarios that read the user's own files (the agent CLIs' session
  // folders): the recording shows prepared ones, never the recorder's.
  home: async ({ isolatedHome }, use, testInfo) => {
    if (!isolatedHome) {
      await use(undefined)
      return
    }
    const dir = testInfo.outputPath("home")
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    await use(dir)
  },

  obsidian: async ({ language, home, seedVault }, use, testInfo) => {
    const obsidianExecutable = process.env.TASKCHUTE_E2E_OBSIDIAN
    if (!obsidianExecutable) throw new Error("global-setup did not locate Obsidian")
    const session = await launchObsidian({
      workDir: testInfo.outputPath("run"),
      language,
      home,
      obsidianExecutable,
      ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
      appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
      seedVault,
    })
    try {
      await use(session)
    } finally {
      // close() also stops AI runs and the terminal broker.
      await session.close()
    }
  },

  // The scenario's title names the output: test("ai-link-sync", …) writes
  // e2e-results/recordings/ai-link-sync/ai-link-sync.mp4.
  recorder: async ({ obsidian }, use, testInfo) => {
    const name = slug(testInfo.title)
    const recorder = new Recorder(obsidian.page, path.join(RECORDINGS_DIR, name), name)
    await use(recorder)

    // A recording of a run that went wrong is worse than none.
    if (testInfo.status !== testInfo.expectedStatus || !recorder.started) return
    expect(obsidian.errors, "console errors / uncaught exceptions in Obsidian").toEqual([])
    const result = await recorder.finish()
    console.log(
      `[record] ${path.relative(REPO_ROOT, result.video)} ` +
        `(${result.duration.toFixed(1)} s, ${result.narrated ? "narrated" : "captions only"})`,
    )
  },
})
