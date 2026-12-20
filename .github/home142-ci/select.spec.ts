import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER } from "../../helpers/aiTask"

if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true") throw Error("Linux Actions only")
const before = process.env.VERSION === "before"
const out = process.env.OUT!
const file = ".taskchute/inbox/proposal-1797667200000-745ab.json"
const sidecar = file.replace(".json", ".written.json")

for (const language of ["ja", "en"] as const) {
  if (language !== process.env.UI_LANG) continue
  const ja = language === "ja"
  const name = ja ? "冬の星空観察会" : "Winter stargazing"
  const event = ja ? "星空観察会の案内" : "Event invitation"
  const goal = "Goals/" + name + ".md"
  const project = "Projects/" + event + ".md"
  const room = "TaskChute/AI/Projects/" + event
  const agents = room + "/AGENTS.md"
  const memory = room + "/MEMORY.md"
  const original = ja ? "冬の星座を紹介する。" : "Introduce winter constellations."
  const purpose = ja ? "参加者が自分でオリオン座を探せるようにする。" : "Help participants find Orion on their own."
  const line = ja ? "観察会を1回開く。" : "Host one stargazing evening."
  const next = ja ? "参加者10人がオリオン座を見つける。" : "Ten people find Orion."
  const g = "---\nstatus: in-progress\n---\n\n## " + (ja ? "目的" : "Purpose") + "\n\n" + original + "\n\n## " + (ja ? "達成ライン" : "Success line") + "\n\n" + line + "\n\n## " + (ja ? "メモ" : "Notes") + "\n"
  const p = '---\nstatus: in-progress\nai_instructions: "[[' + room + '/AGENTS]]"\n---\n\n'
  const a = "---\ntype: project-instructions\n---\n\n"
  const projectBody = ja ? "集合は午後7時です。" : "Meet at 7 pm."
  const newBody = ja ? "集合は午後6時です。" : "Meet at 6 pm."
  const rules = ja ? "場所を明記する。" : "Include the location."
  const updated = rules + (ja ? "\n防寒着を案内する。" : "\nRecommend warm clothing.")
  const one = ja ? "星図を印刷する" : "Print the maps"
  const two = ja ? "双眼鏡を借りる" : "Borrow binoculars"
  const notes = { [goal]: g, [project]: p + projectBody + "\n", [agents]: a + rules + "\n", [memory]: "## History\n" }
  test.describe(language, () => {
    test.use({ language, seedVault: { ...notes, [room + "/CLAUDE.md"]: "@AGENTS.md\n", [room + "/sources"]: null } })
    const cases = before ? ["select", "project"] : ja ? ["select", "project", "retry", "cancel", "close", "esc", "backdrop", "reload", "stale-note", "stale-file", "stale-rules", "stale-record", "unknown"] : ["select", "project"]
    const reasons = new Map([
      ["missing", ja ? "設定したフォルダに宛先のノートが見つかりません。" : "No matching note was found in the configured folder."],
      ["duplicate", ja ? "同名のノートが複数あり、宛先を特定できません。" : "More than one note matches the destination."],
      ["noFolder", ja ? "宛先のフォルダを設定してください。" : "Set the destination folder before importing."],
      ["badRecord", ja ? "反映記録を読み取れません。変更はありません。" : "Could not read the application record. No changes were made."],
    ])
    if (!before) cases.push("instructions-first", "project-task", "stop-select", ...reasons.keys())
    for (const sample of cases) test(sample, async ({obsidian: {page, vaultDir}}) => {
      const actualVersion = await page.evaluate(() => require("electron").ipcRenderer.sendSync("version"))
      expect(actualVersion).toBe("1.13.7")
      await page.setViewportSize({width: 1180, height: 890})
      const isProject = sample === "project-task" || sample === "project" || sample === "stale-rules" || sample === "instructions-first"
      const dest = isProject ? project : goal
      const read = (f: string) => fs.readFileSync(path.join(vaultDir, f), "utf8")
      const exists = (f: string) => fs.existsSync(path.join(vaultDir, f))
      const write = (f: string, text: string) => fs.writeFileSync(path.join(vaultDir, f), text)
      const shots = (tag: string) => page.screenshot({path:path.join(out,"selective-" + language + "-" + tag + ".png")})
      const data = JSON.stringify({
        version: 1, target: {kind: isProject ? "project" : "goal", name: isProject ? event : sample === "unknown" ? "Missing" : name},
        tasks: ["retry","stop-select"].includes(sample) ? [{name:one,memo:"Bring notes"},{name:two}] : sample === "project-task" ? [{name:one,memo:"Bring notes"}] : [],
        update: ["retry","stop-select"].includes(sample) || sample === "project-task" ? undefined : isProject ? {content:newBody,instructions:updated} : {purpose,successLine:next},
      })
      await page.evaluate(async ([id, dest]) => {
        const app = window.app as any
        const plugin = app.plugins.plugins[id]
        Object.assign(plugin.settings,{goalFeatureEnabled:true,goalsFolder:"Goals",projectsFolder:"Projects"})
        await plugin.saveSettings()
        app.workspace.leftSplit.collapse()
        app.workspace.rightSplit.collapse()
        await app.workspace.getLeaf().setViewState({type:"markdown",state:{file:dest,mode:"preview"},active:true})
        await app.plugins.disablePlugin(id)
      }, [PLUGIN_ID, dest])
      await page.waitForTimeout(550)
      fs.mkdirSync(path.dirname(path.join(vaultDir,file)), {recursive:true})
      write(file,data)
      await page.evaluate(async id => {
        const app = window.app as any
        const seen = new Set<Element>()
        const observer = new MutationObserver(() => {
          for (const element of document.querySelectorAll(".taskchute-proposal-confirm")) seen.add(element)
        })
        observer.observe(document.body, {childList:true,subtree:true})
        ;(window as any).dialogs647 = () => seen.size
        await app.plugins.enablePlugin(id)
      }, PLUGIN_ID)
      await page.waitForTimeout(950)
      const review = page.locator(".notice .taskchute-proposal-review").last()
      const modal = page.locator(".taskchute-proposal-import")
      const field = (key: string) => modal.locator('input[data-field="' + key + '"]')
      const save = modal.locator('button.mod-cta')
      const expected = {...notes}
      const verify = () => {
        for (const [key,value] of Object.entries(expected)) expect(read(key),key).toBe(value)
      }
      const capture = () => fs.writeFileSync(path.join(out, language+"-"+sample+".json"), JSON.stringify({
        actualVersion, language, sample, files: Object.fromEntries(Object.keys(notes).map(key => [key,read(key)])),
        proposal: exists(file) ? read(file) : null, record: exists(sidecar) ? read(sidecar) : null,
      },null,2))
      verify()
      if (before) {
        await expect(review).toHaveCount(0)
        await expect(modal).toHaveCount(0)
        await shots(isProject ? "project-before" : "before")
        expect(read(file)).toBe(data)
        capture()
        return
      }
      await expect(review).toHaveText(ja ? "内容を確認して取り込む" : "Review proposal")
      if (sample === "select") await shots("notice")
      await review.click()
      await expect(modal).toBeVisible()
      await expect(save).toBeDisabled()
      await expect(modal.locator("input:checked")).toHaveCount(0)
      await expect(modal).toContainText(file)
      if (sample === "unknown") {
        await expect(modal.locator('[role="alert"]')).toBeVisible()
        await expect(modal.locator("input")).toHaveCount(0)
        verify()
        expect(read(file)).toBe(data)
        return
      }
      await expect(modal).toContainText(dest)
      const verifyTask = () => {
        const task = read(TASK_FOLDER + "/" + one + ".md")
        expect(task).toContain("Bring notes")
        expect(task).toContain(isProject ? 'project: "[[' + event + ']]"' : 'goal: "[[' + name + ']]"')
        fs.writeFileSync(path.join(out,language+"-"+sample+"-task.md"), task)
      }
      if (sample === "project-task") {
        await field("task-0").check()
        await save.click()
        await expect.poll(() => exists(file)).toBe(false)
        verifyTask()
        verify()
        capture()
        return
      }
      if (sample === "stop-select") {
        await page.evaluate(task => {
          const vault = (window.app as any).vault
          const original = vault.create.bind(vault)
          vault.create = async (p:string, ...args:any[]) => {
            if (p.endsWith("/"+task+".md")) {
              vault.create = original
              await new Promise(resolve => { (window as any).finishTask = resolve })
            }
            return original(p,...args)
          }
        },one)
        await field("task-0").check()
        await field("task-1").check()
        await save.click()
        await page.waitForFunction(() => !!(window as any).finishTask)
        await page.evaluate(async id => (window.app as any).plugins.disablePlugin(id), PLUGIN_ID)
        await page.evaluate(() => (window as any).finishTask())
        await expect.poll(() => exists(sidecar)).toBe(true)
        expect(JSON.parse(read(sidecar))).toEqual(["task:"+one.toLowerCase()])
        expect(read(file)).toBe(data)
        verifyTask()
        const first = TASK_FOLDER + "/" + one + ".md"
        const manual = read(first) + "\nManual edit\n"
        write(first,manual)
        await page.evaluate(async id => (window.app as any).plugins.enablePlugin(id), PLUGIN_ID)
        await expect(review).toBeVisible({timeout:15000})
        await review.click()
        await expect(field("task-0")).toBeDisabled()
        await field("task-1").check()
        await save.click()
        await expect.poll(() => exists(file)).toBe(false)
        expect(read(first)).toBe(manual)
        expect(fs.readdirSync(path.join(vaultDir,TASK_FOLDER)).filter(f=>f.endsWith(".md")).sort()).toEqual([one+".md",two+".md"].sort())
        verify()
        capture()
        return
      }
      if (sample === "retry") {
        await page.evaluate(task => {
          const vault = (window.app as any).vault
          const original = vault.create.bind(vault)
          let fail = true
          vault.create = async (p:string, ...args:any[]) => {
            if (fail && p.endsWith("/"+task+".md")) {
              fail = false
              throw new Error("Synthetic create failure")
            }
            return original(p,...args)
          }
        },two)
        await field("task-0").check()
        await field("task-1").check()
        await save.click()
        await expect.poll(() => exists(sidecar)).toBe(true)
        expect(read(file)).toBe(data)
        verifyTask()
        expect(JSON.parse(read(sidecar))).toEqual(["task:"+one.toLowerCase()])
        await expect(modal).toHaveCount(0)
        await review.click()
        await expect(field("task-0")).toBeDisabled()
        await field("task-1").check()
        await save.click()
        await expect.poll(() => exists(file)).toBe(false)
        expect(fs.readdirSync(path.join(vaultDir,TASK_FOLDER)).filter(f=>f.endsWith(".md")).sort()).toEqual([one+".md",two+".md"].sort())
        verify()
        capture()
        return
      }
      await expect(modal.locator("del")).toHaveText(isProject ? [projectBody] : [original,line])
      await expect(modal.locator("ins")).toHaveText(isProject ? [newBody,updated.split("\n")[1]] : [purpose,next])
      await page.waitForTimeout(550)
      if (sample === "select") await shots("initial")
      if (sample === "instructions-first") {
        await field("instructions").check()
        await save.click()
        await expect(modal).toHaveCount(0)
        expected[agents] = a + updated + "\n"
        verify()
        expect(read(file)).toBe(data)
        const first = JSON.parse(read(sidecar))
        expect(first).toEqual([expect.stringMatching(/^update:instructions:/)])
        console.log(language, "instructions saved, original body retained", first, read(project), read(agents))
        await review.click()
        await expect(field("instructions")).toBeDisabled()
        await expect(field("content")).toBeEnabled()
        await expect(save).toBeDisabled()
        await field("content").check()
        await save.click()
        await expect(modal).toHaveCount(0)
        await expect.poll(() => exists(file)).toBe(false)
        expected[project] = p + newBody + "\n"
        verify()
        const complete = JSON.parse(read(sidecar))
        expect(complete).toEqual([...first, expect.stringMatching(/^update:content:/)])
        expect(await page.evaluate(() => (window as any).dialogs647())).toBe(2)
        console.log(language, "body saved, proposal complete", complete, read(project), read(agents))
        capture()
        return
      }
      await field(isProject ? "content" : "purpose").check()
      if (isProject) await field("instructions").check()
      await expect(save).toBeEnabled()
      verify()
      const reason = reasons.get(sample)
      if (reason) {
        // Move the original outside the configured folder to make the target disappear.
        const moved = "Other/" + name + ".md"
        const extra = "Goals/Other/" + name + ".md"
        await page.evaluate(async ([id, sample, dest, moved, extra]) => {
          const app = window.app as any
          const vault = app.vault
          if (sample === "missing") {
            await vault.createFolder("Other")
            await vault.rename(vault.getAbstractFileByPath(dest), moved)
          } else if (sample === "duplicate") {
            await vault.createFolder("Goals/Other")
            await vault.create(extra, "Second note\n")
          } else if (sample === "noFolder") {
            app.plugins.plugins[id].settings.goalsFolder = ""
          }
        }, [PLUGIN_ID, sample, dest, moved, extra])
        if (sample === "badRecord") write(sidecar, "{")
        if (sample === "missing") {
          delete expected[goal]
          expected[moved] = g
        }
        if (sample === "duplicate") expected[extra] = "Second note\n"
        await save.click()
        await expect(modal).toHaveCount(0)
        const notice = page.locator(".notice .taskchute-proposal-notice").last()
        await expect(notice).toHaveText(reason + "\n" + file)
        await expect(notice).toBeVisible()
        console.log(language, sample, await notice.textContent())
        await page.waitForTimeout(400)
        verify()
        if (sample === "missing") expect(exists(goal)).toBe(false)
        expect(read(file)).toBe(data)
        if (sample === "badRecord") expect(read(sidecar)).toBe("{")
        else expect(exists(sidecar)).toBe(false)
        return
      }
      if (sample === "select" || sample === "project") {
        await save.hover()
        await shots(isProject ? "project-modal" : "modal")
        await page.mouse.down()
        if (!isProject) await shots("pressed")
        await page.mouse.up()
        await expect(modal).toHaveCount(0)
        await expect.poll(() => exists(sidecar)).toBe(true)
        expect(await page.evaluate(() => (window as any).dialogs647())).toBe(1)
        if (isProject) {
          expected[project] = p + newBody + "\n"
          expected[agents] = a + updated + "\n"
          await expect.poll(() => exists(file)).toBe(false)
          expect(JSON.parse(read(sidecar))).toHaveLength(2)
          verify()
          await page.waitForTimeout(950)
          await shots("project-result")
        } else {
          expected[goal] = g.replace(original,purpose)
          verify()
          expect(read(file)).toBe(data)
          expect(JSON.parse(read(sidecar))).toHaveLength(1)
          await expect(page.locator(".markdown-preview-view:visible").first()).toContainText(purpose)
          await page.waitForTimeout(650)
          await shots("result")
          await review.click()
          await expect(field("purpose")).toBeDisabled()
          await expect(field("successLine")).toBeEnabled()
          await expect(save).toBeDisabled()
          await page.waitForTimeout(500)
          await shots("retry")
          await field("successLine").check()
          await save.click()
          await expect.poll(() => exists(file)).toBe(false)
          expected[goal] = expected[goal].replace(line,next)
          verify()
          expect(JSON.parse(read(sidecar))).toHaveLength(2)
        }
        capture()
        return
      }
      if (sample === "cancel") await modal.locator(".taskchute-proposal-confirm__footer button:not(.mod-cta)").click()
      if (sample === "esc") await page.keyboard.press("Escape")
      if (sample === "close") {
        const box = (await modal.boundingBox())!
        await page.mouse.click(box.x+box.width-26, box.y+20)
      }
      if (sample === "backdrop") await page.locator(".modal-bg").last().click({position:{x:10,y:10}})
      if (sample === "reload") await page.evaluate(async id => {
        const plugins = (window.app as any).plugins
        await plugins.disablePlugin(id)
        await plugins.enablePlugin(id)
      },PLUGIN_ID)
      if (sample.startsWith("stale")) {
        if (sample === "stale-file") write(file,data+" ")
        else if (sample === "stale-record") write(sidecar,"[]")
        else {
          const changed = isProject ? agents : goal
          expected[changed] += "Edited outside\n"
          write(changed,expected[changed])
        }
        await save.click()
        await expect(page.locator(".notice").filter({hasText:"最新の内容"})).toBeVisible()
      }
      await expect(modal).toHaveCount(0)
      await page.waitForTimeout(400)
      verify()
      expect(read(file)).toBe(sample === "stale-file" ? data+" " : data)
      if (sample === "stale-record") expect(read(sidecar)).toBe("[]")
      else expect(exists(sidecar)).toBe(false)
      capture()
    })
  })
}
