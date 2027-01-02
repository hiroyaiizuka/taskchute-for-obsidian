import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRunLogStatuses, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { checkComposer } from "../../helpers/chatComposer"
import { reloadWindow } from "../../helpers/reloadWindow"
import { createNotes } from "../../helpers/vault"

// LEV-508: an AI task is a chat in the right sidebar. Its task runs until the
// person stops it, whatever the AI does meanwhile.

const TASK = `${TASK_FOLDER}/Draft the page.md`

async function startTask(page: Page, cli: string): Promise<void> {
  await enableAiTasks(page, cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
}

async function say(page: Page, text: string): Promise<void> {
  const input = page.locator(".ai-chat__input")
  await input.fill(text)
  await input.press("Enter")
}

const replies = (page: Page) => page.locator(".ai-chat__reply")

test("Send and Stop stay equally inset in the sidebar composer", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Ready.")], [reply("Reviewing."), "until-stopped"]] })
  await startTask(page, agent.cli)
  await expect(replies(page)).toHaveText("Ready.", { timeout: 20_000 })
  await page.evaluate(() => {
    ;(window.app.workspace as unknown as { rightSplit: { setSize(width: number): void } }).rightSplit.setSize(500)
  })
  await checkComposer(page.locator(".mod-right-split .ai-chat__chat"), agent)
})

test("a task's prompt opens a chat that is talked in, stopped, and gone on with", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, {
    turns: [
      [{ update: { sessionUpdate: "tool_call", toolCallId: "read", title: "Read notes.md", kind: "read", status: "completed" } }, reply("Here is **a draft**.")],
      [reply("Working on it."), { update: { sessionUpdate: "tool_call", toolCallId: "next", title: "Read Next.md", kind: "read", status: "in_progress" } }, "until-stopped"],
      [reply("Shortened.")],
    ],
  })
  await startTask(page, agent.cli)

  await expect(page.locator(".mod-right-split .ai-chat__name")).toHaveText("Draft the page")
  await expect(page.locator(".ai-chat__user-text")).toHaveText("Draft it.")
  await expect(replies(page).locator("strong")).toHaveText("a draft", { timeout: 20_000 })
  const summary = page.locator(".ai-chat__work > summary")
  await expect(summary).toHaveText("1 step")
  await expect(page.locator(".ai-chat__tool-title")).toBeHidden()
  await summary.click()
  await expect(page.locator(".ai-chat__tool-title")).toBeVisible()
  await expect(page.locator(".ai-chat__tool-title")).toHaveText("Read notes.md")

  // While the AI works, a message waits; after a stop it does not go out by itself.
  await say(page, "Longer")
  await expect(page.locator(".ai-chat__working")).toBeVisible()
  await expect(page.locator(".ai-chat__work > .ai-chat__working")).toHaveText("Reading Next.md…")
  await say(page, "Shorter")
  await expect(page.locator(".ai-chat__queued-text")).toHaveText("Shorter")
  await page.locator(".ai-chat__send").click()
  await expect(page.locator(".ai-chat__working")).toHaveCount(0)
  await expect(replies(page).last()).toHaveText("Working on it.")
  await expect(page.locator(".ai-chat__failure")).toHaveCount(0)
  expect(agent.messages()).toEqual(["Draft it.", "Longer"])
  expect(await rowState(taskRow(page, TASK)), "stopping a reply is not stopping the task").toBe("running")

  await page.getByRole("button", { name: "Send now" }).click()
  await expect(replies(page).last()).toHaveText("Shortened.")
  expect(agent.messages()).toEqual(["Draft it.", "Longer", "Shorter"])
  expect(agent.starts()).toHaveLength(1)

  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
  await expect.poll(() => aiRunLogStatuses(vaultDir)).toEqual({ [TASK]: "stopped" })

  // The chat is still on screen: going on with it runs its task again.
  await say(page, "One more thing")
  await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(4)
  await expect(page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK}"] .play-stop-button.stop`)).toHaveCount(1)
  const [first, second] = agent.starts()
  expect(second.cwd).toBe(first.cwd)
  expect(second.taskId, "the note got a taskId to be started by").not.toBeNull()
  expect(agent.received().filter(({ method }) => method === "session/new")).toHaveLength(1)
})

test("a waiting message reaches the AI while it works", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { steers: true, turns: [[reply("Adding up."), "until-stopped", reply("Compared with last week too.")]] })
  await startTask(page, agent.cli)
  await expect(replies(page)).toHaveText("Adding up.", { timeout: 20_000 })
  await say(page, "Compare with last week")
  await page.locator(".ai-chat__queued").getByRole("button", { name: "Send now" }).click()
  await expect(replies(page).last()).toHaveText("Compared with last week too.")
  await expect(page.locator(".ai-chat__queued")).toHaveCount(0)
  await expect(page.locator(".ai-chat__user-text").last()).toHaveText("Compare with last week")
  await expect(page.locator(".ai-chat__working")).toHaveCount(0)
  expect(agent.received().filter(({ method }) => method === "session/cancel")).toEqual([])
  expect(agent.messages()).toEqual(["Draft it."])
})

test("a file and a folder are named with @ in the middle of a message, with the keys only", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Drafted.")], [reply("Compared.")]] })
  await startTask(page, agent.cli)
  await expect(replies(page)).toHaveText("Drafted.", { timeout: 20_000 })
  await page.evaluate(async () => {
    const vault = window.app.vault as unknown as {
      createFolder(path: string): Promise<unknown>
      create(path: string, data: string): Promise<unknown>
    }
    await vault.createFolder("Sales data")
    await vault.create("Sales data/july.csv", "a,b")
  })

  const input = page.locator(".ai-chat__input")
  const menu = page.locator(".ai-chat__slash:not(.is-hidden)")
  await input.fill("")
  await input.pressSequentially("mail me@sales")
  await expect(menu, "an address names no file").toHaveCount(0)

  // Files TaskChute wrote are not what the user opened last.
  await input.fill("")
  await input.pressSequentially("@")
  await expect(menu).toContainText("july.csv")
  await expect(menu).not.toContainText(".json")

  await input.fill("")
  await input.pressSequentially("この表を@sales")
  await expect(menu.locator(".is-selected .ai-chat__slash-title")).toHaveText("Sales data")
  await input.press("Tab")
  await expect(menu.locator(".ai-chat__slash-title")).toHaveText(["july.csv"])
  await input.press("Enter")
  await expect(input).toHaveValue("この表を@july.csv ")
  await input.pressSequentially("with @sales")
  await input.press("Enter")
  await expect(menu).toHaveCount(0)
  await expect(page.locator(".ai-chat__attachments .ai-chat__attachment-name")).toHaveText(["july.csv", "Sales data"])

  // The list closes for good with Escape, and Enter sends.
  await input.pressSequentially("and @sales")
  await expect(menu).toBeVisible()
  await input.press("Escape")
  await input.pressSequentially(" d")
  await expect(menu).toHaveCount(0)
  await input.press("Enter")
  await expect(replies(page).last()).toHaveText("Compared.")
  const prompt = agent.received().filter(({ method }) => method === "session/prompt").at(-1)!.params as {
    prompt: Array<{ type: string; name?: string; uri?: string }>
  }
  expect(prompt.prompt.filter(({ type }) => type === "resource_link").map(({ name }) => name)).toEqual(["july.csv", "Sales data"])
})

test("a waiting message can be taken back while a reply is written, and a reply loads nothing", async ({ obsidian, home }) => {
  const { page } = obsidian
  const pieces = Array.from({ length: 200 }, (_, index) => [reply(`${index} `), { waitMs: 30 }]).flat()
  const agent = writeFakeAgent(home!, {
    turns: [[reply("![secret](https://example.invalid/x.png) <img src='https://example.invalid/y.png'>")], [...pieces, reply("End.")]],
  })
  await startTask(page, agent.cli)
  await expect(replies(page)).toHaveText("!secret <img src='https://example.invalid/y.png'>", { timeout: 20_000 })
  await expect(replies(page).locator("img")).toHaveCount(0)

  await say(page, "Write")
  await expect(replies(page)).toHaveCount(2)
  await say(page, "Not this")
  await page.locator(".ai-chat__queued").getByRole("button", { name: "Remove" }).click()
  await expect(replies(page).last()).toContainText("End.", { timeout: 30_000 })
  expect(agent.messages()).toEqual(["Draft it.", "Write"])
})

test("what is being written stays when another AI is chosen for a new chat", async ({ obsidian, home }) => {
  const { page } = obsidian
  writeFakeAgent(home!, { host: "cursor" })
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await page.locator(".ai-chat__list").getByRole("button", { name: "New chat" }).first().click()
  await page.locator(".ai-chat__input").fill("A long question")
  await page.locator(".ai-chat-model-picker__trigger").click()
  const picker = page.getByRole("dialog", { name: "Choose AI model" })
  await picker.getByRole("button", { name: "Cursor" }).click()
  await picker.getByRole("button", { name: "Apply" }).click()
  await expect(page.locator(".ai-chat__input")).toHaveAttribute("placeholder", "Message Cursor")
  await expect(page.locator(".ai-chat__input")).toHaveValue("A long question")
})

test("the AI asks in the chat before it does something, and waits for the answer", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[{ ask: "Publish the page" }, reply("Published.")], [{ ask: "Delete the page" }, reply("Kept.")]] })
  await startTask(page, agent.cli)

  const card = page.locator(".ai-chat__card", { hasText: "Publish the page" })
  await card.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 20_000 })
  await expect(replies(page)).toHaveText("Published.")
  await expect(card.getByRole("button")).toHaveCount(0)

  await say(page, "Remove it")
  await page.locator(".ai-chat__card", { hasText: "Delete the page" }).getByRole("button", { name: "Do not allow" }).click()
  await expect(replies(page).last()).toHaveText("Kept.")
  expect(agent.answers()).toEqual(["allow", "reject"])
})

test("a chat whose agent ended goes on in the same conversation", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("One.")], [{ crash: "out of memory" }], [reply("Back.")]] })
  await startTask(page, agent.cli)
  await expect(replies(page)).toHaveText("One.", { timeout: 20_000 })

  await say(page, "Two")
  const card = page.locator(".ai-chat__card.is-interrupted")
  await expect(card).toContainText("out of memory")
  expect(await rowState(taskRow(page, TASK))).toBe("running")
  await card.getByRole("button", { name: "Continue" }).click()

  await expect(replies(page)).toHaveText(["One.", "Back."], { timeout: 20_000 })
  await expect(card).toHaveCount(0)
  const opened = agent.received().filter(({ method }) => method.startsWith("session/") && !method.endsWith("prompt"))
  expect(opened.map(({ method }) => method)).toEqual(["session/new", "session/load"])
})

test("a signed-out AI is signed in from the chat, and the first message goes out then", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { signedIn: false })
  await startTask(page, agent.cli)

  const card = page.locator(".ai-chat__card.is-sign-in")
  await expect(card).toBeVisible({ timeout: 20_000 })
  expect(agent.messages()).toEqual([])
  writeFakeAgent(home!)
  await card.getByRole("button", { name: "Sign in" }).click()

  await expect(replies(page)).toHaveText("Done.", { timeout: 20_000 })
  expect(agent.messages()).toEqual(["Draft it."])
  await expect(card).toHaveCount(0)
})

test("what is missing is named in the chat, with its command in the setup window, and the chat goes on once it is there", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!)
  const adapter = path.join(home!, ".local", "bin", process.platform === "win32" ? "claude-agent-acp.js" : "claude-agent-acp")
  const saved = fs.readFileSync(adapter)
  fs.rmSync(adapter)
  fs.rmSync(path.join(home!, "AppData"), { recursive: true, force: true })
  await startTask(page, agent.cli)

  const card = page.locator(".ai-chat__card.is-setup")
  await expect(card).toContainText("ACP adapter was not found on this computer.", { timeout: 30_000 })
  await card.getByRole("button", { name: "Open setup" }).click()
  const setup = page.locator(".modal.ai-setup")
  await expect(setup.locator('[data-item="adapter"] code')).toHaveText("npm install -g @agentclientprotocol/claude-agent-acp", { timeout: 30_000 })
  // One thing is solved after another: the rest waits without a word.
  await expect(setup.locator('[data-item="start"]')).toHaveClass(/is-waiting/)
  await expect(setup.locator('[data-item="start"]')).toHaveText("Start")

  fs.writeFileSync(adapter, saved, { mode: 0o755 })
  if (process.platform === "win32") writeFakeAgent(home!)
  await setup.getByRole("button", { name: "Check again" }).click()
  await expect(setup.locator(".ai-setup__item.is-ok")).toHaveCount(5, { timeout: 30_000 })
  await page.keyboard.press("Escape")
  await expect(replies(page)).toHaveText("Done.", { timeout: 20_000 })
  expect(agent.messages()).toEqual(["Draft it."])
})

test("narrow, the pane shows the list or a chat; wide, both side by side", async ({ obsidian, home }) => {
  const { page } = obsidian
  await startTask(page, writeFakeAgent(home!).cli)
  const [list, chat] = [".ai-chat__list", ".ai-chat__chat"].map((selector) => page.locator(selector))
  const back = page.locator(".ai-chat").getByRole("button", { name: "Show the list" })
  const resize = (width: number) =>
    page.evaluate((size) => {
      ;(window.app.workspace as unknown as { rightSplit: { setSize(width: number): void } }).rightSplit.setSize(size)
    }, width)

  await expect(replies(page)).toHaveText("Done.", { timeout: 20_000 })
  await expect(list).toBeHidden()
  await back.click()
  await expect(chat).toBeHidden()
  await list.locator(".ai-chat__row:visible", { hasText: "Draft the page" }).click()
  await expect(chat).toBeVisible()

  await resize(720)
  await expect(list).toBeVisible()
  await expect(chat).toBeVisible()
  await expect(back).toBeHidden()
  await resize(320)
  await expect(list).toBeHidden()
})

test("after Obsidian reloads, the chat is kept to be gone on with and its task is still running", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("One.")], [reply("Two.")]] })
  await startTask(page, agent.cli)
  await expect(replies(page)).toHaveText("One.", { timeout: 20_000 })

  await reloadWindow(page)
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("running")
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: TASK, status: "interrupted" }])
})
