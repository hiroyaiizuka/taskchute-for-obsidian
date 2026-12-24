// A bare page with the drawn rows and a real styles.css, and what to read from it.
const os = require('os'), fs = require('fs'), path = require('path')
if (os.homedir() === os.userInfo().homedir) throw new Error('real home')
const vars = (dark) => dark
  ? '--background-primary:#1e1e1e;--background-secondary:#262626;--background-modifier-border:#363636;--background-modifier-border-hover:#444;--background-modifier-hover:#333;--text-normal:#dadada;--text-muted:#b3b3b3;--text-faint:#666;--text-error:#fb464c;--interactive-normal:#363636'
  : '--background-primary:#fff;--background-secondary:#f5f5f5;--background-modifier-border:#ddd;--background-modifier-border-hover:#ccc;--background-modifier-hover:#eee;--text-normal:#222;--text-muted:#666;--text-faint:#999;--text-error:#d33;--interactive-normal:#fff'
const root = (dark) => `:root{--size-2-1:2px;--size-2-2:4px;--size-4-1:4px;--size-4-2:8px;--size-4-4:16px;--font-ui-smaller:12px;--font-ui-small:13px;--font-ui-medium:15px;--icon-m:18px;--interactive-accent:#85c;--text-accent:#85c;${vars(dark)}}*{box-sizing:border-box;transition:none!important}body{margin:0;font-family:${process.env.FONT || 'system-ui'};font-size:16px;line-height:1.5;color:var(--text-normal);background:var(--background-primary)}button{font-family:inherit;border:0;color:var(--text-normal);padding:4px 12px;background:var(--interactive-normal)}ul{margin:0;padding:0;list-style:none}`
const html = (css, rows, { touch, dark, phone } = {}) => `<!doctype html><meta charset=utf8><style>${root(dark)}</style><style>${css}</style><body class="${touch ? 'is-mobile' : ''}${phone ? ' is-phone' : ''}"><div class="taskchute-view-root"><div class="taskchute-container" style="padding:0"><div class="task-list" id="list" style="height:1500px;flex:none;box-sizing:content-box">${rows}</div></div></div>`
const COLUMNS = { play: '.play-stop-button', name: '.task-name', badges: '.task-name-badges,.task-name + *', project: '.taskchute-project-display', link: '.taskchute-external-link', time: '.task-time-range', estimate: '.tc-estimate', measured: '.task-duration,.task-timer-display,.tc-estimate-actual', comment: '.comment-button', routine: '.routine-button', settings: '.settings-task-button' }
// Runs in the page: for one list width, where each column starts in every row, and what is wrong.
const read = ([widths, columns]) => widths.map((w) => {
  const list = document.getElementById('list')
  list.style.width = w + 'px'
  const L = list.getBoundingClientRect(), rows = {}
  for (const r of document.querySelectorAll('.task-item')) {
    const at = {}, boxes = []
    for (const [name, sel] of Object.entries(columns)) {
      const e = r.querySelector(sel)
      let b = e?.getBoundingClientRect()
      const box = name === 'badges' && b ? r.querySelector('.task-name-container') : null, style = box && getComputedStyle(box)
      // What the end of the name's box cuts off is not there; the last pixels before the cut are for a focus ring.
      if (box && style.overflowX !== 'visible' && b.right > box.getBoundingClientRect().right - parseFloat(style.paddingRight)) b = new DOMRect(b.left, b.top, Math.max(0, box.getBoundingClientRect().right - parseFloat(style.paddingRight) - b.left), b.height)
      if (!b || !b.width) continue
      at[name] = { x: +(b.left - L.left).toFixed(1), y: +(b.top - r.getBoundingClientRect().top).toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) }
      if (name !== 'project') boxes.push([name, b, e])
    }
    const bad = []
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i][1], boxes[j][1]]
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.6 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.6) bad.push(`${boxes[i][0]}×${boxes[j][0]}`)
    }
    const R = r.getBoundingClientRect()
    for (const [name, b, e] of boxes) {
      if (b.right > L.right + 0.6 || b.left < L.left) bad.push(`${name} outside`)
      if (b.bottom > R.bottom + 0.6 || b.top < R.top - 0.6) bad.push(`${name} below`)
      if (name !== 'name' && name !== 'badges' && e.scrollWidth > e.clientWidth + 1 && e.clientWidth) bad.push(`${name} cut`)
    }
    rows[r.dataset.instanceId] = { h: +R.height.toFixed(1), at, bad }
  }
  return { w, rows, scroll: list.scrollWidth - list.clientWidth }
})
const lefts = (got, column) => Object.values(got.rows).map((r) => r.at[column]?.x).filter((x) => x !== undefined)
const spread = (got, column) => { const v = lefts(got, column); return v.length ? +(Math.max(...v) - Math.min(...v)).toFixed(1) : null }
module.exports = {
  html, read, COLUMNS, spread, lefts,
  text: (f) => fs.readFileSync(f, 'utf8'), json: (f) => JSON.parse(fs.readFileSync(f, 'utf8')),
  launch: (repo, engine = 'chromium') => require(path.join(repo, 'node_modules/@playwright/test'))[engine].launch({ headless: true, timeout: 30000, executablePath: engine === 'chromium' ? process.env.CHROME_BIN : process.env.WEBKIT_BIN, args: engine === 'chromium' ? ['--use-mock-keychain'] : [] }),
  open: async (b, { touch, width = 1300 }) => { const c = await b.newContext({ hasTouch: touch, isMobile: touch, viewport: { width, height: 1650 } }); return c.newPage() },
}
