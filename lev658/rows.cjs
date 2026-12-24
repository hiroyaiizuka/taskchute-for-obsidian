// The rows as TaskListRenderer builds them (markup read from src/ at a77e3572), and a page to measure them in.
const os = require('os'), fs = require('fs'), path = require('path')
if (os.homedir() === os.userInfo().homedir) throw new Error('real home')
const LONG = '来月の講座で使う資料を読み直して足りない所をまとめて書き出す長い名前のタスク'
const PROJ = '架空の講座サイトを作り直す、とても長い名前の大きなプロジェクト'
const time = (s) => `<span class="task-time-range${s === 'idle' ? ' time-hidden' : ''}"><span class="task-time-start editable${s === 'idle' ? ' idle-placeholder' : ''}">${s === 'idle' ? '--:--' : '09:30'}</span><span class="task-time-arrow${s === 'idle' ? ' is-hidden' : ''}">→</span><span class="task-time-stop ${s === 'idle' ? 'is-hidden' : s === 'run' ? 'idle-placeholder editable' : 'editable'}">${s === 'done' ? '10:45' : '--:--'}</span></span>`
const project = (p) => p
  ? `<span class="taskchute-project-display"><span class="taskchute-project-button"><span class="taskchute-project-icon">📁</span><span class="taskchute-project-name">${p}</span></span><span class="taskchute-external-link">🔗</span></span>`
  : `<span class="taskchute-project-display"><span class="taskchute-project-placeholder">プロジェクトを設定</span></span>`
const svg = (cls, size) => `<svg class="${cls}" viewBox="0 0 24 24"${size ? ` width="${size}" height="${size}"` : ''}></svg>`
const B = {
  bell: `<span class="reminder-icon reminder-icon--clickable">${svg('reminder-icon-svg', 14)}</span>`,
  recipe: `<span class="recipe-task-badge" role="button">${svg('recipe-file-icon')}</span>`,
  robot: '<span class="ai-task-controls"><button class="ai-task-edit-button">🤖</button></span>',
  robotLinked: `<span class="ai-task-controls"><span class="ai-task-obsidian-link-icon">${svg('svg-icon', 24)}</span><button class="ai-task-edit-button">🤖</button></span>`,
  action: '<span class="task-actions-badge is-clickable" role="button">⚡</span>',
  goal: '<span class="task-goal-badge is-clickable" role="button">🎯</span>',
}
const b3 = B.bell + B.action + B.goal, b4 = B.bell + B.recipe + B.action + B.goal
const ROWS = {
  run4: { p: PROJ, s: 'run', e: 1, b: b4 },
  run3: { p: PROJ, s: 'run', e: 1, b: b3 },
  run2: { p: PROJ, s: 'run', e: 1, b: B.action + B.goal },
  run0: { p: PROJ, s: 'run', e: 1 },
  runShortName: { p: PROJ, s: 'run', e: 1, n: '机を拭く' },
  runShortProject: { p: '講座', s: 'run', e: 1, b: b4 },
  run4NoEstimate: { p: PROJ, s: 'run', e: 'none', b: b4 },
  runNoProject: { s: 'run', e: 1, b: b4 },
  runLatin: { p: 'Website relaunch for the imaginary course', s: 'run', e: 1, b: b4, n: 'Read the notes for the next lesson and write up everything' },
  runEmoji: { p: '👨‍👩‍👧‍👦👩🏽‍💻 架空の計画', s: 'run', e: 1, b: b4 },
  ai: { p: PROJ, s: 'run', b: B.robot },
  ai4: { p: PROJ, s: 'run', b: B.bell + B.recipe + B.robotLinked + B.action + B.goal },
  aiIdle: { p: PROJ, s: 'idle', b: B.robot },
  aiDone: { p: PROJ, s: 'done', b: B.robot },
  idle: { p: PROJ, s: 'idle', e: 1 },
  idle4: { p: PROJ, s: 'idle', e: 1, b: b4 },
  idleShort: { p: '講座', s: 'idle', e: 1, n: '机を拭く' },
  idleNoProject: { s: 'idle', e: 1 },
  done: { p: PROJ, s: 'done', e: 1 },
  done4: { p: PROJ, s: 'done', e: 1, b: b4 },
  doneNoProject: { s: 'done', e: 1 },
}
const PLAY = { run: '⏹', done: '☑️', idle: '▶️' }
const COMMENT = { run: 'comment-button--running no-comment', idle: 'disabled', done: 'no-comment' }
const estimate = (o) => o.e
  ? `<span class="tc-estimate-cell"><span class="tc-estimate${o.e === 'none' ? ' is-empty' : ''}" role="button">${o.e === 'none' ? '—' : '1h30m'}</span>${o.s === 'done' ? '<span class="tc-estimate-actual">→ 1h15m</span>' : ''}</span>`
  : ''
const duration = (o) => o.s === 'run' ? '<span class="task-timer-display">00:12:34</span>' : o.s === 'done' && !o.e ? '<span class="task-duration">01:15</span>' : ''
const row = (id, o) => `<div class="task-item${o.s === 'done' ? ' completed' : ''}" id="${id}"><div class="drag-handle${o.s === 'done' ? ' disabled' : ''}"></div><button class="play-stop-button${o.s === 'run' ? ' stop' : ''}">${PLAY[o.s]}</button><div class="task-item__main"><span class="task-name-container"><span class="task-name task-name--accent">${o.n || LONG}</span>${o.b || ''}</span>${project(o.p)}${time(o.s)}${duration(o)}${estimate(o)}</div><button class="comment-button ${COMMENT[o.s]}">💬</button><button class="routine-button">🔄</button><button class="settings-task-button">…</button></div>`
const root = ':root{--size-2-1:2px;--size-2-2:4px;--size-4-1:4px;--size-4-2:8px;--size-4-4:16px;--font-ui-smaller:12px;--font-ui-small:13px;--icon-m:18px;--background-primary:#fff;--background-secondary:#f5f5f5;--background-modifier-border:#ddd;--background-modifier-border-hover:#ccc;--text-normal:#222;--text-muted:#666;--text-faint:#999;--interactive-accent:#85c;--text-accent:#85c}*{box-sizing:border-box;transition:none!important}body{margin:0;font-family:system-ui;font-size:16px;line-height:1.5}button{font-family:inherit}'
const html = (css) => `<!doctype html><meta charset=utf8><style>${root}</style><style>${css}</style><body class="is-mobile"><div class="taskchute-view-root" style="height:1600px"><div class="taskchute-container" style="padding:0"><div class="task-list" id="list" style="height:1500px;flex:none;box-sizing:content-box">${Object.entries(ROWS).map(([k, v]) => row(k, v)).join('')}</div></div></div>`

// Runs in the page: every row at each width.
const read = (widths) => widths.map((w) => {
  document.getElementById('list').style.width = w + 'px'
  const out = {}
  for (const r of document.querySelectorAll('.task-item')) {
    const width = (sel) => +(r.querySelector(sel)?.getBoundingClientRect().width ?? 0).toFixed(1)
    const all = [...r.querySelectorAll('*')].map((e) => {
      const b = e.getBoundingClientRect()
      return b.width ? [String(e.className.baseVal ?? e.className), ...[b.left, b.top, b.width, b.height].map((v) => v.toFixed(1))].join('|') : ''
    }).filter(Boolean)
    const parts = [...r.querySelectorAll('.task-name,.reminder-icon,.recipe-task-badge,.ai-task-controls,.task-actions-badge,.task-goal-badge,.taskchute-project-button,.taskchute-external-link,.task-time-range,.task-timer-display,.task-duration,.tc-estimate,.comment-button,.routine-button,.settings-task-button')].filter((e) => e.getBoundingClientRect().width > 0)
    const bad = []
    for (let i = 1; i < parts.length; i++) {
      const [a, b] = [parts[i - 1], parts[i]].map((e) => e.getBoundingClientRect())
      if (Math.abs(a.top - b.top) < 20 && a.right > b.left + 0.6) bad.push(`${parts[i - 1].className.split(' ')[0]} over ${parts[i].className.split(' ')[0]}`)
    }
    for (const e of parts) {
      const b = e.getBoundingClientRect(), hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
      if (!hit || !e.contains(hit)) bad.push(`${e.className.split(' ')[0]} covered`)
    }
    out[r.id] = { all, bad, n: width('.task-name'), d: width('.taskchute-project-display'), pn: width('.taskchute-project-name'), l: width('.taskchute-external-link') }
  }
  return out
})
const RANGE = Array.from({ length: 901 }, (_, i) => 300 + i)

/** {sheet name: {width: rows}} for a finger or a mouse. */
async function sweep(browser, sheets, touch) {
  const c = await browser.newContext({ hasTouch: touch, isMobile: touch, viewport: { width: 1300, height: 1650 } })
  const out = {}
  for (const [name, css] of Object.entries(sheets)) {
    const p = await c.newPage()
    await p.setContent(html(css))
    const got = await p.evaluate(read, RANGE)
    out[name] = Object.fromEntries(RANGE.map((w, i) => [w, got[i]]))
    await p.close()
  }
  await c.close()
  return out
}
module.exports = {
  ROWS, RANGE, html, sweep, read,
  sheet: (f) => fs.readFileSync(path.join(__dirname, f), 'utf8'),
  launch: (repo) => require(path.join(repo, 'node_modules/@playwright/test')).chromium.launch({ headless: true, timeout: 20000, executablePath: process.env.CHROME_BIN, args: ['--use-mock-keychain'] }),
}
