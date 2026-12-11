/**
 * AI Task - Antigravity dispatcher
 *
 * Runs `agy -p PROMPT --output-format stream-json [--resume ID] [...args]`
 * headlessly (verified on agy v1.5.28). Unlike Claude/Codex/Cursor, `-p`
 * (`--print`) takes the prompt string directly as its flag argument (passing
 * `-p --output-format ...` would consume `--output-format` as the prompt).
 * Dash-leading prompts are parsed safely as `-p`'s string argument.
 */

import type { AiStreamEvent } from '@/features/ai-task/types'
import {
  createAntigravityStreamParser,
  parseAntigravityLine,
  type AiStreamLineParser,
} from '../streams/StreamJsonParser'
import { HeadlessCliDispatcher } from './Dispatcher'
import type { AiRunRequest } from './Dispatcher'

export class AntigravityDispatcher extends HeadlessCliDispatcher {
  protected buildArgs(request: AiRunRequest): string[] {
    const args = ['-p', request.prompt, '--output-format', 'stream-json']
    if (request.resumeSessionId !== undefined && request.resumeSessionId.length > 0) {
      args.push('--resume', request.resumeSessionId)
    }
    args.push(...(request.extraArgs ?? []))
    return args
  }

  protected createLineParser(): AiStreamLineParser {
    return createAntigravityStreamParser()
  }

  protected parseLine(line: string): AiStreamEvent[] {
    return parseAntigravityLine(line)
  }
}
