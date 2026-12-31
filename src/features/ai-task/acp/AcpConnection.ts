/**
 * JSON-RPC 2.0 over an agent's stdin and stdout, one message a line: the
 * transport of ACP (Agent Client Protocol).
 *
 * Written here rather than taken from @agentclientprotocol/sdk, whose types
 * are used: the SDK checks every message with zod, which adds 150 KB to
 * main.js and builds its checks with `new Function`.
 */

/** An error the agent answered a request with. */
export class AcpRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
    this.name = 'AcpRequestError'
  }
}

export interface AcpConnectionHandlers {
  /**
   * Answers a request of the agent. Return undefined for a method that is not
   * supported. `signal` aborts when the agent no longer waits for the answer.
   */
  onRequest(method: string, params: unknown, signal: AbortSignal): Promise<unknown> | undefined
  onNotification(method: string, params: unknown): void
}

const CANCEL_REQUEST = '$/cancel_request'
const METHOD_NOT_FOUND = -32601
const INTERNAL_ERROR = -32603

interface PendingRequest {
  prompt: boolean
  resolve(result: unknown): void
  reject(error: Error): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toRequestError(error: unknown): AcpRequestError {
  if (!isRecord(error)) return new AcpRequestError(INTERNAL_ERROR, 'Unknown error')
  const { code, message, data } = error
  // An "Internal error" keeps what went wrong in its details.
  const details = isRecord(data) && typeof data['details'] === 'string' ? data['details'] : ''
  const text = typeof message === 'string' ? message : ''
  return new AcpRequestError(
    typeof code === 'number' ? code : INTERNAL_ERROR,
    code === INTERNAL_ERROR && details ? details : text || details || 'Unknown error',
    data,
  )
}

export class AcpConnection {
  private readonly pending = new Map<number, PendingRequest>()
  /** The agent's requests that are being answered, by their id. */
  private readonly answering = new Map<unknown, AbortController>()
  private nextId = 0
  private buffer = ''
  private closedWith: Error | null = null

  constructor(
    private readonly write: (line: string) => void,
    private readonly handlers: AcpConnectionHandlers,
  ) {}

  /** Takes what the agent wrote to stdout, in chunks of any size. */
  receive(chunk: string): void {
    // Only the new part can hold a line's end: a long line comes in many chunks.
    let end = chunk.indexOf('\n')
    if (end === -1) {
      this.buffer += chunk
      return
    }
    let rest = chunk
    let head = this.buffer
    this.buffer = ''
    while (end !== -1) {
      const line = head + rest.slice(0, end)
      head = ''
      rest = rest.slice(end + 1)
      this.receiveLine(line)
      end = rest.indexOf('\n')
    }
    this.buffer = rest
  }

  /** Aborted, the request fails with the signal's reason and the agent is told. `onAnswer` comes before the next line is read. */
  request<T>(method: string, params: unknown, signal?: AbortSignal, onAnswer?: (answer: T) => void): Promise<T> {
    if (this.closedWith) return Promise.reject(this.closedWith)
    const id = this.nextId
    this.nextId += 1
    return new Promise<T>((resolve, reject) => {
      const answer = (result: unknown): void => {
        resolve(result as T)
        onAnswer?.(result as T)
      }
      this.pending.set(id, { prompt: method === 'session/prompt', resolve: answer, reject })
      this.send({ id, method, params })
      signal?.addEventListener('abort', () => {
        if (!this.pending.delete(id)) return
        this.notify(CANCEL_REQUEST, { requestId: id })
        reject(signal.reason as Error)
      })
    })
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params })
  }

  /** Fails what is still waiting for an answer, and every request from now on. */
  close(error: Error): void {
    if (this.closedWith) return
    this.closedWith = error
    const waiting = Array.from(this.pending.values())
    this.pending.clear()
    for (const request of waiting) request.reject(error)
  }

  private send(message: Record<string, unknown>): void {
    if (this.closedWith) return
    this.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  private receiveLine(line: string): void {
    if (this.closedWith || line.trim().length === 0) return
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return // Not a message: a program the agent started may print to its stdout.
    }
    if (!isRecord(message)) return
    const { id, method, params } = message
    if (typeof method === 'string') {
      if (id === undefined || id === null) this.receiveNotification(method, params)
      else void this.answer(id, method, params)
      return
    }
    if (typeof id !== 'number') return
    const request = this.pending.get(id)
    if (!request) return
    this.pending.delete(id)
    if (request.prompt) {
      const error = message['error']
      if (message['jsonrpc'] !== '2.0' || 'method' in message || ('error' in message) === ('result' in message) ||
          ('error' in message && (!isRecord(error) || !Number.isInteger(error['code']) || typeof error['message'] !== 'string'))) {
        request.reject(new Error('Invalid response to session/prompt'))
        return
      }
    }
    if ('error' in message) request.reject(toRequestError(message['error']))
    else request.resolve(message['result'])
  }

  private receiveNotification(method: string, params: unknown): void {
    if (method === CANCEL_REQUEST) {
      if (isRecord(params)) this.answering.get(params['requestId'])?.abort()
      return
    }
    try {
      this.handlers.onNotification(method, params)
    } catch (error) {
      // The messages after this one still count: one of them may end the turn.
      console.error(`[AiTask] Failed to handle ${method}`, error)
    }
  }

  private async answer(id: unknown, method: string, params: unknown): Promise<void> {
    const withdrawn = new AbortController()
    this.answering.set(id, withdrawn)
    try {
      const answer = this.handlers.onRequest(method, params, withdrawn.signal)
      if (answer === undefined) {
        this.send({ id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } })
        return
      }
      this.send({ id, result: (await answer) ?? null })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.send({ id, error: { code: INTERNAL_ERROR, message } })
    } finally {
      this.answering.delete(id)
    }
  }
}
