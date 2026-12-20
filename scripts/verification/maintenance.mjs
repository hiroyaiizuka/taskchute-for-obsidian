import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parser } from '@lezer/markdown'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
const read = path => readFileSync(path, 'utf8')
const skills = '.agents/skills'
const map = skills + '/verify/features'
const model = skills + '/proposal-inbox'
const covered = [
  'src/features/goal/proposal', 'src/features/goal/goalSession.ts',
  'src/features/project/instructions/ProjectInstructionsStore.ts',
]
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
  parser.parse(body).iterate({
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

function media(files, diff, body) {
  const ui = files.some(file => /\.css$|^src\/.*(?:\/(?:views?|ui)\/|Modal\.ts$|View\.ts$|Picker\.ts$)/i.test(file))
  if (!ui) return files.some(file => file.startsWith('src/')) ? 'warn: check whether UI changed' : 'ok'
  const { prose, links } = evidence(body.replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, ''))
  const images = new Set(links.filter(link => /\.(png|jpe?g|webp)$/i.test(link)))
  const interaction = /^[+-].*(?:addEventListener|onClick|\.onclick|onChange|onSubmit|\.on\(['"](?:click|change|input))/m.test(diff)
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

if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
  const { pull_request: pr } = JSON.parse(read(process.env.GITHUB_EVENT_PATH))
  const range = 'HEAD^1...HEAD^2'
  const files = git('diff', '--name-only', '-z', range).split('\0')
  const result = media(files, git('diff', '-U0', range, '--', 'src'), pr.body ?? '')
  if (result.startsWith('warn')) console.log('::warning::' + result)
  assert(!result.startsWith('fail'), result)
}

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

const sync = read(model + '/SKILL.md').match(/^Sync: ([0-9a-f]{40})$/m)?.[1]
assert(sync, 'Record the last inspected product commit')
const drift = git('diff', '--name-only', sync, 'HEAD', '--', ...covered)
const paths = git('diff', '--name-only', sync, 'HEAD', '--', ...entries)
if (paths) console.log('::warning::Recheck the affected feature entries with /maintain-verification-skill')
console.log('Weekly review: /maintain-verification-skill and /maintain-formal-verification-skill')
console.log('Changed entry points', paths || 'none')
assert(!drift, 'Recheck proposal transitions, traces and feature map before advancing Sync.\n' + drift)
