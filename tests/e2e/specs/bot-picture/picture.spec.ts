import { expect, test } from "../../fixtures"
import { botView } from "../../helpers/bots"
import { reply } from "../../helpers/fakeAgent"
import { box, button, click, delivered, kept, middle, observe, restart, right, row, say, start, stopRun } from "../../helpers/botPicture"

test.use({ isolatedHome: true })
test.setTimeout(120_000)
const first = "Initial question"
const image = "Please check this picture"
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

for (const exit of ["reload", "window", "kill"] as const) {
  test("picture in a Bot chat on the right after crash and " + exit, async ({ obsidian, home }) => {
    const op = "e-" + exit
    const page = obsidian.page
    const agent = await start(page, home!, { turns: [[reply("Ready.")], [{ crash: "forced agent exit" }], [reply("Continued.")]] })
    await say(middle(page), first)
    const session = await delivered(agent, first)
    await expect(middle(page).locator(".ai-chat__reply")).toHaveText("Ready.")
    await expect(middle(page).locator(".ai-chat__working")).toHaveCount(0)
    await stopRun(page, session)
    await click(botView(page).locator(".bot-view__row[data-project] .bot-view__open:visible", { hasText: "Course site" }))
    await expect(middle(page)).toHaveCount(0)
    const chat = await right(page, session)
    await click(button(chat.locator(".ai-chat__toolbar:visible"), "Add"))
    const [picker] = await Promise.all([
      page.waitForEvent("filechooser"),
      click(page.locator(".menu-item:visible", { hasText: "Add image" })),
    ])
    await picker.setFiles({ name: "sketch.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
    await expect(chat.locator(".ai-chat__attachments")).toBeVisible()
    await say(chat, image)
    expect(await delivered(agent, image)).toBe(session)
    const prompts = agent.received().filter(entry => entry.method === "session/prompt")
    expect(prompts[1].params.prompt).toContainEqual(expect.objectContaining({ type: "image", data: pixel }))
    const counts = { [first]: 1, [image]: 1 }
    await expect(chat.locator(".ai-chat__card.is-interrupted:visible")).toBeVisible()
    await observe(op, "crashed", chat, agent, counts)
    const back = await right(await restart(obsidian, agent, exit))
    const resume = button(back.locator(".ai-chat__card.is-interrupted:visible"), "Continue")
    await expect(resume).toBeVisible()
    await observe(op, "restored", back, agent, counts)
    await click(resume)
    await expect(back.locator(".ai-chat__reply:visible").last()).toHaveText("Continued.", { timeout: 20_000 })
    await observe(op, "continued", back, agent, counts)
    if (process.env.DEVICE_BUILD === "baseline") {
      await expect(row(back, image)).toHaveCount(0)
      await expect(box(back)).toHaveValue(exit === "reload" ? "" : image)
      await observe(op, "end", back, agent, counts)
      return
    }
    await expect(box(back)).toHaveValue("")
    await kept(back, image, "Delivery unconfirmed")
    await expect(row(back, image)).toContainText("Images were not saved. Attach them again before sending.")
    await expect(button(row(back, image), "Resend")).toHaveCount(0)
    await observe(op, "end", back, agent, counts)
  })
}
