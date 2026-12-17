import type { Readable, Writable } from 'node:stream'

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }
type Message = {
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { message: string }
}

const HEADER_END = '\r\n\r\n'

/** Minimal JSON-RPC 2.0 over LSP's Content-Length framing; enough for one language server child. */
export class LspConnection {
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private buffer = Buffer.alloc(0)
  private closed: Error | null = null
  onNotification: (method: string, params: unknown) => void = () => undefined
  /** Answers server-to-client requests; unknown ones get null, which every LSP client may send. */
  onRequest: (method: string, params: unknown) => unknown = () => null

  constructor(
    input: Readable,
    private readonly output: Writable
  ) {
    input.on('data', (chunk: Buffer) => this.read(chunk))
  }

  request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (this.closed) {
      return Promise.reject(this.closed)
    }
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        if (this.pending.delete(id)) {
          this.notify('$/cancelRequest', { id })
          reject(new Error('aborted'))
        }
      }
      this.pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(value as T)
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        }
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    if (!this.closed) {
      this.send({ jsonrpc: '2.0', method, params })
    }
  }

  close(reason: Error): void {
    this.closed ??= reason
    for (const job of this.pending.values()) {
      job.reject(reason)
    }
    this.pending.clear()
  }

  private send(message: object): void {
    const body = Buffer.from(JSON.stringify(message), 'utf8')
    this.output.write(`Content-Length: ${body.length}${HEADER_END}`)
    this.output.write(body)
  }

  private read(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const headerEnd = this.buffer.indexOf(HEADER_END)
      if (headerEnd === -1) {
        return
      }
      const header = this.buffer.subarray(0, headerEnd).toString('ascii')
      const length = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1])
      const start = headerEnd + HEADER_END.length
      if (!Number.isFinite(length)) {
        // Unframed garbage: drop the header and resynchronise on the next one.
        this.buffer = this.buffer.subarray(start)
        continue
      }
      if (this.buffer.length < start + length) {
        return
      }
      const body = this.buffer.subarray(start, start + length).toString('utf8')
      this.buffer = this.buffer.subarray(start + length)
      try {
        this.dispatch(JSON.parse(body) as Message)
      } catch {
        // A malformed message must not kill the reader.
      }
    }
  }

  private dispatch(message: Message): void {
    if (message.method === undefined) {
      const job = this.pending.get(Number(message.id))
      if (job) {
        this.pending.delete(Number(message.id))
        if (message.error) {
          job.reject(new Error(message.error.message))
        } else {
          job.resolve(message.result ?? null)
        }
      }
      return
    }
    if (message.id === undefined) {
      this.onNotification(message.method, message.params)
      return
    }
    let result: unknown = null
    try {
      result = this.onRequest(message.method, message.params) ?? null
    } catch {
      result = null
    }
    this.send({ jsonrpc: '2.0', id: message.id, result })
  }
}
