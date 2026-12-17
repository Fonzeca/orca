import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { LspConnection } from './lsp-connection'

const frame = (message: object): Buffer => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body])
}

function setup() {
  const fromServer = new PassThrough()
  const toServer = new PassThrough()
  const sent: string[] = []
  toServer.on('data', (chunk: Buffer) => sent.push(chunk.toString('utf8')))
  return { conn: new LspConnection(fromServer, toServer), fromServer, sent }
}

describe('LspConnection', () => {
  it('resolves a response split across chunks, with multi-byte text', async () => {
    const { conn, fromServer } = setup()
    const answer = conn.request<{ name: string }>('x', {})
    const bytes = frame({ id: 1, result: { name: 'Año' } })
    fromServer.write(bytes.subarray(0, 7))
    fromServer.write(bytes.subarray(7, -3))
    fromServer.write(bytes.subarray(-3))
    await expect(answer).resolves.toEqual({ name: 'Año' })
  })

  it('reads two messages from one chunk and answers server requests', async () => {
    const { conn, fromServer, sent } = setup()
    const notes: string[] = []
    conn.onNotification = (method) => notes.push(method)
    conn.onRequest = (method) => (method === 'workspace/configuration' ? [42] : undefined)
    fromServer.write(
      Buffer.concat([
        frame({ method: 'language/status', params: { type: 'ServiceReady' } }),
        frame({ id: 'srv-1', method: 'workspace/configuration', params: {} }),
        frame({ id: 'srv-2', method: 'client/registerCapability', params: {} })
      ])
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(notes).toEqual(['language/status'])
    expect(sent.join('')).toContain('"id":"srv-1","result":[42]')
    expect(sent.join('')).toContain('"id":"srv-2","result":null')
  })

  it('rejects on error responses, abort (sending $/cancelRequest) and close', async () => {
    const { conn, fromServer, sent } = setup()
    const failing = conn.request('a', {})
    fromServer.write(frame({ id: 1, error: { code: -1, message: 'boom' } }))
    await expect(failing).rejects.toThrow('boom')

    const controller = new AbortController()
    const aborted = conn.request('b', {}, controller.signal)
    controller.abort()
    await expect(aborted).rejects.toThrow('aborted')
    expect(sent.join('')).toContain('"method":"$/cancelRequest","params":{"id":2}')

    const pending = conn.request('c', {})
    conn.close(new Error('gone'))
    await expect(pending).rejects.toThrow('gone')
    await expect(conn.request('d', {})).rejects.toThrow('gone')
  })
})
