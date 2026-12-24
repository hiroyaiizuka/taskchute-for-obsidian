// The same rows in a bare page with styles.css, in one engine; the after sheet is also checked.
// usage: node measure-rows.cjs <repo> <out folder> <css> <chromium|webkit> [check]
const os = require('os'), fs = require('fs'), path = require('path')
if (os.homedir() === os.userInfo().homedir) throw new Error('real home')
const [repo, out, css, engine = "chromium", check] = process.argv.slice(2)
const pw = require(path.join(repo, 'node_modules/@playwright/test'))
const LONG = '来月の講座で使う資料を読み直して、足りない所をまとめて書き出す長い名前のタスク'
const PROJ = '架空の講座サイトを作り直す、とても長い名前の大きなプロジェクト'
const time = (run) => `<span class="task-time-range${run ? '' : ' time-hidden'}"><span class="task-time-start editable${run ? '' : ' idle-placeholder'}">${run ? '09:30' : '--:--'}</span><span class="task-time-arrow${run ? '' : ' is-hidden'}">→</span><span class="task-time-stop ${run ? 'idle-placeholder editable' : 'is-hidden'}">--:--</span></span>`
const project = (p) => p
  ? `<span class="taskchute-project-display"><span class="taskchute-project-button"><span class="taskchute-project-icon">📁</span><span class="taskchute-project-name">${p}</span></span><span class="taskchute-external-link">🔗</span></span>`
  : `<span class="taskchute-project-display"><span class="taskchute-project-placeholder">プロジェクトを設定</span></span>`
const row = (id, o) => `<div class="task-item" id="${id}"><div class="drag-handle"></div><button class="play-stop-button${o.run ? ' stop' : ''}">▶</button><div class="task-item__main"><span class="task-name-container"><span class="task-name task-name--accent">${o.n || LONG}</span>${o.badges || ''}</span>${project(o.p)}${time(o.run)}${o.run ? '<span class="task-timer-display">00:12:34</span>' : ''}${o.est ? '<span class="tc-estimate-cell"><span class="tc-estimate" role="button">1:30</span></span>' : ''}</div><button class="comment-button ${o.run ? 'comment-button--running' : 'disabled'}"${o.run ? '' : ' disabled'}>💬</button><button class="routine-button">🔄</button><button class="settings-task-button">…</button></div>`
const robot = '<span class="ai-task-controls"><span class="ai-task-obsidian-link-icon"><svg></svg></span><button class="ai-task-edit-button">🤖</button></span>'
const badges = '<span class="reminder-icon"><svg class="reminder-icon-svg" width="14" height="14"></svg></span><span class="task-actions-badge is-clickable">⚡2</span><span class="task-goal-badge is-clickable">🎯</span>'
const wrong = []
const rows = {
  full: { p: PROJ, run: 1, est: 1, badges },
  running: { p: PROJ, run: 1, est: 1 },
  runShort: { p: PROJ, run: 1, est: 1, n: '資料を読む' },
  ai: { p: PROJ, run: 1, badges: robot + badges },
  idle: { p: PROJ, est: 1 },
  idleMid: { p: PROJ, est: 1, n: '来月の講座で使う資料を読む' },
  shortProj: { p: '講座', est: 1 },
  latin: { p: 'Website relaunch for the imaginary course', run: 1, est: 1, n: 'Read the notes for the next lesson' },
  unset: { est: 1 },
}
const root = ':root{--size-2-1:2px;--size-2-2:4px;--size-4-1:4px;--size-4-2:8px;--size-4-4:16px;--font-ui-smaller:12px;--font-ui-small:13px;--icon-m:18px;--background-primary:#fff;--background-secondary:#f5f5f5;--background-modifier-border:#ddd;--background-modifier-border-hover:#ccc;--text-normal:#222;--text-muted:#666;--text-faint:#999;--interactive-accent:#85c;--text-accent:#85c}*{box-sizing:border-box;transition:none!important}body{margin:0;font-family:system-ui;font-size:16px;line-height:1.5}button{font-family:inherit}'
const html = `<!doctype html><meta charset=utf8><style>${root}</style><style>${fs.readFileSync(css, 'utf8')}</style><body class="is-mobile"><div class="taskchute-view-root" style="height:600px"><div class="taskchute-container" style="padding:0"><div class="task-list" id="list" style="height:560px;box-sizing:content-box">${Object.entries(rows).map(([k, v]) => row(k, v)).join('')}</div></div></div>`
;(async () => {
  const b = await pw[engine].launch({ headless: true, executablePath: engine === 'chromium' ? process.env.CHROME_BIN : process.env.WEBKIT_BIN, args: engine === 'chromium' ? ['--use-mock-keychain'] : [] })
  for (const touch of [true, false]) {
    const c = await b.newContext({ hasTouch: touch, isMobile: touch, viewport: { width: 1200, height: 640 } })
    const p = await c.newPage()
    await p.setContent(html)
    for (const w of [440, 441, 600, 759, 760, 780, 800, 820, 840, 846, 899, 900, 901, 1100]) {
      await p.evaluate((w) => { document.getElementById('list').style.width = w + 'px' }, w)
      const o = await p.evaluate((ids) => Object.fromEntries(ids.map((id) => {
        const r = document.getElementById(id), q = (s) => r.querySelector(s)?.getBoundingClientRect()
        const n = r.querySelector('.task-name'), d = q('.taskchute-project-display'), l = q('.taskchute-external-link'), pn = q('.taskchute-project-name'), last = r.querySelector('.task-name-container').lastElementChild.getBoundingClientRect()
        const shown = l && l.width > 0
        return [id, {
          n: Math.round(n.getBoundingClientRect().width), cut: n.scrollWidth > n.clientWidth ? '…' : '',
          d: Math.round(d.width), pn: pn ? Math.round(pn.width) : '-', ph: pn ? Math.round(pn.height) : '-',
          l: !shown ? '' : l.right <= d.right + 0.5 && l.right <= q('.task-time-range').left + 0.5 ? '🔗' : '🔗はみ出し',
          over: shown && last.right > d.left + 0.5 ? '!印が重なる' : '',
          gap: Math.round(q('.task-time-range').left - d.right),
        }]
      })), Object.keys(rows))
      if (check && w >= 760 && w <= 900) {
        for (const [k, v] of Object.entries(o)) if (k !== "unset" && v.l !== "🔗") wrong.push(`${w} ${k}: the link is not whole`)
        if (o.unset.d !== 0) wrong.push(`${w}: a row with no project holds ${o.unset.d}px`)
        for (const [k, v] of Object.entries(o)) if (v.gap !== 8) wrong.push(`${w} ${k}: the project is ${v.gap}px off the clock`)
        if (w === 840 && o.full.n < 40) wrong.push(`840 full: ${o.full.n}px of the name`)
        if (w === 840 && (o.idle.pn < 60 || o.idle.n < 200)) wrong.push(`840 idle: ${o.idle.pn}px of the project's name, ${o.idle.n}px of the task's`)
      }
      console.log(engine, touch ? '指' : 'マウス', w, Object.entries(o).map(([k, v]) => `${k}:${v.n}${v.cut}/${v.d}(${v.pn}x${v.ph})${v.l}${v.over}`).join(' '))
    }
    if (touch) for (const w of [760, 840]) {
      await p.evaluate((w) => { document.getElementById('list').style.width = w + 'px' }, w)
      await p.screenshot({ path: path.join(out, `shot-${path.basename(css, '.css')}-${engine}-${w}.png`) })
    }
    await c.close()
  }
  await b.close()
  if (check) console.log(wrong.length ? wrong.join("\n") : `${engine}: as expected`)
  process.exitCode = wrong.length ? 1 : 0
})()
