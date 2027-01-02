import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// LEV-756. Issue notes have no screen yet, but how they are read rests on two
// things only Obsidian itself can show: what it takes for the fields of a note
// that ends right after them, and which ways to write `parent_issue` it keeps up
// to date when the note it leads to is renamed or moved.

const PROBE_ID = "issue-note-probe"
const ISSUES = "TaskChute/Issues"
const PARENT = `${ISSUES}/Issue - Why stop.md`
const RENAMED = `${ISSUES}/Issue - When stop.md`
const MOVED = `${ISSUES}/deep/Issue - When stop.md`

/** `getFrontMatterInfo` is for plugins only, so a small one hands it out. */
const PROBE = `const { Plugin, getFrontMatterInfo } = require("obsidian")
module.exports = class extends Plugin { info(text) { return getFrontMatterInfo(text) } }
`

test.use({
  seedVault: {
    ".obsidian/community-plugins.json": JSON.stringify([PLUGIN_ID, PROBE_ID]),
    [`.obsidian/plugins/${PROBE_ID}/main.js`]: PROBE,
    [`.obsidian/plugins/${PROBE_ID}/manifest.json`]: JSON.stringify({
      id: PROBE_ID,
      name: "Issue note probe",
      version: "0.0.1",
      minAppVersion: "1.5.7",
      description: "Test only.",
      isDesktopOnly: true,
    }),
  },
})

interface FieldsInfo {
  exists: boolean
  frontmatter: string
  contentStart: number
}

interface Internals {
  vault: {
    getAbstractFileByPath(path: string): { path: string } | null
    createFolder(path: string): Promise<unknown>
    process(file: unknown, change: (text: string) => string): Promise<string>
    setConfig(key: string, value: unknown): void
  }
  fileManager: { renameFile(file: unknown, path: string): Promise<void> }
  metadataCache: {
    getCache(path: string): { frontmatter?: Record<string, unknown>; headings?: { heading: string }[] } | null
    getFirstLinkpathDest(link: string, from: string): { path: string } | null
  }
}

async function infoOf(page: Page, text: string): Promise<FieldsInfo> {
  await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PROBE_ID)
  return page.evaluate(
    ([id, content]) => (window.app.plugins.plugins[id] as { info(text: string): FieldsInfo }).info(content),
    [PROBE_ID, text] as const,
  )
}

const read = (vaultDir: string, file: string) => fs.readFileSync(path.join(vaultDir, file), "utf8")
const parentLine = (vaultDir: string, file: string) => /^parent_issue: .*$/m.exec(read(vaultDir, file))?.[0]

async function renameNote(page: Page, from: string, to: string): Promise<void> {
  await page.evaluate(async ([source, target]) => {
    const app = window.app as unknown as Internals
    const folder = target.slice(0, target.lastIndexOf("/"))
    if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder)
    await app.fileManager.renameFile(app.vault.getAbstractFileByPath(source), target)
  }, [from, to] as const)
}

test.describe("Keep the fields and the parent of an issue note", () => {
  test("a note that ends right after its fields keeps them when sections are added below", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const bare = "---\nissue_type: hypothesis\nkept: 4\n---"
    const info = await infoOf(page, bare)
    console.log(`LEV-756 fields without a line break after them: ${JSON.stringify(info)}`)
    expect(info).toMatchObject({ exists: true, contentStart: bare.length })

    // With the line break a save puts there first, the text below starts after it.
    const ended = `${bare}\n`
    expect(await infoOf(page, ended)).toMatchObject({ exists: true, contentStart: ended.length })

    const note = `${ISSUES}/Hypothesis - Mornings.md`
    await createNotes(page, { [note]: bare })
    expect(read(vaultDir, note)).toBe(bare)
    await page.evaluate(async ([file, text]) => {
      const { vault } = window.app as unknown as Internals
      await vault.process(vault.getAbstractFileByPath(file), () => text)
    }, [note, `${ended}\n## 背景\n\n朝\n\n## 答え\n\n夜\n`] as const)
    await expect
      .poll(() => page.evaluate((file) => {
        const cache = (window.app as unknown as Internals).metadataCache.getCache(file)
        return { type: cache?.frontmatter?.["issue_type"], kept: cache?.frontmatter?.["kept"], headings: cache?.headings?.map((each) => each.heading) }
      }, note))
      .toEqual({ type: "hypothesis", kept: 4, headings: ["背景", "答え"] })
  })

  test("a parent written as a link follows a rename and a move, and a plain path does not", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const links = {
      name: '"[[Issue - Why stop]]"',
      alias: '"[[Issue - Why stop|above]]"',
      path: `"[[${ISSUES}/Issue - Why stop]]"`,
      extension: '"[[Issue - Why stop.md]]"',
      heading: '"[[Issue - Why stop#背景]]"',
    }
    const plain = { "plain name": "Issue - Why stop", "plain path": PARENT }
    const noteOf = (name: string) => `${ISSUES}/Issue - ${name}.md`
    await createNotes(page, {
      [PARENT]: "---\nissue_type: question\n---\n## 背景\n\n夜\n",
      ...Object.fromEntries(Object.entries({ ...links, ...plain }).map(([name, link]) => [noteOf(name), `---\nparent_issue: ${link}\n---\n`])),
    })
    await page.evaluate(() => (window.app as unknown as Internals).vault.setConfig("alwaysUpdateLinks", true))

    for (const [from, to] of [[PARENT, RENAMED], [RENAMED, MOVED]]) {
      await renameNote(page, from, to)
      // Each as it is read: the last name in the link is the name of the note, and Obsidian leads there.
      await expect
        .poll(() => page.evaluate(([notes, target]) => {
          const { metadataCache } = window.app as unknown as Internals
          return notes.map((file) => {
            const written = String(metadataCache.getCache(file)?.frontmatter?.["parent_issue"])
            const link = written.replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0]
            const name = link.split("/").pop()?.replace(/\.md$/, "")
            return `${file}: ${name}, leads there: ${metadataCache.getFirstLinkpathDest(link, file)?.path === target}`
          })
        }, [Object.keys(links).map(noteOf), to] as const), { timeout: 20_000 })
        .toEqual(Object.keys(links).map((name) => `${noteOf(name)}: Issue - When stop, leads there: true`))
      const lines = Object.keys({ ...links, ...plain }).map((name) => `${name} → ${parentLine(vaultDir, noteOf(name))}`)
      console.log(`LEV-756 after ${to}:\n${lines.join("\n")}`)
    }
    for (const [name, link] of Object.entries(plain)) expect(parentLine(vaultDir, noteOf(name))).toBe(`parent_issue: ${link}`)
  })
})
