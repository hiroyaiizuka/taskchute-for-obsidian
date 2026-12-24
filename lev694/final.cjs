// Every line of the agreed look, at each width, against the version before. usage: node final.cjs <repo> <css> <rows> <base css> <base rows> <scene> <widths>
const m = require('./page.cjs')
const [repo, css, rows, bcss, brows, scenes, widths] = process.argv.slice(2)
// From here up the badges have a column of their own.
const OWN_COLUMN = Number(process.env.OWN_COLUMN || 760)
;(async () => {
  const b = await m.launch(repo, process.env.ENGINE), ws = widths.split(',').map(Number)
  let wrong = 0
  for (const scene of scenes.split(',')) for (const touch of [false, true]) {
    const run = async (c, r) => { const p = await m.open(b, { touch }); await p.setContent(m.html(m.text(c), m.json(r)[scene], { touch, dark: process.env.DARK })); const g = await p.evaluate(m.read, [ws, m.COLUMNS]); await p.close(); return g }
    const now = await run(bcss, brows), got = await run(css, rows)
    ws.forEach((w, i) => {
      const g = got[i], cols = ['play', 'name', 'project', 'link', 'time', 'estimate', 'measured', 'comment', 'routine', 'settings']
      const off = cols.map((c) => [c, m.spread(g, c)]).filter(([, v]) => v > 1).map(([c, v]) => `${c}:${v}`)
      const ends = Object.values(g.rows).map((r) => r.at.badges && r.at.badges.x + r.at.badges.w).filter(Boolean), starts = Object.values(g.rows).map((r) => r.at.badges?.x).filter(Boolean)
      const s = (v) => v.length ? +(Math.max(...v) - Math.min(...v)).toFixed(1) : 0
      const badge = w >= OWN_COLUMN ? s(starts) : s(ends); if (badge > 1) off.push(`badges:${badge}`)
      const taller = Object.entries(g.rows).filter(([k, r]) => r.h > now[i].rows[k].h + 0.5).map(([k, r]) => `${k} ${now[i].rows[k].h}->${r.h}`)
      const bad = Object.entries(g.rows).filter(([, r]) => r.bad.length).map(([k, r]) => `${k}:${r.bad}`)
      if (bad.length || g.scroll || (process.env.CHECK !== 'overlaps' && (off.length || taller.length))) wrong++
      const nm = Object.values(g.rows).map((r) => r.at.name?.w ?? 0)
      console.log(`${scene} ${touch ? 'touch' : 'mouse'} ${w} | off ${off.join(' ') || '-'} | taller ${taller.join(', ') || '-'} | bad ${bad.join(' ') || '-'} | scroll ${g.scroll} | name long ${Math.round(Math.max(...nm))} min ${Math.round(Math.min(...nm))} | h ${[...new Set(Object.values(g.rows).map((r) => r.h))]}`)
    })
  }
  console.log(process.env.ENGINE ?? 'chromium', b.version(), '| lines with something:', wrong); await b.close()
  if (process.env.CHECK && wrong) process.exitCode = 1
})().catch((e) => { console.error(e); process.exit(2) })
