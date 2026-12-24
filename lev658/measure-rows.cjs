// The rows of rows.cjs in a bare page with one styles.css, in one engine; the after sheet is also checked.
// usage: node measure-rows.cjs <repo> <out folder> <css> <chromium|webkit> [check]
const fs = require('fs'), path = require('path')
const m = require('./rows.cjs')
const [repo, out, css, engine = 'chromium', check] = process.argv.slice(2)
const WIDTHS = [440, 600, 759, 760, 800, 820, 837, 838, 839, 840, 846, 847, 899, 900, 901, 1100]
const CROWDED = [760, 800, 837, 838, 839, 840, 846, 847, 900]
const FROM = 838
// The same engine gives other widths on another system: its fonts differ.
const MACHINE = { darwin: 'macOS', linux: 'Linux' }[process.platform] ?? process.platform
// With every badge a name keeps 40px in Chromium. WebKit's emoji are wider: about 31px is expected there, and measured here.
const LEAST = engine === 'chromium' ? 40 : 20
const wrong = []
;(async () => {
  const pw = require(path.join(repo, 'node_modules/@playwright/test'))
  const b = await pw[engine].launch({ headless: true, timeout: 60000, executablePath: engine === 'chromium' ? process.env.CHROME_BIN : process.env.WEBKIT_BIN, args: engine === 'chromium' ? ['--use-mock-keychain'] : [] })
  console.log(engine, b.version(), 'on', MACHINE, path.basename(css))
  const crowded = []
  for (const touch of [true, false]) {
    const c = await b.newContext({ hasTouch: touch, isMobile: touch, viewport: { width: 1300, height: 1650 } })
    const p = await c.newPage()
    await p.setContent(m.html(fs.readFileSync(css, 'utf8')))
    const input = touch ? '指' : 'マウス'
    const got = Object.fromEntries((await p.evaluate(m.read, WIDTHS)).map((rows, i) => [WIDTHS[i], rows]))
    for (const w of WIDTHS) {
      console.log(engine, input, w, Object.entries(got[w]).map(([id, r]) => `${id}:${r.n}/${r.d}(${r.pn})${r.l ? '🔗' : ''}${r.bad.length ? '!' + r.bad.join(',') : ''}`).join(' '))
      if (!check || w < 760 || w > 900) continue
      for (const [id, r] of Object.entries(got[w])) {
        const running = m.ROWS[id].s === 'run' && m.ROWS[id].e
        const shown = !!m.ROWS[id].p && (!running || w >= FROM)
        const linkBad = r.bad.filter((t) => /link|project/.test(t))
        if (shown && (r.l < 10 || linkBad.length)) wrong.push(`${input} ${w} ${id}: the link is not whole (${linkBad.join(', ') || 'missing'})`)
        if (!shown && r.l > 0) wrong.push(`${input} ${w} ${id}: the link is still there`)
        if (running && id !== 'runEmoji' && r.n < LEAST) wrong.push(`${input} ${w} ${id}: ${r.n}px of the name, under ${LEAST}px`)
      }
      if (w === 840 && (got[w].idle.pn < 60 || got[w].idle.n < 200)) wrong.push(`${input} 840 idle: ${got[w].idle.pn}px of the project's name, ${got[w].idle.n}px of the task's`)
    }
    for (const id of ['run4', 'run3']) crowded.push(`| ${MACHINE} | ${engine} | ${input} | ${id === 'run4' ? '印4つ' : '印3つ'} | ${CROWDED.map((w) => got[w][id].n).join(' | ')} |`)
    if (touch) for (const w of [760, 838]) {
      await p.evaluate((v) => { document.getElementById('list').style.width = v + 'px' }, w)
      await p.screenshot({ path: path.join(out, `shot-${path.basename(css, '.css')}-${engine}-${w}.png`), clip: { x: 0, y: 0, width: w + 10, height: 1100 } })
    }
    await c.close()
  }
  await b.close()
  console.log(['', '実行中の行のタスク名の幅（px）', `| 測った機械 | エンジン | 入力 | 行 | ${CROWDED.join(' | ')} |`, `|${' --- |'.repeat(CROWDED.length + 4)}`, ...crowded, ''].join('\n'))
  if (check) console.log(wrong.length ? wrong.join('\n') : `${engine} on ${MACHINE}: as expected`)
  process.exitCode = wrong.length ? 1 : 0
})().catch((e) => { console.error(e); process.exit(2) })
