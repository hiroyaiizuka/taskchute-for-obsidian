/**
 * AI Task - the headless dispatcher shared by agents whose CLI prints a
 * stream of JSON lines. What differs between them (the argv and how a line
 * reads) is the `StreamJsonCommand` each agent definition supplies.
 */

import type { AiStreamEvent } from '@/features/ai-task/types'
import type { ProcessGateway } from '../NodeProcessGateway'
import type { AiStreamLineParser } from '../streams/StreamJsonParser'
import { HeadlessCliDispatcher } from './Dispatcher'
import type { AiGraceTimer, AiRunRequest } from './Dispatcher'

export interface StreamJsonCommand {
  /** The argv for one run, the binary excluded. `resumeSessionId` is never empty. */
  args(run: { prompt: string; extraArgs: readonly string[]; resumeSessionId?: string }): string[]
  /** One stdout line as stream events. */
  parseLine(line: string): AiStreamEvent[]
  /** A per-run parser, for a CLI whose events span several lines. */
  createParser?(): AiStreamLineParser
}

export class StreamJsonDispatcher extends HeadlessCliDispatcher {
  constructor(
    gateway: ProcessGateway,
    private readonly command: StreamJsonCommand,
    graceTimer?: AiGraceTimer,
  ) {
    super(gateway, graceTimer)
  }

  protected buildArgs(request: AiRunRequest): string[] {
    const resumeSessionId = request.resumeSessionId || undefined
    return this.command.args({
      prompt: request.prompt,
      extraArgs: request.extraArgs ?? [],
      ...(resumeSessionId ? { resumeSessionId } : {}),
    })
  }

  protected parseLine(line: string): AiStreamEvent[] {
    return this.command.parseLine(line)
  }

  protected createLineParser(): AiStreamLineParser {
    return this.command.createParser?.() ?? super.createLineParser()
  }
}
