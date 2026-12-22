import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { commonmarkLanguage } from '@codemirror/lang-markdown'
import { changedAfter, covered, stages, syncedStage } from './profiles.mjs'
import { git, inspect, isRelease, range, scope } from './scope.mjs'

const read = path => readFileSync(path, 'utf8')
const skills = '.agents/skills'
const map = skills + '/verify/features'
const model = skills + '/proposal-inbox'
const entries = [
  'src/features/core/services/TaskCreationService.ts', 'src/features/log/services/ExecutionLogService.ts',
  'src/features/goal/ui', 'src/ui/project/ProjectBoardView.ts', 'src/features/goal/goalSessionPrompts.ts',
]

function evidence(body) {
  let end = 0
  const parts = []
  const refs = new Map()
  const images = []
  const text = node => node ? body.slice(node.from, node.to) : ''
  const key = label => label.trim().replace(/\s+/g, ' ').toLowerCase()
  commonmarkLanguage.parser.parse(body).iterate({
    enter(node) {
      if (node.name === 'Image' || node.name === 'LinkReference') {
        const url = text(node.node.getChild('URL')).replace(/^<|>$/g, '')
        const explicit = text(node.node.getChild('LinkLabel')).slice(1, -1)
        const label = key(explicit || text(node).slice(2).split(']')[0])
        if (node.name === 'Image') images.push({ url, label })
        else if (!refs.has(label)) refs.set(label, url)
      }
      if (!['FencedCode', 'CodeBlock', 'InlineCode', 'CommentBlock', 'Comment', 'LinkReference'].includes(node.name)) return
      parts.push(body.slice(end, node.from))
      end = node.to
      return false
    },
  })
  const prose = [...parts, body.slice(end)].join(' ')
  const markdown = images.map(({ url, label }) => url || refs.get(label))
  const html = Array.from(prose.matchAll(/<img\b[^>]*?\bsrc=["']([^"']+)["']/gi), match => match[1])
  const links = [...markdown, ...html]
    .filter(link => link && (!link.includes(':') || link.startsWith('https://')))
    .map(link => link.split(/[?#]/)[0].replace(/^\.\//, ''))
  return { prose, links }
}

const interactions = new Set([
  'click', 'dblclick', 'contextmenu', 'change', 'input', 'submit', 'autocomplete-selected',
  'focus', 'focusin', 'focusout', 'blur', 'keydown', 'keyup', 'keypress', 'scroll', 'wheel', 'resize',
  'mousedown', 'mouseup', 'mousemove', 'mouseenter', 'mouseleave', 'mouseover', 'mouseout',
  'pointerdown', 'pointerup', 'pointermove', 'pointerenter', 'pointerleave', 'pointerover', 'pointerout',
  'pointercancel', 'pointerrawupdate', 'gotpointercapture', 'lostpointercapture',
  'touchstart', 'touchmove', 'touchend', 'touchcancel',
  'drag', 'dragstart', 'dragend', 'dragenter', 'dragleave', 'dragover', 'drop',
])

function media(files, diff, body, css = '') {
  if (!files.some(file => /^(?:src\/|main\.ts$)|\.css$/i.test(file))) return 'ok'
  const lines = patch => patch.split('\n').filter(line => /^[+-](?![+-]{2})/.test(line))
    .map(line => line.slice(1).trim()).filter(line => line && !/^(?:\/\/|\/\*|\* |\*\/)/.test(line))
  const code = lines(diff).join('\n')
  const interaction = /\b(?:onClick|onclick|onSubmit|onInput|registerDomEvent|onKeydown)\b/.test(code) ||
    [...code.matchAll(/\b(?:addEventListener|removeEventListener|on)\s*\(\s*['"]([^'"\n]+)['"]/g)]
      .some(([, event]) => interactions.has(event)) ||
    /(?:^|\b(?:toggle|button|input|dropdown|select|text|checkbox|slider|control|field))\.onChange\s*\(/im.test(code)
  const visible = /\b(?:createEl|createDiv|createSpan|createElement|setText|setTitle|setButtonText|setIcon|setTooltip|setPlaceholder|setLabel|setDesc|addClass|removeClass|toggleClass|appendChild|replaceChildren)\s*\(/.test(code) ||
    /\.(?:style|classList|className|textContent|innerText|innerHTML|ariaLabel)\b|new Notice\(|\bsetAttribute\(['"](?:aria-|title|placeholder|class)/.test(code)
  if (!interaction && !visible && !lines(css).length) return 'warn: check whether UI changed'
  const { prose, links } = evidence(body.replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, ''))
  const images = new Set(links.filter(link => /\.(png|jpe?g|webp)$/i.test(link)))
  const motion = links.some(link => /\.gif$/i.test(link)) ||
    /(?:https:\/\/|\]\(|<video\b[^>]*\bsrc=["'])[^\s)>"']+\.(gif|mp4|mov|webm)\b/i.test(prose)
  const opaque = /https:\/\/github\.com\/user-attachments\/|https:\/\/user-images\.githubusercontent\.com\//i.test(prose) ||
    links.some(link => !/\.(png|jpe?g|webp|gif|mp4|mov|webm)$/i.test(link))
  if (images.size < 2 || (interaction && !motion)) {
    const reason = images.size < 2 ? 'show distinct before and after images' : 'show the action and result in a GIF or video'
    return (opaque ? 'warn: ' : 'fail: ') + reason
  }
  if (!motion || !/(before|変更前|修正前)/i.test(prose) || !/(after|result|変更後|保存後|修正後)/i.test(prose)) {
    return 'warn: confirm before/after labels and motion for interaction changes'
  }
  return 'ok'
}

const change = ['src/features/goal/ui/AiLaunchPicker.ts']
const click = '+ button.addEventListener("click", handler)'
const before = '![Before](https://example.org/before.png)'
const pair = before + ' ![After](https://example.org/after.png)'
assert.match(media(change, click, before + before), /^fail: show distinct/)
assert.match(media(change, click, pair), /^fail: show the action/)
assert.match(media(change, click, pair + ' https://github.com/user-attachments/assets/unknown'), /^warn:/)
assert.equal(media(change, click, pair + ' ![Flow](https://example.org/flow.gif)'), 'ok')
assert.equal(media(['tests/example.ts'], click, ''), 'ok')
assert.match(media(change, '+ const cache = new Map()', ''), /^warn:/)
assert.match(media(change, '+ signal.addEventListener("abort", cleanup)', ''), /^warn:/)
assert.match(media(change, '+ // button.onClick(handler)', ''), /^warn:/)
assert.match(media(change, '- title.setText("Old")', ''), /^fail: show distinct/)
assert.match(media(['styles.css'], '', '', '+ .button { color: red }'), /^fail: show distinct/)
assert.match(media(['src/ui/project/ProjectBoardView.ts'], click, pair), /^fail: show the action/)
const flow = ' ![Flow](https://example.org/flow.gif)'
const relative = '![Before](./docs/before.png) ![After](docs/after.jpg)'
const controls = [
  ['inline', '`' + pair + '`' + flow, 'fail'],
  ['fenced', '```md\n' + pair + '\n```\n' + flow, 'fail'],
  ['tilde fence', '~~~md\n' + pair + '\n~~~\n' + flow, 'fail'],
  ['inline motion', pair + ' `![Flow](https://example.org/flow.gif)`', 'fail'],
  ['movie only', '![Before](a.gif) ![After](b.gif) https://example.org/flow.mp4', 'fail'],
  ['relative', relative + ' ![Flow](docs/flow.gif)', 'ok'],
  ['references', '![Before][a] ![After][b] ![Flow](demo.gif)\n\n[a]: ./before.png\n[b]: ./after.png', 'ok'],
  ['spaces', '![Before](<shots/before 1.png>) ![After](<shots/after 2.png>) ![Flow](demo.gif)', 'ok'],
  ['unused definitions', '![Flow](demo.gif)\n\n[a]: ./before.png\n[b]: ./after.png', 'fail'],
  ['unused motion', pair + '\n\n[f]: https://example.org/flow.gif', 'fail'],
  ['relative HTML', '<img alt="Before" src="a.png"><img alt="After" src="b.png">' + flow, 'ok'],
  ['reference motion', pair + ' ![Flow][f]\n\n[f]: demo.gif', 'ok'],
  ['same reference', '![Before][a] ![After][a] ![Flow](demo.gif)\n\n[a]: ./before.png', 'fail'],
  ['opaque', pair + ' https://github.com/user-attachments/assets/unknown', 'warn'],
]
const outcomes = controls.map(([name, sample]) => {
  const result = media(change, click, sample)
  console.log('Media control', name, result)
  return result.split(':')[0]
})
assert.deepEqual(outcomes, controls.map(([, , expected]) => expected))

function verifyPlan(plan, changed, css, drift) {
  if (plan.files && !plan.release) {
    const result = media(plan.files, changed, plan.body, css)
    assert(!result.startsWith('fail'), result)
    if (result.startsWith('warn')) console.log('::warning::' + result)
  }
  if (plan.strict) assert(!drift, 'Recheck proposal transitions, traces and feature map before advancing Sync.\n' + drift)
}

const proposal = 'src/features/goal/proposal/ProposalInbox.ts'
const asset = 'scripts/verification/replay.mjs'
const unrelated = 'src/features/calendar/services/CalendarService.ts'
const edit = { action: 'edited', changes: { body: {} } }
const retarget = { action: 'edited', changes: { base: { ref: {} } } }
const starter = 'src/features/task-actions/TaskActionAiTaskStarter.ts'
const review = 'src/ui/navigation/NavigationReviewController.ts'
const shared = 'src/ui/navigation/NavigationSectionController.ts'
const internal = [
  media(['src/features/goal/sessionTaskEnd.ts'], '+ const dispose = manager.onChange((record, change) => {', ''),
  media(['src/features/ai-task/services/AiTaskManager.ts'], '- this.listeners.delete(onChange)', ''),
  media(['src/features/core/views/TaskChuteView.ts'], '+ const dispose = manager.onChange(handler)', ''),
  media(['src/features/core/services/TaskNoteWatcher.ts'], "+ metadataCache.on('changed', (note, data, cache) => {", ''),
]
console.log('Session controls', scope({}, [starter]), internal)
assert(internal.every(result => result.startsWith('warn:')))
assert.match(media(change, '+ toggle.onChange(handler)', pair), /^fail: show the action/)
assert.match(media([review], "+ input.on('change', handler)", pair), /^fail: show the action/)
for (const patch of [
  "- wheel.addEventListener('scroll', () => {",
  '+ input.addEventListener("focusin", saveEdit)',
  '+ input.addEventListener("focusout", saveEdit)',
  '+ input.addEventListener("pointerrawupdate", saveEdit)',
]) {
  const results = ['', pair, pair + flow].map(body => media(['src/ui/time/MobileTimePicker.ts'], patch, body))
  console.log('Interaction control', patch, results)
  assert.match(results[0], /^fail: show distinct/)
  assert.match(results[1], /^fail: show the action/)
  assert.equal(results[2], 'ok')
}
for (const [label, event, files, regression, strict] of [
  ['unrelated', {}, [unrelated], false, false],
  ['review only', {}, [review], false, false],
  ['shared navigation', {}, [shared], true, false],
  ['review and shared', {}, [review, shared], true, false],
  ['body', edit, [proposal], false, false],
  ['body of a verification change', edit, [proposal, asset], false, true],
  ['base', retarget, [proposal], true, false],
  ['session start', {}, [starter], true, false],
  ['task creation', {}, ['src/features/recipe/services/TaskRecipeAssignmentService.ts'], true, false],
  ['move out', {}, [proposal, unrelated], true, false],
  ['mixed', {}, [unrelated, 'src/services/TimerService.ts'], true, false],
  ['verification', {}, [proposal, asset], true, true],
  ['main or weekly', undefined, [], true, true],
]) {
  const plan = scope(event, files)
  assert.deepEqual(plan, { regression, strict }, label)
  if (strict) assert.throws(() => verifyPlan(plan, '', '', proposal), /Recheck proposal/)
  else verifyPlan(plan, '', '', proposal)
  verifyPlan(plan, '', '', '')
  console.log('Scope control', label, plan)
}
const editedUI = { ...scope(edit, change), files: change }
assert.throws(() => verifyPlan({ ...editedUI, body: pair }, click, '', ''), /show the action/)
verifyPlan({ ...editedUI, body: pair + flow }, click, '', '')

const pull = (base, head, repo = 'owner/plugin') => ({
  base: { ref: base, repo: { full_name: 'owner/plugin' } }, head: { ref: head, repo: { full_name: repo } },
})
assert(isRelease(pull('main', 'release/3.1.11')))
assert(!isRelease(pull('main', 'feat/release')))
assert(!isRelease(pull('main', 'release/fix-button')))
assert(!isRelease(pull('release/3.1.11', 'release/3.1.10')))
assert(!isRelease(pull('main', 'release/3.1.11', 'fork/plugin')))
verifyPlan({ ...scope({}, change), files: change, body: '', release: true }, click, '', '')

// Real merges on main: a fix branch taking in its release branch, then release 3.1.10 landing on 3.1.9.
assert.equal(changedAfter('a1060d2d3e5817e1af7949150f09f22cdf59771c', '4ed584e4ca4b82f61444daa47f6be1f045c233cb'), undefined)
assert.equal(changedAfter('523b725a946e8afc6b290dc74c423ee047a8deee', '8861b5adbd50ef38aa1ccbdb624e229c628d962d'), '8861b5adbd50ef38aa1ccbdb624e229c628d962d')

const plan = inspect()
console.log('Regression:', plan.regression, 'Strict maintenance:', plan.strict)
let drift = ''
if (plan.strict) {
  for (const skill of ['verify', 'proposal-inbox']) {
    const dir = skills + '/' + skill + '/'
    const text = read(dir + 'SKILL.md')
    assert(text.startsWith('---\nname: ' + skill + '\ndescription: ') && text.includes('\n---\n'))
    for (const [,link] of text.matchAll(/\]\(([^)]+)\)/g)) read(dir + link)
  }
  const pages = [...read(map + '/README.md').matchAll(/\]\(\.\/([\w-]+\.md)\)/g)]
  assert(pages.length >= 3 && pages.length <= 5)
  for (const [,page] of pages) {
    assert.deepEqual(read(map + '/' + page).match(/^## .+$/gm), [
      '## Sub-features', '## How to get to it (user POV)', '## Driving it with Playwright', '## Gotchas',
    ])
  }

  const doc = read(model + '/SKILL.md')
  for (const [stage, [sha]] of Object.entries(stages)) assert(doc.includes('Sync ' + stage + ': ' + sha))
  const stage = syncedStage()
  const sync = stages[stage ?? 'control'][0]
  console.log('Proposal Sync', stage, sync)
  if (!stage) drift = git('diff', '--no-renames', '--name-only', sync, 'HEAD', '--', ...covered) || 'Unknown manifest'
  const paths = git('diff', '--no-renames', '--name-only', stages.control[0], 'HEAD', '--', ...entries)
  if (paths) console.log('::warning::Recheck the affected feature entries with /maintain-verification-skill')
  console.log('Weekly review: /maintain-verification-skill and /maintain-formal-verification-skill')
  console.log('Changed entry points', paths || 'none')
}
// Follow renames here, so that moving a file does not read as new UI.
const diff = (...paths) => plan.files ? git('diff', '-M', '-U0', range, '--', ...paths) : ''
verifyPlan(plan, diff('src', 'main.ts', ':!*.css'), diff('*.css'), drift)
