
// Item 260, throwaway: appended to the head of edit-goal.spec.ts (its helpers), run on the product before and after.
// Made-up notes only. It records what happens and asserts only that the scene was set up; the PR's own test judges.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

test.use({ language: "ja" })
test.setTimeout(120_000)

const MEDIA = process.env.HOME260_MEDIA ?? ""
const GOAL = `${GOALS}/星空観察会の案内ページ.md`
const CODE = ["- ```sh", "  npm run dev", "  ```"]
const NOTE = [
  "---", "status: todo", "---",
  "## 目的", "", "案内ページを公開して、参加者を集める。", ...CODE, "",
  "## 達成ライン", "", "10人が申し込む。", "",
  "## メモ", "", "会場は丘の上の公園。", "",
  "## 参考", "", "雨の日は、次の週に延ばす。", "",
]

function startRecording(name: string): () => Promise<void> {
  const file = path.join(MEDIA, `${name}.mp4`)
  const child = spawn(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-f", "x11grab", "-framerate", "12", "-video_size", "1280x800", "-i", `${process.env.DISPLAY}+0,0`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "24", "-movflags", "+faststart", file],
    { stdio: ["pipe", "ignore", "inherit"] },
  )
  const ended = new Promise<void>((resolve) => child.on("exit", () => resolve()))
  return async () => {
    child.stdin.write("q")
    await ended
  }
}

async function shot(page: Page, name: string): Promise<void> {
  fs.writeFileSync(path.join(MEDIA, `${name}.png`), await page.screenshot())
}

const fields = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLTextAreaElement>(".goals-view__detail-body textarea[data-section]")].map((el) => [el.dataset.section, el.value]),
    ),
  )

async function typeSlowly(page: Page, text: string): Promise<void> {
  for (const letter of text) {
    await page.keyboard.insertText(letter)
    await page.waitForTimeout(70)
  }
}

const withCode = (code: string[]) => [...NOTE.slice(0, 6), ...code, ...NOTE.slice(6 + CODE.length)]
// The list left at the start of the line half way: the note saves as it did before.
const LOOSE = withCode(["- 起動する", "  ```sh", "npm run dev", "  ```"])
// Pasted commands at the start of the line, with a blank line and a comment between them.
const PASTED = withCode(["- 起動する", "  ```sh", "npm ci", "", "# 起動", "npm run dev", "  ```"])
// Code indented with tabs, with a blank line inside.
const TABS = withCode(["- 起動する", "  ```sh", "\tnpm ci", "", "\tnpm run dev", "  ```"])
// A code block after the list holds a line that the earlier reading took for a heading: refused.
const UNCLEAR = withCode([...CODE, "", "```md", "## 見出しの例", "```"])
const SOURCES: Record<string, string[]> = { loose: LOOSE, pasted: PASTED, tabs: TABS, refuse: UNCLEAR }

for (const [name, edit] of Object.entries({
  replace: async (page: Page) => {
    await page.locator(".goals-view__text--purpose").click()
    await page.keyboard.press("Control+A")
    await page.waitForTimeout(700)
    await typeSlowly(page, "申し込みを受け付ける。")
  },
  sentence: async (page: Page) => {
    const purpose = page.locator(".goals-view__text--purpose")
    await purpose.click()
    // Select the first sentence alone, and type over it.
    await page.keyboard.press("Control+Home")
    await page.keyboard.press("Shift+End")
    await page.waitForTimeout(700)
    await typeSlowly(page, "申し込みを受け付ける。")
  },
  success: async (page: Page) => {
    await page.locator(".goals-view__text--successLine").click()
    await page.keyboard.press("Control+A")
    await page.waitForTimeout(700)
    await typeSlowly(page, "申し込みを受け付ける。")
  },
  loose: async (page: Page) => {
    await page.locator(".goals-view__text--purpose").click()
    await page.keyboard.press("Control+A")
    await page.waitForTimeout(700)
    await typeSlowly(page, "申し込みを受け付ける。")
  },
  pasted: async (page: Page) => {
    await page.locator(".goals-view__text--purpose").click()
    await page.keyboard.press("Control+A")
    await page.waitForTimeout(700)
    await typeSlowly(page, "申し込みを受け付ける。")
  },
  tabs: async (page: Page) => {
    await page.locator(".goals-view__text--purpose").click()
    await page.keyboard.press("Control+A")
    await page.waitForTimeout(700)
    await typeSlowly(page, "申し込みを受け付ける。")
  },
  refuse: async (page: Page) => {
    await page.locator(".goals-view__text--purpose").click()
    await page.keyboard.press("Control+A")
    await page.waitForTimeout(700)
    await typeSlowly(page, "申し込みを受け付ける。")
  },
})) {
  const source = SOURCES[name] ?? NOTE
  test(`scene ${name}`, async ({ obsidian }) => {
    const { page } = obsidian
    await setGoals(page)
    await createNotes(page, { [GOAL]: source, [`${GOALS}/望遠鏡の手入れ.md`]: ["---", "status: todo", "---", ""] })
    await openGoalScreen(page)
    const stop = startRecording(name)
    await page.waitForTimeout(800)
    await page.locator(".goals-view__item", { hasText: "星空観察会" }).click()
    await expect(page.locator(".goals-view__name")).toHaveValue("星空観察会の案内ページ")
    await page.waitForTimeout(1500)
    const opened = await fields(page)
    await shot(page, `${name}-1-opened`)
    await edit(page)
    await page.waitForTimeout(500)
    await shot(page, `${name}-2-typed`)
    // Leave the field.
    await page.locator(".goals-view__name").click()
    const notice = page.locator(".notice", { hasText: /保存できませんでした|保存しませんでした/ })
    await expect
      .poll(async () => (await readNote(page, GOAL)).includes("申し込みを受け付ける。") || (await notice.count()) > 0)
      .toBe(true)
    await page.waitForTimeout(500)
    const notices = await notice.count()
    // A refused save may log one error by design; any other error still fails the scene.
    if (notices > 0) {
      expect(obsidian.errors.filter((line) => !/^\[error\] \[Goals\] Could not save the goal/.test(line))).toEqual([])
      obsidian.errors.splice(0)
    }
    await shot(page, `${name}-2b-left`)
    await page.waitForTimeout(1200)
    // Another goal, and back.
    await page.locator(".goals-view__item", { hasText: "望遠鏡" }).click()
    await expect(page.locator(".goals-view__name")).toHaveValue("望遠鏡の手入れ")
    await page.waitForTimeout(700)
    await page.locator(".goals-view__item", { hasText: "星空観察会" }).click()
    await expect(page.locator(".goals-view__name")).toHaveValue("星空観察会の案内ページ")
    await page.waitForTimeout(1500)
    const again = await fields(page)
    await shot(page, `${name}-3-again`)
    // The note itself.
    await page.locator(".goals-view__detail .goals-view__more").click()
    await page.locator(".menu .menu-item", { hasText: "ノートを開く" }).click()
    await expect(page.locator(".workspace-leaf.mod-active .cm-content")).toContainText("目的")
    await page.waitForTimeout(2500)
    await shot(page, `${name}-4-note`)
    await stop()
    fs.writeFileSync(
      path.join(MEDIA, `${name}.json`),
      JSON.stringify({ before: source.join("\n"), notices, opened, again, after: await readNote(page, GOAL) }, null, 1),
    )
  })
}
