import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-320, LEV-508: past agent sessions of the vault's folder, in the list of
// chats, and gone on with. Obsidian gets a home folder of its own,
// so the test never touches the real ~/.claude, ~/.codex or ~/.cursor.
test.use({ isolatedHome: true })

const jsonl = (...lines: unknown[]) => lines.map((line) => JSON.stringify(line)).join("\n") + "\n"

function write(file: string, content: string, mtime: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  fs.utimesSync(file, mtime, mtime)
}

/** What each Claude Code session says halfway through, away from its first and last messages. */
const MIDDLE: Record<string, string> = {
  "11111111-1111-4111-8111-111111111111": "粗大ごみの回収を予約する",
}

/** Sessions of Claude Code, Codex and Cursor in the vault, and one elsewhere. */
function writeSessions(home: string, vault: string) {
  const now = Date.now() / 1000
  const claude = (id: string, cwd: string, title: string, ask: string, age: number) =>
    write(
      path.join(home, ".claude", "projects", "p", `${id}.jsonl`),
      jsonl(
        { type: "user", cwd, message: { role: "user", content: ask } },
        { type: "ai-title", aiTitle: title },
        // Mid-conversation: only full-text search finds what is said here.
        { type: "user", cwd, message: { role: "user", content: `Also: ${MIDDLE[id] ?? "nothing else"}` } },
        { type: "assistant", cwd, message: { role: "assistant", content: [{ type: "text", text: "Noted." }] } },
        { type: "assistant", cwd, message: { role: "assistant", content: [{ type: "text", text: `Answered: ${ask}` }] } },
      ),
      now - age,
    )
  claude("11111111-1111-4111-8111-111111111111", vault, "引っ越しの準備", "やることを洗い出して", 60)
  claude("22222222-2222-4222-8222-222222222222", vault, "デプロイの失敗を調べる", "ステージングのデプロイが失敗した", 3600)
  claude("33333333-3333-4333-8333-333333333333", path.join(home, "elsewhere"), "関係ないプロジェクト", "hello", 120)
  fs.mkdirSync(path.join(home, "elsewhere"), { recursive: true })

  const codexId = "01a11df0-5a7f-7a90-a802-5ac63ec161ae"
  write(path.join(home, ".codex", "session_index.jsonl"), jsonl({ id: codexId, thread_name: "README の要約" }), now - 7200)
  write(
    path.join(home, ".codex", "sessions", "2026", "10", "09", `rollout-2026-10-09T08-54-13-${codexId}.jsonl`),
    jsonl(
      { type: "session_meta", payload: { id: codexId, cwd: vault } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "README.md を読んで" }] } },
    ),
    now - 7200,
  )
  write(
    path.join(home, ".cursor", "chats", "w", "44444444-4444-4444-8444-444444444444", "meta.json"),
    JSON.stringify({ schemaVersion: 1, hasConversation: true, cwd: vault, updatedAtMs: (now - 10800) * 1000 }),
    now - 10800,
  )
}

const rows = (page: Page) => page.locator(".ai-chat__row[data-session]")
const rowTitles = (page: Page) => page.locator(".ai-chat__row[data-session] .nav-file-title-content")

async function openHistory(page: Page) {
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await expect(page.locator(".ai-chat__list")).toBeVisible()
}

test("lists the vault's sessions of every agent, searches them, archives and restores", async ({ obsidian, home }) => {
  const { page } = obsidian
  const vault = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
  writeSessions(home!, vault)
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await openTaskChute(page)
  await openHistory(page)

  // Newest first; the session that ran elsewhere is not listed.
  await expect(rowTitles(page)).toHaveText(["引っ越しの準備", "デプロイの失敗を調べる", "README の要約", path.basename(vault)])
  await expect(rows(page).locator(".ai-chat__row-meta > span:first-of-type")).toHaveText(["Claude Code", "Claude Code", "Codex", "Cursor"])

  // Search: every word, in the title or anywhere in the conversation.
  await page.locator(".ai-chat__list-nav").getByRole("button", { name: "Search" }).click()
  await page.locator(".ai-chat__list-search input").fill("ステージング デプロイ")
  await expect(rowTitles(page)).toHaveText(["デプロイの失敗を調べる"])
  await page.locator(".ai-chat__list-search input").fill("粗大ごみ 予約")
  await expect(rowTitles(page)).toHaveText(["引っ越しの準備"])
  await expect(rows(page).first().locator(".ai-chat__row-snippet")).toContainText("粗大ごみの回収を予約する")
  await page.locator(".ai-chat__list-search input").fill("")
  await expect(rows(page)).toHaveCount(4)

  // Archive: off the list, into the archived view, and back.
  await rows(page).filter({ hasText: "引っ越しの準備" }).getByRole("button", { name: "Archive" }).click()
  await expect(rowTitles(page)).toHaveText(["デプロイの失敗を調べる", "README の要約", path.basename(vault)])
  await page.locator(".ai-chat__list-nav").getByRole("button", { name: "Archive" }).click()
  await expect(rowTitles(page)).toHaveText(["引っ越しの準備"])
  await rows(page).filter({ hasText: "引っ越しの準備" }).getByRole("button", { name: "Take out of the archive" }).click()
  await page.locator(".ai-chat__list-nav").getByRole("button", { name: "Archive" }).click()
  await expect(rows(page)).toHaveCount(4)
})

test("a past chat opens to be read, and goes on as a chat of its own once a message is sent", async ({ obsidian, home }) => {
  const { page } = obsidian
  const vault = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
  writeSessions(home!, vault)
  const agent = writeFakeAgent(home!, {
    turns: [[reply("Booked.")]],
    past: {
      "11111111-1111-4111-8111-111111111111": [
        { sessionUpdate: "user_message_chunk", content: { type: "text", text: "やることを洗い出して" } },
        { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking" } },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Pack, then clean." } },
      ],
    },
  })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await openHistory(page)
  const runs = () =>
    page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getRuns(): Array<{ host: string; taskPath: string; taskName: string; cwd?: string }> } }
      return plugin.aiTaskManager.getRuns().map((run) => ({ host: run.host, taskPath: run.taskPath, taskName: run.taskName, cwd: run.cwd }))
    }, PLUGIN_ID)

  await rows(page).filter({ hasText: "引っ越しの準備" }).click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Pack, then clean.", { timeout: 20_000 })
  await expect(page.locator(".ai-chat__work > summary")).toHaveText("Thoughts")
  // Reading starts nothing.
  expect(await runs()).toEqual([])

  await page.locator(".ai-chat__input").fill("Book the van")
  await page.locator(".ai-chat__input").press("Enter")
  await expect(page.locator(".ai-chat__reply")).toHaveText(["Pack, then clean.", "Booked."], { timeout: 20_000 })
  expect(agent.messages()).toEqual(["Book the van"])
  expect(await runs()).toEqual([{ host: "claude", taskPath: "", taskName: "引っ越しの準備", cwd: vault }])
  expect(agent.starts().slice(-1)[0]).toMatchObject({ taskId: null, runId: null })
  // One chat in the list, not the running one and the past one.
  await page.locator(".ai-chat__toggle-list").click()
  await expect(page.locator(".ai-chat__row:visible", { hasText: "引っ越しの準備" })).toHaveCount(1)
})

// LEV-686: what Claude Code wrote down itself is read from its file.
test("a past chat is read without its AI, which starts with the first message", async ({ obsidian, home }) => {
  const { page } = obsidian
  const vault = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
  const ids = ["77777777-7777-4777-8777-777777777777", "88888888-8888-4888-8888-888888888888"]
  const said = ["Pack, then clean.", "Water them on Monday."]
  ids.forEach((id, index) =>
    write(
      path.join(home!, ".claude", "projects", "p", `${id}.jsonl`),
      jsonl(
        { type: "user", uuid: `${index}-a`, parentUuid: null, cwd: vault, message: { role: "user", content: `Question ${index}` } },
        { type: "assistant", uuid: `${index}-b`, parentUuid: `${index}-a`, cwd: vault, message: { id: `m${index}`, role: "assistant", content: [{ type: "text", text: said[index] }] } },
        { type: "ai-title", aiTitle: `Chat ${index}` },
      ),
      Date.now() / 1000 - 60 * (index + 1),
    ),
  )
  const agent = writeFakeAgent(home!, { turns: [[reply("Booked.")]] })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await openHistory(page)

  for (const index of [0, 1, 0]) {
    await rows(page).filter({ hasText: `Chat ${index}` }).click()
    await expect(page.locator(".ai-chat__user-text")).toHaveText(`Question ${index}`)
    await expect(page.locator(".ai-chat__reply")).toHaveText(said[index])
    await expect(page.locator(".ai-chat__working")).toHaveCount(0)
    await page.locator(".ai-chat__toggle-list").click()
  }
  expect(agent.starts()).toEqual([])

  await rows(page).filter({ hasText: "Chat 0" }).click()
  await page.locator(".ai-chat__input").fill("Book the van")
  await page.locator(".ai-chat__input").press("Enter")
  await expect(page.locator(".ai-chat__user-text")).toHaveText(["Question 0", "Book the van"])
  await expect(page.locator(".ai-chat__reply")).toHaveText([said[0], "Booked."], { timeout: 20_000 })
  expect(agent.starts()).toHaveLength(1)
  expect(agent.messages()).toEqual(["Book the van"])
})

// LEV-592: a session file also changes when nobody talks in it. The list is
// ordered by, and shows, when the user or the agent last said something.
test.describe("the session talked in last comes first", () => {
  test.use({ language: "ja" })

  test("a report written to minutes ago but last talked in days ago stays below", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    const vault = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
    const now = Date.now()
    const MINUTE = 60_000
    const DAY = 24 * 60 * MINUTE
    const iso = (ms: number) => new Date(ms).toISOString()
    const claude = (id: string, title: string, talkedAt: number, writtenAt: number, ...after: unknown[]) =>
      write(
        path.join(home!, ".claude", "projects", "p", `${id}.jsonl`),
        jsonl(
          { type: "ai-title", aiTitle: title },
          { type: "user", cwd: vault, message: { role: "user", content: `${title}をお願い` }, timestamp: iso(talkedAt - MINUTE) },
          { type: "assistant", cwd: vault, message: { role: "assistant", content: [{ type: "text", text: "できました。" }] }, timestamp: iso(talkedAt) },
          ...after,
        ),
        writtenAt / 1000,
      )
    // Talked in three days ago; the CLI wrote a line to it 33 minutes ago.
    claude("55555555-5555-4555-8555-555555555555", "日報を書く", now - 3 * DAY, now - 33 * MINUTE, {
      type: "system",
      subtype: "turn_duration",
      timestamp: iso(now - 33 * MINUTE),
    })
    claude("66666666-6666-4666-8666-666666666666", "引っ越しの準備", now - 2 * 60 * MINUTE, now - 2 * 60 * MINUTE)
    const codexId = "01a11df0-5a7f-7a90-a802-5ac63ec161ae"
    write(path.join(home!, ".codex", "session_index.jsonl"), jsonl({ id: codexId, thread_name: "README の要約" }), now / 1000)
    write(
      path.join(home!, ".codex", "sessions", "2026", "10", "09", `rollout-2026-10-09T08-54-13-${codexId}.jsonl`),
      jsonl(
        { timestamp: iso(now - 2 * DAY), type: "session_meta", payload: { id: codexId, cwd: vault } },
        { timestamp: iso(now - DAY), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "README.md を読んで" }] } },
        { timestamp: iso(now - 10 * MINUTE), type: "event_msg", payload: { type: "token_count" } },
      ),
      (now - 10 * MINUTE) / 1000,
    )
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await openTaskChute(page)
    await openHistory(page)
    await expect(rows(page)).toHaveCount(3)

    await page.locator(".ai-chat__list").screenshot({ path: testInfo.outputPath("session-list.png") })
    await expect(rowTitles(page)).toHaveText(["引っ越しの準備", "README の要約", "日報を書く"])
    await expect(page.locator(".ai-chat__row-meta > :last-child")).toHaveText(["2 時間前", "昨日", "3 日前"])
    await expect(page.locator(".ai-chat__age:visible")).toHaveText("過去1週間")
  })
})
