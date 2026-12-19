import fs from "node:fs"
import path from "node:path"
import { parse } from "yaml"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"

if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true") throw new Error("Linux Actions only")
const goal = "季節のワークショップを開く"
const project = "春の体験会を準備する"
const g = "Goals/" + goal + ".md"
const p = "Projects/" + project + ".md"
const room = "TaskChute/AI/Projects/" + project
const agents = room + "/AGENTS.md"
const memory = room + "/MEMORY.md"
const purpose = "身近な手作り体験を届ける。"
const line = "春の体験会を開く。"
const goalText = "---\nstatus: in-progress\n---\n\n## 目的\n\n" + purpose +
  "\n\n## 達成ライン\n\n" + line + "\n\n## メモ\n\n| 会場 | 備考 |\n| --- | --- |\n| 北公民館 | 要確認 |\n"
const projectHead = '---\nstatus: in-progress\ngoal: "[[Goals/' + goal + ']]"\nai_instructions: "[[' + room + '/AGENTS]]"\n---\n\n'
const originalPolicy = "体験内容と定員を決める。"
const projectText = projectHead + "## 概要\n\n春の体験会の告知と当日の運営準備をまとめる。\n\n## 方針\n\n" +
  originalPolicy + "\n\n## メモ\n\n- チラシの紙質は厚めにする予定。\n"
const agentText = "---\ntype: project-instructions\n---\n\n- 専門用語はかみ砕いて説明する。\n- 提案は3案以内に絞る。\n"
const memoryText = "## 前回の記録\n\n受付は入口に設置した。\n"
const notes = { [g]: goalText, [p]: projectText, [agents]: agentText, [memory]: memoryText }
const seedVault = { ...notes, [room + "/CLAUDE.md"]: "@AGENTS.md\n", [room + "/sources"]: null }
const dataDir = path.resolve(".github/lev-648-ci")
const cases = [
  ["goal", "advance", "goal-advance"],
  ["goal", "brainstorm", "goal-brainstorm"],
  ["project", "advance", "project-advance"],
  ["project", "brainstorm", "project-brainstorm-after-7d27240e"],
  ["project", "brainstorm", "project-brainstorm"],
] as const

function checkPrompt(prompt: string, language: string, kind: string, mode: string, vaultDir: string) {
  const ja = language === "ja"
  const isGoal = kind === "goal"
  const name = isGoal ? goal : project
  const label = isGoal ? "ゴール" : "プロジェクト"
  const subject = 'the TaskChute ' + kind + ' "' + name + '"'
  expect(prompt).toContain(ja
    ? "TaskChute の" + label + "「" + name + "」" + (mode === "advance" ? "を進めてください。" : "について壁打ちしてください。")
    : mode === "advance" ? "Move " + subject + " forward." : "Brainstorm " + subject + " with me.")
  expect(prompt).toContain(path.join(vaultDir, isGoal ? g : p))
  if (ja) {
    expect(prompt).toMatch(/結論.*表.*方針.*頼まれなくても.*ノートごとに.*箇所.*変更前.*変更後.*JSON で反映できる変更に限り、「ノートも書き換えますか？」/)
    expect(prompt).toMatch(/明示的に OK した変更だけ.*一部.*拒否・未回答.*入れない.*ほかの文は元のまま残す/)
    expect(prompt).toContain("変えない項目は入れない")
    expect(prompt).toContain("ノートやほかのファイルは自分で作らない・書き換えない・消さない。書いてよいのは案のファイルだけ")
    expect(prompt).toMatch(/ほかのノート.*書き換えるか聞かず.*手動.*キーを足さず.*更新したと言わない/)
    expect(prompt).toMatch(isGoal ? /メモ欄や表.*MEMORY\.md/ : /プロジェクトのメモリ.*つないだゴール/)
  } else {
    expect(prompt).toMatch(/conclusion.*table.*change of direction.*take the initiative.*each note.*section.*before and after.*Would you like me to update the note as well.*only for changes the proposal JSON supports/)
    expect(prompt).toMatch(/only changes I explicitly approve.*partial approval.*rejected or unanswered.*Preserve all other text/)
    expect(prompt).toContain("Omit unchanged fields")
    expect(prompt).toContain("Do not make, rewrite or delete notes or other files yourself. The proposal file is the only file you write.")
    expect(prompt).toMatch(/other notes.*do not offer to update.*manual.*Do not add keys.*claim you updated/)
    expect(prompt).toMatch(isGoal ? /notes section or tables.*MEMORY\.md/ : /project memory.*linked goal/)
  }
  if (isGoal) {
    expect(prompt).toMatch(/update\.purpose.*update\.successLine.*log/)
  } else {
    expect(prompt).toContain(path.join(vaultDir, agents))
    expect(prompt).toContain(path.join(vaultDir, memory))
    expect(prompt).toMatch(ja ? /update\.content.*update\.instructions.*どちらも frontmatter を除いた本文全体/
      : /update\.content.*update\.instructions.*For both fields, include only the full body without frontmatter/)
  }
  const example = JSON.parse(prompt.split("\x60\x60\x60json\n")[1].split("\n\x60\x60\x60")[0])
  expect(example.target).toEqual({ kind, name })
  expect(example.version).toBe(1)
  expect(example.tasks[0].date).toBe("YYYY-MM-DD")
  expect(example.update).toEqual(isGoal ? { purpose: "…", successLine: "…" } : { content: "…", instructions: "…" })
  const inbox = path.join(vaultDir, ".taskchute/inbox")
  const file = prompt.match(/\/\.taskchute\/inbox\/(proposal-\d+-[0-9a-f]+\.json)/)?.[1]
  expect(file).toBeTruthy()
  const dest = path.join(inbox, file!)
  expect(prompt).toContain(dest)
  return dest
}

function frontmatter(text: string) {
  return parse(text.split("---\n")[1])
}

for (const language of ["ja", "en"] as const) {
  test.describe(language, () => {
    test.use({ language, seedVault })
    for (const [kind, mode, sample] of cases) {
      const invalid = sample === "project-brainstorm"
      if (invalid && language === "en") continue
      test(sample + (invalid ? " rejects YAML and writes nothing" : " applies approved changes only"), async ({ obsidian }, info) => {
        const { page, vaultDir } = obsidian
        const version = await page.evaluate(() => require("electron").ipcRenderer.sendSync("version"))
        console.log("Obsidian", version)
        const capture = info.outputPath("prompt.txt")
        const fake = writeNodeCli(info.outputPath("bin"), "capture", [
          'require("node:fs").writeFileSync(' + JSON.stringify(capture) + ', process.argv.at(-1))',
          "setInterval(() => {}, 1000)",
        ].join("\n"))
        await enableAiTasks(page, fake, "terminal")
        await page.evaluate(id => {
          const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
          Object.assign(plugin.settings, {
            goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects",
            aiTaskEnabledHosts: ["claude"], aiTaskDefaultHost: "claude",
          })
        }, PLUGIN_ID)
        await page.waitForFunction(files => {
          const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
          return files.every(file => app.metadataCache.getCache(file)?.frontmatter)
        }, [g, p, agents])
        await openTaskChute(page)
        await page.locator(".taskchute-view-root .drawer-toggle").click()
        await page.locator('.taskchute-view-root .navigation-nav-item[data-section="tree"]').click()
        const row = page.locator(".goal-tree__row--" + kind, { hasText: kind === "goal" ? goal : project })
        await row.hover()
        await row.locator(".goal-tree__ai").click()
        const picker = page.locator(".ai-launch-picker")
        if (mode === "brainstorm") await picker.locator('[data-mode="brainstorm"]').click()
        await expect(picker.locator('[data-mode="' + mode + '"]')).toHaveAttribute("aria-pressed", "true")
        await picker.locator('[data-ai-start="claude"]').click()
        await expect.poll(() => fs.existsSync(capture) && fs.statSync(capture).size > 0, { timeout: 20000 }).toBe(true)
        const prompt = fs.readFileSync(capture, "utf8")
        const inbox = checkPrompt(prompt, language, kind, mode, vaultDir)
        const read = (f: string) => fs.readFileSync(path.join(vaultDir, f), "utf8")
        const list = (dir: string) => fs.existsSync(path.join(vaultDir, dir))
          ? fs.readdirSync(path.join(vaultDir, dir), { recursive: true }).filter(f => String(f).endsWith(".md")).sort() : []
        for (const [file, text] of Object.entries(notes)) expect(read(file)).toBe(text)
        expect(list("Goals")).toEqual([goal + ".md"])
        expect(list(TASK_FOLDER)).toEqual([])
        const raw = fs.readFileSync(path.join(dataDir, sample + ".json"))
        const proposal = JSON.parse(raw.toString())
        const expectedNotice = invalid ? 'AI の案の形が正しくないので作りませんでした：update.instructions cannot start with "---"'
          : language === "ja" ? "2 件を反映しました。" : "Applied 2."
        const notice = page.locator(".notice").filter({ hasText: expectedNotice })
        expect(fs.existsSync(inbox)).toBe(false)
        fs.writeFileSync(inbox, raw, { flag: "wx" })
        await expect(notice).toHaveText(expectedNotice, { timeout: 15000 })
        expect(fs.existsSync(inbox)).toBe(false)
        const expected = { ...notes }
        const goalFiles = [goal + ".md"]
        const tasks: string[] = []
        if (sample === "goal-advance") {
          const entry = proposal.log[0]
          expected[g] = goalText.replace(purpose, proposal.update.purpose) + "\n- " + entry.date + " " + entry.text + "\n"
        } else if (sample === "goal-brainstorm") {
          expected[g] = goalText.replace(line, proposal.update.successLine)
          const child = proposal.goals[0]
          const children = list("Goals").filter(file => file !== goal + ".md")
          expect(children).toHaveLength(1)
          expect(children[0]).toContain("春の会場と日時を確定する.md")
          goalFiles.push(String(children[0]))
          const body = read("Goals/" + children[0])
          expect(body).toContain(child.purpose)
          expect(body).toContain(child.successLine)
          expect(frontmatter(body).parent_goal).toContain(goal)
          expect(frontmatter(body).due).toBe(child.due)
        } else if (!invalid) {
          const policy = proposal.update.content.split("## 方針\n\n")[1].split("\n\n## メモ")[0]
          expect(policy).not.toBe(originalPolicy)
          expected[p] = projectText.replace(originalPolicy, policy)
          if (mode === "advance") {
            const task = proposal.tasks[0]
            tasks.push(task.name + ".md")
            const body = read(TASK_FOLDER + "/" + tasks[0])
            expect(body).toContain("# " + task.name)
            expect(frontmatter(body)).toMatchObject({ target_date: "2026-12-22", project: "[[" + project + "]]" })
          } else {
            expected[agents] += "- 初心者向けに持ち物と安全面の注意を必ず添える。\n"
          }
        }
        for (const [file, text] of Object.entries(expected)) expect(read(file), file).toBe(text)
        expect(list("Goals")).toEqual(goalFiles.sort())
        expect(list(TASK_FOLDER)).toEqual(tasks)
        expect(list("Projects")).toEqual([project + ".md"])
        const result = { version, language, sample, expectedNotice, goalFiles, tasks, files: Object.fromEntries(
          Object.keys(expected).map(file => [file, read(file)])) }
        fs.writeFileSync(path.join(process.env.OUT!, language + "-" + sample + ".json"), JSON.stringify(result, null, 2))
        console.log("Validated prompt, inbox removal, notice and note contents:", language, sample)
      })
    }
  })
}
