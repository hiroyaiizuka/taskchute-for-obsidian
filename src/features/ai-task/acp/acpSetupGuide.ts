/**
 * What the user runs to get what an agent needs, on each OS. The commands are
 * only shown and copied: the plugin never runs them.
 *
 * Sources and how sure each one is: the makers' own pages (12/2026), except
 * Cursor's, whose page forwards elsewhere, and so has no link.
 */

import type { AiTaskHost } from '../types'
import type { AcpSetupItemId } from './acpSetup'

/** The OS whose steps are shown; Linux takes those of a Mac where they are the same. */
export type SetupPlatform = 'mac' | 'windows' | 'linux'

export interface SetupGuide {
  /** For PowerShell on Windows. */
  command?: string
  /** The maker's own page on it. */
  link?: string
}

type PerPlatform = Partial<Record<SetupPlatform, string>>

const everywhere = (command: string): PerPlatform => ({ mac: command, windows: command, linux: command })
const shell = (mac: string, windows: string): PerPlatform => ({ mac, windows, linux: mac })

interface AgentCommands {
  install?: PerPlatform
  update?: PerPlatform
  signIn?: PerPlatform
  link?: string
}

const NODE: Pick<AgentCommands, 'install' | 'link'> = {
  install: { mac: 'brew install node', windows: 'winget install OpenJS.NodeJS.LTS' },
  link: 'https://nodejs.org/',
}

const ADAPTERS: Partial<Record<AiTaskHost, PerPlatform>> = {
  claude: everywhere('npm install -g @agentclientprotocol/claude-agent-acp'),
  codex: everywhere('npm install -g @agentclientprotocol/codex-acp'),
}

const CLIS: Record<AiTaskHost, AgentCommands> = {
  claude: {
    install: shell('curl -fsSL https://claude.ai/install.sh | bash', 'irm https://claude.ai/install.ps1 | iex'),
    update: everywhere('claude update'),
    signIn: everywhere('claude auth login'),
    link: 'https://code.claude.com/docs/en/setup',
  },
  // Its adapter brings the CLI, so it signs in from the chat.
  codex: {},
  cursor: {
    install: shell('curl https://cursor.com/install -fsS | bash', "irm 'https://cursor.com/install?win32=true' | iex"),
    signIn: everywhere('cursor-agent login'),
  },
  antigravity: {
    install: shell('curl -fsSL https://antigravity.google/cli/install.sh | bash', 'irm https://antigravity.google/cli/install.ps1 | iex'),
    update: everywhere('agy update'),
    signIn: everywhere('agy login'),
    link: 'https://antigravity.google/docs',
  },
}

/** How to solve an item that is missing, too old, or not signed in; empty when a command does not help. */
export function acpSetupGuide(
  host: AiTaskHost,
  item: AcpSetupItemId,
  state: 'missing' | 'outdated' | 'signedOut',
  platform: SetupPlatform,
): SetupGuide {
  const cli = CLIS[host]
  const guide = (commands: PerPlatform | undefined, link?: string): SetupGuide => ({
    ...(commands?.[platform] ? { command: commands[platform] } : {}),
    ...(link ? { link } : {}),
  })
  if (item === 'node') return guide(NODE.install, NODE.link)
  if (item === 'adapter') return guide(ADAPTERS[host])
  if (item === 'cli') return state === 'outdated' ? guide(cli.update ?? cli.install) : guide(cli.install, cli.link)
  if (item === 'signIn' && state === 'signedOut') return guide(cli.signIn)
  return {}
}
