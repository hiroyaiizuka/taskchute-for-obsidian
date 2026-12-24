/**
 * Programs an agent needs besides its own CLI before the plugin can talk to
 * it over ACP (Agent Client Protocol): Node.js, and an adapter for the CLIs
 * that do not speak ACP themselves. Found by BinaryLocator like the CLIs.
 */

import type { LocatableProgram } from '../agents/AiAgentDefinition'
import { windowsJoin } from '../agents/windowsPaths'

export const ACP_PROGRAM_IDS = ['node', 'claude-agent-acp', 'codex-acp'] as const
export type AcpProgramId = (typeof ACP_PROGRAM_IDS)[number]

/** An adapter installed with `npm install -g @agentclientprotocol/<command>`. */
function npmAdapter(command: string): LocatableProgram {
  return {
    command,
    windows: {
      nativeExecutables: () => [],
      packageEntrypoints: (npmDirectory) => [
        windowsJoin(npmDirectory, 'node_modules', '@agentclientprotocol', command, 'dist', 'index.js'),
      ],
    },
  }
}

export const ACP_PROGRAMS: Record<AcpProgramId, LocatableProgram> = {
  node: {
    command: 'node',
    windows: {
      nativeExecutables: (dirs) => [
        windowsJoin(dirs.programFiles, 'nodejs', 'node.exe'),
        windowsJoin(dirs.localAppData, 'Programs', 'nodejs', 'node.exe'),
        windowsJoin(dirs.userProfile, '.volta', 'bin', 'node.exe'),
        windowsJoin(dirs.userProfile, 'scoop', 'apps', 'nodejs', 'current', 'node.exe'),
      ],
      packageEntrypoints: () => [],
    },
  },
  'claude-agent-acp': npmAdapter('claude-agent-acp'),
  'codex-acp': npmAdapter('codex-acp'),
}
