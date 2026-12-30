import { execFileSync, spawn } from "node:child_process"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"
import { allChats } from "./actions"
import { chat, Evidence, group, instrument, more, out, save, version, wait, x11 } from "./observe"
import { note, projects } from "./projects"
import { arrange, windows } from "./windows"

test.use({ isolatedHome: true, language: "en" })

function record() {
  const video = path.join(out, "sample-fake-ai.mp4")
  const started = Date.now()
  const recorder = spawn("ffmpeg", [
    "-loglevel", "error", "-f", "x11grab", "-video_size", "2880x1080", "-framerate", "8",
    "-i", process.env.DISPLAY!, "-an", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22",
    "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-g", "16", video,
  ], { stdio: ["pipe", "ignore", "inherit"] })
  const done = new Promise<number | null>(resolve => {
    recorder.on("error", () => resolve(null))
    recorder.on("close", code => resolve(code))
  })
  return async () => {
    const stopped = Date.now()
    if (recorder.exitCode === null && recorder.stdin.writable) recorder.stdin.end("q\n")
    if (await done !== 0) throw Error("Video capture failed")
    const duration = Number(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video,
    ], { encoding: "utf8" }))
    if (!(duration > 1)) throw Error("Empty capture")
    save("capture", { started, stopped, duration, sample: true, fakeAI: true })
    if (duration * 1000 + 3000 < stopped - started) throw Error("Capture ended before the last action")
  }
}

function classify(message: string) {
  if (message.includes("[Project] Could not open command center")) return "project-open"
  if (message.includes("[Project] Could not save pin")) return "pin-save"
  if (message.includes("Timeout") || message.includes("timed out")) return "timeout"
  if (message.includes("has been closed")) return "closed"
  if (message.includes("pageerror")) return "page-error"
  return "other"
}

async function prepare(page: Page, home: string, stage: (step: string) => void) {
  stage("startup")
  const startup = await page.evaluate(() => {
    const plugin = window.app.plugins.plugins["taskchute-plus"] as {
      bots?: { store: { loaded: boolean; onChange(fn: () => void): () => void } }
    }
    const store = plugin.bots?.store
    const timing = { time: Date.now(), loaded: store?.loaded, firstLoaded: store?.loaded ? Date.now() : null }
    Object.assign(window, { menuStartup: timing })
    if (store && !store.loaded) {
      const stop = store.onChange(() => {
        if (store.loaded) {
          timing.firstLoaded = Date.now()
          stop()
        }
      })
    }
    return timing
  })
  save("startup", startup)
  stage("fake-agent")
  const agent = writeFakeAgent(home, { turns: [[reply("Sample reply")]] })
  await enableAiTasks(page, agent.cli)
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins["taskchute-plus"] as {
      settings: object; saveSettings(): Promise<void>
    }
    Object.assign(plugin.settings, { projectsFolder: "Projects", projectBoardView: "board" })
    await plugin.saveSettings()
  })
  stage("sample-notes")
  await createNotes(page, { "Projects/Zeta.md": note(1), "Projects/Alpha.md": note(1), "Projects/Quiet.md": note(1) })
  stage("open-chat")
  await openTaskChute(page)
  await page.evaluate(() => window.app.commands.executeCommandById("taskchute-plus:open-session-history"))
  const pane = chat(page)
  const add = pane.locator(".ai-chat__list-heading").getByRole("button", { name: "New chat" })
  for (const project of ["Zeta", "Alpha"]) {
    stage("seed-" + project)
    await add.click()
    await page.locator(".menu .menu-item", { hasText: project }).click()
    const input = pane.locator(".ai-chat__input:visible")
    await input.fill("Sample " + project)
    await input.press("Enter")
    await expect(pane.locator(".ai-chat__reply:visible")).toHaveText("Sample reply", { timeout: 20000 })
    if (!await pane.locator(".ai-chat__list").isVisible()) await pane.locator(".ai-chat__back:visible").click()
    await group(page, project).waitFor({ state: "visible" })
  }
  expect(agent.messages()).toHaveLength(2)
  stage("instrument")
  await instrument(page)
  return { startup, agent }
}

test("project menu " + version, async ({ obsidian, home }) => {
  const { page } = obsidian
  let phase = "fixture"
  const stage = (step: string) => {
    phase = step
    save("preparation", { version, phase, time: Date.now() })
  }
  const { startup, agent } = await prepare(page, home!, stage).catch(async (error: unknown) => {
    const failure = { version, phase, category: "preparation", reason: classify(String(error)), errors: obsidian.errors.map(classify) }
    save("preparation", failure)
    try {
      await page.screenshot({ path: path.join(out, "sample-preparation.png"), timeout: 5000 })
    } catch (captureError) {
      save("preparation", { ...failure, captureFailure: classify(String(captureError)) })
    }
    throw error
  })
  stage("ready")
  const e = new Evidence(page, agent)
  save("started", { sample: true, fakeSeedPrompts: 2, version })
  const stop = version === "final" ? record() : undefined
  try {
    await e.step("overview", async () => {
      e.mainId = x11("getactivewindow")
      arrange(e.mainId, 10)
      await wait(500)
      await allChats(page)
      const initial = await e.snap("headings", true)
      const timing = await page.evaluate(() => (window as unknown as { menuStartup: typeof startup }).menuStartup)
      e.record({ timing, firstMenuAfterMs: initial.time - startup.time, loaded: initial.loaded })
      e.check(await more(page).isVisible() === (version !== "base"), "unexpected right menu availability")
    })
    await windows(e)
    await projects(e)
    await e.step("end", async () => {
      await wait(700)
      await e.snap("final")
      e.record({ consoleErrors: obsidian.errors.length, categories: obsidian.errors.map(classify) })
      e.check(obsidian.errors.length === 0, "Obsidian console errors")
    })
  } finally {
    if (stop) await e.step("video", stop)
    save("complete", { issues: e.failures, unobserved: e.unobserved, sentAfterSetup: agent.messages().length - 2,
      consoleCategories: obsidian.errors.map(classify) })
  }
  expect(e.failures).toEqual([])
})
