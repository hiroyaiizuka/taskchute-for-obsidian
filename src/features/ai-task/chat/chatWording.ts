import type { PermissionOption } from '@agentclientprotocol/sdk'
import { getCurrentLocale, t } from '@/i18n'
import { getAcpAgent } from '../acp/acpAgents'
import { getAiAgent } from '../agents'
import type { AiTaskHost } from '../types'
import type { ChatNotice } from './ChatConversation'
import type { ChatChoice } from './chatLaunchSettings'

/** An agent as the one spoken to: "Claude", not "Claude Code". */
export function chatAgentName(host: AiTaskHost): string {
  return host === 'claude' ? 'Claude' : agentLabel(host)
}

/** An agent as the program that did something: "Claude Code". */
export function agentLabel(host: AiTaskHost): string {
  const { label } = getAiAgent(host)
  return t(`taskChuteView.${label.key}`, label.fallback)
}

/** Its agent was connected to, and has no such conversation. */
export function notFoundText(host: AiTaskHost): string {
  return t('aiChat.unread.notFound', '{agent} was asked too, and did not find it.', { agent: chatAgentName(host) })
}

export function chatNoticeText(host: AiTaskHost, notice: ChatNotice): string {
  const agent = chatAgentName(host)
  if (typeof notice === 'object' && 'startedIn' in notice) {
    return t('aiChat.notice.startedIn', '"{wanted}" is not available, so it started in "{startedIn}".', { ...notice })
  }
  if (typeof notice === 'object') {
    return t(`aiChat.notice.${notice.missing}`, 'A chosen setting is not available.', { agent })
  }
  return t(`aiChat.notice.${notice}`, notice, { agent })
}

/** What the agents call their permissions, which they only tell once connected. */
const MODE_NAMES: Readonly<Partial<Record<AiTaskHost, Readonly<Record<string, string>>>>> = {
  claude: { default: 'Manual', auto: 'Auto', acceptEdits: 'Accept edits', plan: 'Plan', bypassPermissions: 'Bypass permissions' },
  codex: { 'read-only': 'Read-only', 'workspace-write': 'Workspace access', agent: 'Auto review', 'agent-full-access': 'Full access' },
}

/** A permission by its agent's own name for it; undefined when that is none TaskChute knows. */
export function modeNamed(host: AiTaskHost, value: string | undefined): ChatChoice | undefined {
  const names = MODE_NAMES[host]
  const name = names && value && Object.hasOwn(names, value) ? names[value] : undefined
  return value && name ? { value, name: agentText(name) } : undefined
}

/** What a chat can be put in before its agent tells its own choices, `current` among them. Full access is the last one. */
export function modesToStartIn(host: AiTaskHost, current: ChatChoice): ChatChoice[] {
  const { modes } = getAcpAgent(host)
  if (!modes) return []
  const choices = [modes.manual, modes.auto, modes['skip-permissions']].flatMap((value) => modeNamed(host, value) ?? [])
  if (current.value && !choices.some(({ value }) => value === current.value)) choices.splice(-1, 0, current)
  return choices
}

/** The permission a past chat goes on in when its record does not say one. What a Bot does is set up beforehand; anything else asks. */
export function modeWithoutRecord(host: AiTaskHost, isOfBot: boolean): ChatChoice {
  const { modes } = getAcpAgent(host)
  return modeNamed(host, modes?.[isOfBot ? 'auto' : 'manual']) ??
    // One that has no other.
    { value: 'manual', name: t('aiChat.permissions.fixed', '{name} (fixed)', { name: agentText('Manual') }) }
}

/**
 * Why a message waits that was written while `shown` was on screen, empty when the permission was not known there.
 * Without `actual` the agent did not say which one it is in. `isRefused`: the person asked for `shown` and the agent did not do it.
 */
export function heldForPermission(shown: string, actual?: string, isRefused = false): string {
  const isJa = getCurrentLocale() === 'ja'
  let why = isJa ? `権限が「${shown}」になったか確かめられないため` : `it could not be confirmed that permissions are ${shown}`
  if (actual && isRefused) {
    why = isJa ? `権限を「${shown}」に変えられず「${actual}」のままのため` : `permissions are still ${actual}, not ${shown}`
  } else if (actual) {
    why = isJa
      ? `権限が${shown && `「${shown}」ではなく`}「${actual}」で始まったため`
      : `permissions started as ${actual}${shown && `, not ${shown}`}`
  }
  return isJa
    ? `${why}、まだ送っていません。このままでよければ「今すぐ送る」を押してください。`
    : `Not sent yet: ${why}. To go on like this, press "Send now".`
}

/** Japanese for the fixed English texts agents send. What is not here stays as it was sent. */
const JA: Readonly<Record<string, string>> = {
  // Settings
  model: 'モデル',
  effort: '思考',
  'reasoning effort': '思考',
  mode: 'モード',
  'fast mode': '高速モード',
  speed: '速さ',
  'collaboration mode': '進め方',
  // Models
  'default (recommended)': '標準（おすすめ）',
  // Efforts
  default: '標準',
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '特高',
  max: '最大',
  ultra: 'ウルトラ',
  on: 'オン',
  off: 'オフ',
  standard: '標準',
  fast: '高速',
  // Modes
  manual: '毎回確認',
  'always ask': '毎回確認',
  'accept edits': '編集を自動で許可',
  plan: '計画',
  auto: '自動',
  'bypass permissions': '確認なし',
  'read-only': '読み取りのみ',
  'read only': '読み取りのみ',
  'workspace access': '作業フォルダへのアクセス',
  'auto review': '自動で確認',
  'full access': 'フルアクセス',
  'always ask before making changes': '変更する前に毎回確認します。',
  'automatically accept all file edits': 'すべてのファイル編集を自動で許可します。',
  'create a plan before making changes': '変更の前に計画を立てます。',
  'claude handles permission decisions': 'Claude が許可を判断します。',
  'accepts all permissions': 'すべての操作を許可します。',
  'requires approval to edit files and access the internet.': 'ファイルの編集や通信の前に確認します。',
  'edit workspace files; ask before writing outside the workspace or accessing the network.': '作業フォルダ内は編集できます。外への書き込みや通信は確認します。',
  'only ask for actions detected as potentially unsafe': '危険の可能性がある操作だけ確認します。',
  'unrestricted access to the internet and any file on your computer': 'すべてのファイルとインターネットへのアクセスを許可します。',
  // Permissions
  yes: '許可する',
  no: '許可しない',
  'yes, proceed': '許可する',
  'yes, auto-accept edits': 'はい（編集は自動で許可）',
  'yes, manually approve edits': 'はい（編集は毎回確認）',
  'yes, and use auto mode': 'はい（自動モードにする）',
  'yes, and bypass permissions': 'はい（以後は確認なし）',
  'yes, enter plan mode': 'はい、計画を立てる',
  'no, start implementing now': 'いいえ、すぐに始める',
  'no, keep planning': 'いいえ、計画を続ける',
  'yes, implement this plan': 'はい、この計画で進める',
  'no, continue without running it': '実行せずに続ける',
  'no, and tell codex what to do differently': '許可しない（別の指示を出す）',
  'yes, and allow this host in the future': 'この接続先はこれからも許可',
  'no, and block this host in the future': 'この接続先はこれからも許可しない',
  'yes, grant these permissions for this turn': '今回だけ許可',
  'yes, grant for this turn with strict auto review': '今回だけ許可（自動で厳しく確認）',
  'no, continue without permissions': '許可せずに続ける',
  // Sign-ins
  'claude subscription': 'Claude のプラン',
  'log in with google': 'Google でログイン',
}

/** A text of the agent in the user's language, where it is one of the fixed ones. */
export function agentText(text: string): string {
  if (getCurrentLocale() !== 'ja') return text
  const known = JA[text.trim().toLowerCase()]
  if (known) return known
  const again = /^Yes, and don't ask again for (?:commands that start with )?`?(.+?)`?( commands)?$/u.exec(text)
  return again ? `「${again[1]}」は次から確認しない` : text
}

const TITLE_VERBS: Readonly<Record<string, string>> = { Read: 'を読む', Edit: 'を編集する', Write: 'を書き換える' }

/** What a tool call does, such as "Edit notes.md". */
export function toolTitle(title: string): string {
  if (getCurrentLocale() !== 'ja') return title
  const match = /^(Read|Edit|Write)\s+(\S.*)$/u.exec(title.trim())
  return match ? `「${match[2]}」${TITLE_VERBS[match[1]]}` : agentText(title)
}

/** The button of an answer to a question. An agent may offer several of a kind: those keep the agent's words. */
export function permissionText(option: PermissionOption, options: readonly PermissionOption[]): string {
  const alone = options.filter(({ kind }) => kind === option.kind).length === 1
  if (alone && option.kind === 'allow_always' && /this (?:session|conversation)|for these files$/iu.test(option.name)) {
    return t('aiChat.permission.always', 'Allow for this chat')
  }
  // Plain ones only: "Yes, enter plan mode" says more than "Allow" does.
  if (/^(?:yes|allow(?: once)?|yes, proceed)$/iu.test(option.name)) return t('aiChat.permission.allow', 'Allow')
  if (/^(?:no|reject|deny)$/iu.test(option.name)) return t('aiChat.permission.reject', 'Do not allow')
  return agentText(option.name)
}

/** "today 14:05". */
export function dayAndTime(at: number): string {
  const locale = getCurrentLocale()
  const day = (time: number): number => new Date(time).setHours(0, 0, 0, 0)
  const days = Math.round((day(at) - day(Date.now())) / 86_400_000)
  const time = new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  const date =
    days > -2
      ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day')
      : new Date(at).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })
  return `${date} ${time}`
}
