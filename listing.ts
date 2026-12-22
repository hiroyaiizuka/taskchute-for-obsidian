import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"

// What the real adapter answers for a missing folder and for one that exists
// but cannot be read.
test("a parent listing names a hidden folder that cannot be read", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const base = "ListingProbe"
  const hidden = path.join(vaultDir, base, ".inbox")
  fs.mkdirSync(path.join(hidden, "two"), { recursive: true })
  fs.mkdirSync(path.join(vaultDir, base, "inbox", "one"), { recursive: true })
  fs.writeFileSync(path.join(hidden, "two", "2026-02.jsonl"), "{}\n")

  const observe = () => page.evaluate(async (root) => {
    const adapter = window.app.vault.adapter
    const ask = async (folder: string) => {
      const listed = await adapter.list(folder).then(
        (value) => ({ folders: [...value.folders].sort(), files: [...value.files].sort() }),
        (error: unknown) => ({
          code: String((error as { code?: unknown }).code),
          name: String((error as { name?: unknown }).name),
          message: String((error as { message?: unknown }).message).replace(/'[^']*'/g, "'<path>'"),
        }),
      )
      return { listed, exists: await adapter.exists(folder).catch((error: unknown) => `threw ${String(error)}`) }
    }
    return {
      base: await ask(root),
      hidden: await ask(`${root}/.inbox`),
      hiddenDevice: await ask(`${root}/.inbox/two`),
      missingHidden: await ask(`${root}/.missing`),
      missing: await ask(`${root}/missing`),
    }
  }, base)

  const readable = await observe()
  fs.chmodSync(hidden, 0o000)
  let denied
  try {
    denied = await observe()
  } finally {
    fs.chmodSync(hidden, 0o755)
  }
  console.log("LISTING " + JSON.stringify({ platform: process.platform, uid: process.getuid?.(), readable, denied }))
  for (const seen of [readable, denied]) {
    expect(seen.base.listed).toMatchObject({ folders: [`${base}/.inbox`, `${base}/inbox`] })
    expect(seen.missingHidden.exists).toBe(false)
  }
  expect(denied.hidden.listed).toHaveProperty("code")
})
