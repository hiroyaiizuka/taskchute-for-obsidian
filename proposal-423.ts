// Appended to the helpers of record-ai-sessions-as-tasks.spec.ts by home179-media-423.yml.
// SCENE=before runs main, SCENE=after runs the PR commit. The vault, the CLI and the failures are samples.
const BEFORE = process.env.SCENE === "before"
const TEXT = {
  ja: {
    goal: "体験会を開く",
    project: "体験会",
    body: "## 概要\n\n- 日時: 1月16日 14時\n- 定員: 12名\n",
    newBody: "## 概要\n\n- 日時: 1月16日 14時\n- 定員: 8名\n",
    rules: "- 案内文は「です・ます」で書く\n- 参加費を必ず書く\n",
    newRules: "- 案内文は「です・ます」で書く\n- 参加費を必ず書く\n- 持ち物を書く\n",
    task: "会場に電話する",
    added: "- 受付: 13時30分から",
    legacy: "案内文の決まり",
  },
  en: {
    goal: "Run a trial class",
    project: "Trial class",
    body: "## Overview\n\n- Date: January 16, 2 pm\n- Seats: 12\n",
    newBody: "## Overview\n\n- Date: January 16, 2 pm\n- Seats: 8\n",
    rules: "- Write invitations in a friendly tone\n- Always state the fee\n",
    newRules: "- Write invitations in a friendly tone\n- Always state the fee\n- List what to bring\n",
    task: "Call the venue",
    added: "- Doors open at 1:30 pm",
    legacy: "Invitation rules",
  },
}

type Lang = keyof typeof TEXT
type Session = { page: Page; vaultDir: string; errors: string[] }

async function begin(session: Session, home: string, testInfo: { outputPath(name: string): string }, lang: Lang, scene: string, legacy = false) {
  const { page, vaultDir } = session
  const words = TEXT[lang]
  const notePath = `${PROJECTS}/${words.project}.md`
  const rulesPath = legacy ? `${PROJECTS}/${words.legacy}.md` : `TaskChute/AI/Projects/${words.project}/AGENTS.md`
  const fake = fakeClaude(testInfo, home)
  quietShell(home)
  await applySettings(page, fake.cli)
  // createNotes waits for frontmatter, and AGENTS.md has none.
  if (!legacy) await page.evaluate(async ([target, text]) => {
    const vault = window.app.vault as any
    const parts = target.split("/").slice(0, -1)
    for (let n = 1; n <= parts.length; n++) {
      const folder = parts.slice(0, n).join("/")
      if (!(await vault.adapter.exists(folder))) await vault.createFolder(folder)
    }
    await vault.create(target, text)
  }, [rulesPath, words.rules] as const)
  await createNotes(page, {
    [`${GOALS}/${words.goal}.md`]: "---\nstatus: in-progress\n---\n",
    ...(legacy ? { [rulesPath]: `---\ntags: rules\n---\n${words.rules}` } : {}),
    [notePath]: `---\nstatus: in-progress\ngoal: "[[${words.goal}]]"\nai_instructions: "[[${rulesPath.replace(/\.md$/, "")}]]"\n---\n${words.body}`,
  })
  await openFromMenu(page, "tree")
  await onTreeRow(page, "project", "brainstorm")
  await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
  const start = fake.starts()[0]
  const name = start.argv[start.argv.length - 1].match(/proposal-tc-task-[0-9A-Za-z-]+-\d+-[0-9a-f]{5}\.json/)
  expect(name, "the prompt names the proposal file").not.toBeNull()
  const file = path.join(vaultDir, ".taskchute", "inbox", name![0])
  await page.evaluate(async (paths) => {
    const { workspace, vault } = window.app as any
    // Only the notes' text matters here.
    vault.setConfig("propertiesInDocument", "hidden")
    workspace.leftSplit.collapse()
    let leaf = workspace.getLeaf("split", "vertical")
    await leaf.openFile(vault.getAbstractFileByPath(paths[0]))
    leaf = workspace.createLeafBySplit(leaf, "horizontal")
    await leaf.openFile(vault.getAbstractFileByPath(paths[1]))
  }, [notePath, rulesPath])

  const read = (relative: string) => fs.readFileSync(path.join(vaultDir, relative), "utf8")
  const modal = page.locator(".taskchute-proposal-confirm")
  let shots = 0
  await page.waitForTimeout(500)
  await page.evaluate(() => document.querySelectorAll(".notice").forEach((element) => (element as HTMLElement).click()))
  await expect(page.locator(".notice")).toHaveCount(0)
  return {
    words, fake, file, modal, start, notePath, rulesPath,
    note: () => read(notePath),
    rules: () => read(rulesPath),
    copies: () => fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter((entry) => entry.startsWith(words.task)),
    send: (update: Record<string, string>, tasks: string[] = []) =>
      fs.writeFileSync(file, JSON.stringify({
        version: 1, target: { kind: "project", name: words.project }, tasks: tasks.map((task) => ({ name: task })), update,
      }, null, 2)),
    shot: async (pause = 700) => {
      await page.waitForTimeout(pause)
      await page.screenshot({ path: `media/${process.env.SCENE}-${lang}-${scene}-${shots++}.png` })
    },
    check: (field: "content" | "instructions") => modal.locator(`[data-field="${field}"]`).check(),
    save: () => modal.locator(".mod-cta").click(),
    close: () => modal.locator(".modal-close-button, .modal-header-button:has(.lucide-x)").first().click(),
    notice: (part: string) => expect(page.locator(".notice").filter({ hasText: part }).first()).toBeVisible({ timeout: 15_000 }),
    clearNotices: async () => {
      await page.evaluate(() => document.querySelectorAll(".notice").forEach((element) => (element as HTMLElement).click()))
      await expect(page.locator(".notice")).toHaveCount(0)
    },
    /** The next write to `relative` fails once, as when the disk refuses it. */
    failOnce: (method: "process" | "create", relative: string) =>
      page.evaluate(([how, wanted]) => {
        const vault = window.app.vault as any
        const original = vault[how].bind(vault)
        vault[how] = async (target: any, ...args: unknown[]) => {
          if ((typeof target === "string" ? target : target.path) !== wanted) return original(target, ...args)
          vault[how] = original
          throw Error("Sample storage refused the write")
        }
      }, [method, relative] as const),
    /** Only the failures this scene injected may be in the log. */
    expectSampleErrors: () => {
      for (const error of session.errors) expect(error).toContain("Sample storage refused the write")
      session.errors.length = 0
    },
  }
}

for (const lang of ["ja", "en"] as const) {
  test.describe(lang, () => {
    test.use({ language: lang })
    test("1 compare", async ({ obsidian, home }, testInfo) => {
      test.setTimeout(180_000)
      const s = await begin(obsidian, home!, testInfo, lang, "1")
      await s.shot()
      s.send({ content: s.words.newBody, instructions: s.words.newRules })
      if (BEFORE) {
        await expect.poll(s.rules, { timeout: 15_000 }).toContain(s.words.newRules.trim())
        expect(s.note()).toContain(s.words.newBody.trim())
        await s.shot()
        return
      }
      await expect(s.modal).toBeVisible({ timeout: 15_000 })
      for (const field of ["content", "instructions"]) await expect(s.modal.locator(`[data-field="${field}"]`)).not.toBeChecked()
      await expect(s.modal.locator(".mod-cta")).toBeDisabled()
      expect(s.note()).toContain(s.words.body.trim())
      expect(s.rules()).toBe(s.words.rules)
      await s.shot()
    })
  })
}

if (!BEFORE) test.describe("ja only", () => {
  test.use({ language: "ja" })
  test.beforeEach(() => test.setTimeout(240_000))

  test("2 close, then send the same proposal again", async ({ obsidian, home }, testInfo) => {
    const s = await begin(obsidian, home!, testInfo, "ja", "2")
    const update = { content: s.words.newBody, instructions: s.words.newRules }
    s.send(update)
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await s.shot()
    await s.close()
    await expect(s.modal).toHaveCount(0)
    await s.notice("プロジェクトの変更は保存していません。もう一度確認するには")
    expect(s.note()).toContain(s.words.body.trim())
    expect(s.rules()).toBe(s.words.rules)
    await s.shot(300)
    await s.clearNotices()
    s.send(update)
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await s.check("content")
    await s.check("instructions")
    await s.shot()
    await s.save()
    await expect.poll(s.rules).toContain("持ち物を書く")
    expect(s.note()).toContain("定員: 8名")
    await expect.poll(() => fs.existsSync(s.file)).toBe(false)
    await s.shot()
  })

  test("3 only the instructions fail", async ({ obsidian, home }, testInfo) => {
    const s = await begin(obsidian, home!, testInfo, "ja", "3")
    const update = { content: s.words.newBody, instructions: s.words.newRules }
    await s.failOnce("process", s.rulesPath)
    s.send(update, [s.words.task])
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await s.check("content")
    await s.check("instructions")
    await s.shot()
    await s.save()
    await s.notice("保存できなかった変更があります")
    expect(s.note()).toContain("定員: 8名")
    expect(s.rules()).toBe(s.words.rules)
    expect(s.copies()).toHaveLength(1)
    await s.shot(300)
    await s.clearNotices()
    s.send(update, [s.words.task])
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await expect(s.modal.locator('[data-field="content"]')).toHaveCount(0)
    await s.check("instructions")
    await s.shot()
    await s.save()
    await expect.poll(s.rules).toContain("持ち物を書く")
    expect(s.copies()).toHaveLength(1)
    await s.shot()
    s.expectSampleErrors()
  })

  test("4 the note and one task fail", async ({ obsidian, home }, testInfo) => {
    const s = await begin(obsidian, home!, testInfo, "ja", "4")
    const update = { content: s.words.newBody }
    await s.failOnce("process", s.notePath)
    await s.failOnce("create", `${TASK_FOLDER}/${s.words.task}.md`)
    s.send(update, [s.words.task])
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await s.check("content")
    await s.shot()
    await s.save()
    await s.notice("保存できなかった変更があります")
    await s.notice(s.words.task)
    expect(s.note()).toContain(s.words.body.trim())
    expect(s.copies()).toHaveLength(0)
    await s.shot(300)
    await s.clearNotices()
    s.send(update, [s.words.task])
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await expect.poll(s.copies).toHaveLength(1)
    await s.check("content")
    await s.shot()
    await s.save()
    await expect.poll(s.note).toContain("定員: 8名")
    expect(s.copies()).toHaveLength(1)
    await s.shot()
    s.expectSampleErrors()
  })

  test("5 the note changes during the review", async ({ obsidian, home }, testInfo) => {
    const s = await begin(obsidian, home!, testInfo, "ja", "5")
    s.send({ content: s.words.newBody }, [s.words.task])
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await s.check("content")
    await obsidian.page.evaluate(async ([target, line]) => {
      const vault = window.app.vault as any
      await vault.process(vault.getAbstractFileByPath(target), (text: string) => `${text.trimEnd()}\n${line}\n`)
    }, [s.notePath, s.words.added] as const)
    await s.shot()
    await s.save()
    await s.notice("最新の内容をもとに案を出し直すよう頼んでください")
    expect(s.note()).toContain("定員: 12名")
    expect(s.note()).toContain(s.words.added)
    await s.shot(300)
    await s.clearNotices()
    s.send({ content: `${s.words.newBody}${s.words.added}\n` }, [s.words.task])
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await s.check("content")
    await s.shot()
    await s.save()
    await expect.poll(s.note).toContain("定員: 8名")
    expect(s.note()).toContain(s.words.added)
    expect(s.copies()).toHaveLength(1)
    await s.shot()
  })

  test("6 the CLI ends during the review", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    const s = await begin(obsidian, home!, testInfo, "ja", "6")
    const update = { content: s.words.newBody, instructions: s.words.newRules }
    s.send(update)
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    s.fake.stop()
    await expect(s.modal).toHaveCount(0, { timeout: 40_000 })
    await s.notice("プロジェクトの変更は保存していません。もう一度確認するには")
    expect(s.note()).toContain(s.words.body.trim())
    expect(s.rules()).toBe(s.words.rules)
    await s.shot(300)
    await s.clearNotices()
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.locator(".ai-session-history__row", { hasText: "Fake conversation" }).locator(".ai-session-history__resume").click()
    await expect.poll(() => s.fake.starts().length, { timeout: 30_000 }).toBe(2)
    expect(s.fake.starts()[1].argv[0]).toBe("--resume")
    await page.waitForTimeout(4_000)
    await expect(s.modal, "reopening alone applies nothing").toHaveCount(0)
    s.send(update)
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    await expect(s.modal.locator("[data-field]")).toHaveCount(2)
    await s.shot()
    await s.check("content")
    await s.check("instructions")
    await s.save()
    await expect.poll(s.rules).toContain("持ち物を書く")
    expect(s.note()).toContain("定員: 8名")
  })

  test("7 the instructions are not in AGENTS.md", async ({ obsidian, home }, testInfo) => {
    const s = await begin(obsidian, home!, testInfo, "ja", "7", true)
    s.send({ content: s.words.newBody, instructions: s.words.newRules })
    await s.notice("案で置き換えられるのは AGENTS.md だけです")
    await expect(s.modal).toHaveCount(0)
    expect(s.note()).toContain(s.words.body.trim())
    expect(s.rules()).toContain(s.words.rules.trim())
    await s.shot(300)
  })
})
