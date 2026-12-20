import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
const read = path => readFileSync(path, 'utf8')
const skills = '.agents/skills'
const map = skills + '/verify/features'
const model = skills + '/proposal-inbox'
const covered = [
  'src/features/goal/proposal', 'src/features/goal/goalSession.ts',
  'src/features/project/instructions/ProjectInstructionsStore.ts',
]

function media(files, diff, body) {
  const ui = files.some(file => /\.css$|^src\/.*(?:\/(?:views?|ui)\/|Modal\.ts$|View\.ts$|Picker\.ts$)/i.test(file))
  if (!ui) return files.some(file => file.startsWith('src/')) ? 'warn: check whether UI changed' : 'ok'
  const prose = body.replace(/<!--[\s\S]*?-->|```[\s\S]*?```/g, '')
  const links = Array.from(prose.matchAll(/!\[[^\]\n]*\]\((https:\/\/[^)\s]+)\)|<img\b[^>]*?\bsrc=["'](https:\/\/[^"']+)["']/gi),
    match => (match[1] ?? match[2]).split(/[?#]/)[0])
  const images = new Set(links.filter(link => /\.(png|jpe?g|webp)$/i.test(link)))
  const interaction = /^[+-].*(?:addEventListener|onClick|\.onclick|onChange|onSubmit|\.on\(['"](?:click|change|input))/m.test(diff)
  const motion = /https:\/\/[^\s)>"']+\.(gif|mp4|mov|webm)\b/i.test(prose)
  const opaque = /https:\/\/github\.com\/user-attachments\/|https:\/\/user-images\.githubusercontent\.com\//i.test(prose)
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
console.log('Media controls detected missing, repeated and opaque evidence and accepted the complete example')

if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
  const { pull_request: pr } = JSON.parse(read(process.env.GITHUB_EVENT_PATH))
  const range = 'HEAD^1...HEAD^2'
  const files = git('diff', '--name-only', '-z', range).split('\0')
  const result = media(files, git('diff', '-U0', range, '--', 'src'), pr.body ?? '')
  if (result.startsWith('warn')) console.log('::warning::' + result)
  assert(!result.startsWith('fail'), result)
}

for (const skill of ['verify', 'proposal-inbox']) {
  const text = read(skills + '/' + skill + '/SKILL.md')
  assert(text.startsWith('---\nname: ' + skill + '\ndescription: ') && text.includes('\n---\n'))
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
console.log('Weekly review: /maintain-verification-skill and /maintain-formal-verification-skill')
assert(!drift, 'Recheck proposal transitions, traces and feature map before advancing Sync.\n' + drift)
