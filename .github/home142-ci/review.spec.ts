import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"

if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true") throw new Error("Linux Actions only")
const en = process.env.UI_LANG === "en"
const goal = en ? "Seasonal workshops" : "季節のワークショップを開く"
const project = en ? "Spring workshop" : "春の体験会を準備する"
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

const before = process.env.VERSION === "before"
const media = (name: string) => path.join(process.env.OUT!, name + ".png")
for (const language of ["ja", "en"] as const) {
  if (language !== process.env.UI_LANG) continue
  const ja = language === "ja"
  const policy = ja ? "定員は12名です。" : "Limit attendance to 12."
  const change = ja ? "定員は8名です。" : "Limit attendance to 8."
  const body = (ja ? "## 春の体験会\n会場は北公民館です。\n" : "## Spring workshop\nVenue: North Hall.\n") + policy
  const intro = ja ? "## 案内文のルール\n- 短い文で書く。\n- 会場の地図を添える。" :
    "## Invitations\n- Use short sentences.\n- Include a map."
  const extra = ja ? "- 持ち物を明記する。" : "- List what to bring."
  const agentHead = "---\ntype: project-instructions\n---\n\n"
  const notes = { [g]: goalText, [p]: projectHead + body + "\n", [agents]: agentHead + intro + "\n", [memory]: "## History\n" }
  const seedVault = { ...notes, [room + "/CLAUDE.md"]: "@AGENTS.md\n", [room + "/sources"]: null }
  const cases = process.env.SUITE === "failures"
    ? ["stop-remove","two-tasks","rules-failure","repeat","memo",...(before ? [] : ["exit","collision","stop-create"])]
    : ["partial","goal","goal-brainstorm","tasks",...(before ? ["both"] : ["both","stale-note","stale-rules","mixed","cancel","reload",...(ja ? ["close","esc","backdrop","deselect"] : [])])]
  test.describe(language, () => {
    test.use({ language, seedVault })
    for (const sample of cases) {
      test(sample, async ({ obsidian }, info) => {
        const kind = sample.startsWith("goal") ? "goal" : "project"
        const mode = sample === "partial" || sample === "goal-brainstorm" ? "brainstorm" : "advance"
        const { page, vaultDir } = obsidian
        await page.setViewportSize({ width: 1120, height: 860 })
        const version = await page.evaluate(() => require("electron").ipcRenderer.sendSync("version"))
        console.log("Obsidian", version)
        expect(version).toBe("1.13.7")
        const stop = info.outputPath("stop")
        const capture = info.outputPath("prompt.txt")
        const fake = writeNodeCli(info.outputPath("bin"), "capture", [
          'require("node:fs").writeFileSync(' + JSON.stringify(capture) + ', process.argv.at(-1))',
          'setInterval(() => { if (require("node:fs").existsSync(' + JSON.stringify(stop) + ')) process.exit(0) }, 100)',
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

        const file = prompt.match(/\/\.taskchute\/inbox\/(proposal-tc-task-[\w-]+-\d+-[0-9a-f]+\.json)/)?.[1]
        expect(file).toBeTruthy()
        const inbox = path.join(vaultDir, ".taskchute/inbox", file!)
        expect(prompt).toContain(inbox)
        if (!before) {
          expect(prompt).toContain(ja ? "ノートも書き換えますか？" : "Would you like me to update the note as well?")
          expect(prompt).toContain(ja ? "明示的に OK した" : "only changes I explicitly approve")
          console.log("Captured", language, kind, mode, file)
        }
        const read = (f: string) => fs.readFileSync(path.join(vaultDir, f), "utf8")
        const expected = { ...notes }
        const check = () => {
          for (const [file, text] of Object.entries(expected)) expect(read(file), file).toBe(text)
        }
        check()
        const task = "会場を予約する"
        const withTask = sample === "mixed" || sample === "tasks"
        const update = { content: body.replace(policy, change), instructions: intro + "\n" + extra }
        const proposal = {
          version: 1, target: { kind, name: kind === "goal" ? goal : project },
          tasks: withTask ? [{ name: task, date: "2026-12-22" }] : [],
          update: kind === "goal" ? { purpose: "春の体験会を楽しむ。" } : sample === "tasks" ? undefined : update,
        }
        const modal = page.locator(".taskchute-proposal-confirm")
        const notice = (n: number) => page.locator(".notice").filter({ hasText: ja ? n + " 件を反映しました。" : "Applied " + n + "." })
        const shot = async (name: string) => page.screenshot({ path: media(language + "-" + name) })
        const openResults = async () => {
          await page.evaluate(async ([p, agents]) => {
            const ws = (window.app as any).workspace
            ws.leftSplit.collapse()
            ws.rightSplit.collapse()
            const left = ws.getLeaf("tab")
            const show = async (leaf, file) => leaf.setViewState({ type: "markdown", state: { file, mode: "preview" }, active: true })
            await show(left, p)
            const right = ws.createLeafBySplit(left, "vertical")
            await show(right, agents)
            for (const leaf of ws.getLeavesOfType("markdown")) {
              if (leaf !== left && leaf !== right) leaf.detach()
            }
            ws.setActiveLeaf(right)
          }, [p, agents])
          await page.waitForTimeout(650)
          await expect(page.locator(".markdown-preview-view:visible").filter({hasText: expected[p].includes(change) ? change : policy}).first()).toBeVisible()
          await expect(page.locator(".markdown-preview-view:visible").filter({hasText: ja ? "短い文で書く" : "Use short sentences"}).first()).toBeVisible()
        }
        if (process.env.SUITE === "failures") {
          const filename = ".taskchute/inbox/" + file!
          const sidecar = inbox.replace(/\.json$/, ".written.json")
          const keys = () => fs.existsSync(sidecar) ? JSON.parse(fs.readFileSync(sidecar, "utf8")) : []
          const tasks = () => fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter(f => f.endsWith(".md")).sort()
          const initialTasks = tasks()
          expect(initialTasks).toHaveLength(1)
          const first = { name: "First", memo: "Bring notes" }
          const plan = { ...proposal, tasks: [first, ...(["two-tasks","stop-create"].includes(sample) ? [{ name:"Next" }] : sample === "collision" ? [{ name: "FIRST" }] : [])],
            update: ["two-tasks", "memo", "collision", "stop-create"].includes(sample) ? undefined : update }
          const raw = JSON.stringify(plan)
          const send = () => fs.writeFileSync(inbox, raw)
          const firstPath = TASK_FOLDER + "/First.md"
          const save = async () => {
            await expect(modal).toBeVisible({ timeout: 18000 })
            await modal.locator('[data-field="content"]').check()
            await modal.locator('[data-field="instructions"]').check()
            await modal.locator("button.mod-cta").click()
          }
          const snapshot = (stage: string) => {
            const names = tasks()
            const result = {stage, version, sample, language, before, names, body: read(p), rules: read(agents),
              proposal: fs.existsSync(inbox) ? read(filename) : null, written: keys(),
              tasks: names.filter(name => !initialTasks.includes(name)).map(name => read(TASK_FOLDER + "/" + name))}
            fs.writeFileSync(path.join(process.env.OUT!, language + "-" + sample + "-" + stage + ".json"), JSON.stringify(result,null,2))
            console.log("Read back", language, sample, stage, names, keys(), result.proposal !== null)
          }
          await page.evaluate(([scenario, file, rules]) => {
            const v = (window.app as any).vault
            const a = v.adapter
            const w = window as any
            const create = v.create.bind(v)
            const process = v.process.bind(v)
            const remove = a.remove.bind(a)
            if (scenario === "stop-remove") a.remove = async (p: string,...args: any[]) => {
              if (p === file) await new Promise(resolve => { w.allowRemove = resolve })
              return remove(p,...args)
            }
            if (scenario === "stop-create") v.create = async (p: string,...args: any[]) => {
              if (p.endsWith("/First.md")) {
                v.create = create
                await new Promise(resolve => { w.allowCreate = resolve })
              }
              return create(p,...args)
            }
            if (scenario === "two-tasks") v.create = async (p: string,...args: any[]) => {
              if (p.endsWith("/Next.md")) {
                v.create = create
                w.triedNext = true
                throw new Error("First attempt to create Next")
              }
              return create(p,...args)
            }
            if (scenario === "rules-failure" || scenario === "memo") v.process = async (f: any,...args:any[]) => {
              if (f.path === (scenario === "rules-failure" ? rules : "") || (scenario === "memo" && f.path.endsWith("/First.md"))) {
                v.process = process
                w.interrupted = true
                throw new Error("Interrupted follow-up write")
              }
              return process(f,...args)
            }
          }, [sample, filename, agents])
          send()
          if (sample === "stop-remove") {
            if (before) await page.waitForFunction(() => !!(window as any).allowRemove)
            else await expect(modal).toBeVisible({timeout:18000})
            await page.evaluate(async id => (window.app as any).plugins.disablePlugin(id), PLUGIN_ID)
            await page.evaluate(() => (window as any).allowRemove?.())
            await page.waitForTimeout(600)
            expect(fs.existsSync(inbox)).toBe(!before)
            expect(tasks()).toEqual(before ? initialTasks : [...initialTasks,"First.md"].sort())
            if (!before) expect(read(filename)).toBe(raw)
            check()
          } else if (sample === "stop-create") {
            await page.waitForFunction(() => !!(window as any).allowCreate)
            await page.evaluate(async id => (window.app as any).plugins.disablePlugin(id), PLUGIN_ID)
            await page.evaluate(() => (window as any).allowCreate())
            await expect.poll(keys).toEqual(["task:first"])
            expect(tasks()).toEqual([...initialTasks,"First.md"].sort())
            expect(read(filename)).toBe(raw)
            snapshot("stopped")
            const manual = read(firstPath) + "\nManual edit\n"
            fs.writeFileSync(path.join(vaultDir,firstPath), manual)
            await page.evaluate(async id => (window.app as any).plugins.enablePlugin(id), PLUGIN_ID)
            const action = page.locator(".notice .taskchute-proposal-review").last()
            await expect(action).toBeVisible({timeout:15000})
            await action.click()
            await expect(modal.locator('[data-field="task-0"]')).toBeDisabled()
            await modal.locator('[data-field="task-1"]').check()
            await modal.locator("button.mod-cta").click()
            await expect.poll(() => fs.existsSync(inbox)).toBe(false)
            expect(keys()).toEqual(["task:first","task:next"])
            expect(read(firstPath)).toBe(manual)
            expect(tasks()).toEqual([...initialTasks,"First.md","Next.md"].sort())
          } else if (sample === "collision") {
            await expect(page.locator(".notice").filter({hasText:"FIRST"})).toBeVisible({timeout:15000})
            expect(tasks()).toEqual(initialTasks)
            expect(read(filename)).toBe(raw)
            expect(keys()).toEqual([])
          } else if (sample === "exit") {
            await expect(modal).toBeVisible({timeout:18000})
            fs.writeFileSync(stop, "stop")
            await expect(modal).toHaveCount(0,{timeout:30000})
            await expect.poll(keys).toEqual(["task:first"])
            expect(read(filename)).toBe(raw)
            check()
          } else if (sample === "two-tasks") {
            await page.waitForFunction(() => !!(window as any).triedNext)
            await expect.poll(keys).toEqual(["task:first"])
            await page.waitForTimeout(1900)
            expect(tasks()).toEqual([...initialTasks, "First.md"].sort())
            expect(fs.existsSync(inbox)).toBe(!before)
            if (!before) expect(read(filename)).toBe(raw)
            snapshot("failed")
            send()
            await expect.poll(keys, {timeout:15000}).toEqual(["task:first", "task:next"])
            await expect.poll(() => fs.existsSync(inbox)).toBe(false)
            expect(tasks()).toEqual([...initialTasks, "First.md", "Next.md"].sort())
          } else if (sample === "rules-failure") {
            if (!before) await save()
            await page.waitForFunction(() => !!(window as any).interrupted)
            await expect.poll(keys).toContain("task:first")
            expect(read(p)).toBe(projectHead + update.content + "\n")
            expect(read(agents)).toBe(notes[agents])
            expect(fs.existsSync(inbox)).toBe(!before)
            if (!before) {
              expect(read(filename)).toBe(raw)
              expect(keys()).toEqual(["task:first",expect.stringMatching(/^update:content:/)])
            }
          } else if (sample === "memo") {
            if (before) await page.waitForFunction(() => !!(window as any).interrupted)
            await expect.poll(() => fs.existsSync(sidecar)).toBe(true)
            await expect.poll(() => fs.existsSync(inbox)).toBe(false)
            expect(keys()).toEqual(before ? [] : ["task:first"])
            snapshot("initial")
            send()
            await expect.poll(() => fs.existsSync(inbox)).toBe(false)
            await expect.poll(keys).toEqual(["task:first"])
            expect(tasks().length).toBe(initialTasks.length + (before ? 2 : 1))
            if (!before) {
              expect(read(firstPath)).toContain("Bring notes")
              expect(read(firstPath)).toContain('project: "[[' + project + ']]"')
            }
          } else {
            if (!before) await save()
            await expect.poll(keys).toContain("task:first")
            await expect.poll(() => fs.existsSync(inbox)).toBe(false)
            const manual = ja ? "手書きの変更" : "Manual edit"
            fs.writeFileSync(path.join(vaultDir,p), projectHead + manual + "\n")
            fs.writeFileSync(path.join(vaultDir,agents), agentHead + manual + "\n")
            send()
            await expect.poll(() => fs.existsSync(inbox)).toBe(false)
            await page.waitForTimeout(1800)
            await expect(modal).toHaveCount(0)
            expect(tasks()).toEqual([...initialTasks,"First.md"].sort())
            expect(read(p)).toBe(projectHead + (before ? update.content : manual) + "\n")
            expect(read(agents)).toBe(agentHead + (before ? update.instructions : manual) + "\n")
            snapshot("repeated")
            if (!before) {
              fs.writeFileSync(inbox, JSON.stringify({...plan, update:{...update,content:"Revised text"}}))
              await expect(modal).toBeVisible({timeout:15000})
              await expect(modal.locator('[data-field="instructions"]')).toHaveCount(0)
              await modal.locator('[data-field="content"]').check()
              await modal.locator("button.mod-cta").click()
              await expect.poll(() => read(p)).toBe(projectHead + "Revised text\n")
              expect(read(agents)).toBe(agentHead + manual + "\n")
            }
          }
          snapshot("final")
          return
        }
        fs.writeFileSync(inbox, JSON.stringify(proposal), { flag: "wx" })
        const taskPath = TASK_FOLDER + "/" + task + ".md"
        if (kind === "goal" || sample === "tasks" || before) {
          await expect(notice(kind === "project" && sample !== "tasks" ? 2 : 1)).toBeVisible({ timeout: 15000 })
          await expect(modal).toHaveCount(0)
          if (kind === "goal") expected[g] = goalText.replace(purpose, proposal.update!.purpose!)
          if (sample === "partial" || sample === "both") {
            expected[p] = projectHead + update.content + "\n"
            expected[agents] = agentHead + update.instructions + "\n"
          }
        } else {
          await expect(modal).toBeVisible({timeout: 15000})
          await expect(modal.locator(".modal-title")).toHaveText(ja ? "プロジェクトの変更を確認" : "Review project changes")
          await expect(modal.locator(".taskchute-proposal-confirm__path")).toHaveText([p, agents])
          await expect(modal.locator("del")).toHaveText([policy])
          await expect(modal.locator("ins")).toHaveText([change, extra])
          const content = modal.locator('input[data-field="content"]')
          const instructions = modal.locator('input[data-field="instructions"]')
          const save = modal.locator(".taskchute-proposal-confirm__footer button.mod-cta")
          const cancel = modal.locator(".taskchute-proposal-confirm__footer button:not(.mod-cta)")
          await expect(content).not.toBeChecked()
          await expect(instructions).not.toBeChecked()
          await expect(save).toBeDisabled()
          if (withTask) expect(read(taskPath)).toContain("# " + task)
          check()
          if (sample === "partial") {
            await page.waitForTimeout(500)
            await shot("initial")
            await modal.screenshot({ path: media(language + "-review") })
          }
          if (sample !== "partial" || ja) await content.check()
          if (sample !== "partial" || !ja) await instructions.check()
          await expect(save).toBeEnabled()
          check()
          if (sample === "partial" || sample === "both") {
            if (sample === "partial") {
              await save.hover()
              await shot("selected")
              await page.mouse.down()
              await shot("pressed")
              await page.mouse.up()
            } else await save.click()
            await expect(notice(sample === "both" ? 2 : 1)).toBeVisible()
            if (sample === "both" || ja) expected[p] = projectHead + update.content + "\n"
            if (sample === "both" || !ja) expected[agents] = agentHead + update.instructions + "\n"
          } else if (sample === "close") {
            // Obsidian 1.13.7's native X is visible at the top right of the dialog.
            const box = await modal.boundingBox()
            const x = box!.x + box!.width - 26
            const y = box!.y + 20
            console.log("Close control", await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.parentElement?.className, [x, y]))
            await page.mouse.click(x, y)
          } else if (sample === "esc") await page.keyboard.press("Escape")
          else if (sample === "backdrop") await page.locator(".modal-bg").last().click({position: {x: 10, y: 10}})
          else if (sample === "reload") {
            await page.evaluate(async id => {
              await (window.app as any).plugins.disablePlugin(id)
              await (window.app as any).plugins.enablePlugin(id)
            }, PLUGIN_ID)
          } else if (sample.startsWith("stale")) {
            const changed = sample === "stale-note" ? p : agents
            expected[changed] += "External edit\n"
            fs.writeFileSync(path.join(vaultDir, changed), expected[changed])
            await save.click()
            await expect(page.locator(".notice").filter({ hasText: ja ? "ノートが変更されたか" : "The note changed" })).toBeVisible()
          } else {
            if (sample === "deselect") {
              await content.uncheck()
              await instructions.uncheck()
              await expect(save).toBeDisabled()
            }
            await cancel.click()
          }
          await expect(modal).toHaveCount(0)
          await page.waitForTimeout(600)
        }
        const retained = !before && (sample === "partial" || sample.startsWith("stale") || sample === "reload")
        await expect.poll(() => fs.existsSync(inbox)).toBe(retained)
        if (retained) expect(fs.readFileSync(inbox, "utf8")).toBe(JSON.stringify(proposal))
        if (withTask) expect(read(taskPath)).toContain("# " + task)
        check()
        if (sample === "partial") {
          await openResults()
          await shot(before ? "before" : "result")
          check()
        }
        fs.writeFileSync(path.join(process.env.OUT!, language + "-" + sample + ".json"), JSON.stringify({
          version, language, sample, before, proposal, files: Object.fromEntries(Object.keys(notes).map(f => [f, read(f)])),
          task: withTask ? read(taskPath) : null,
        }, null, 2))
        console.log("Verified on disk:", language, sample)
      })
    }
  })
}
