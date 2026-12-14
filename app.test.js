import { Duplex } from 'node:stream'
import test from 'node:test'
import assert from 'node:assert/strict'
import { app } from './server.js'
import { unlinkSync } from 'node:fs'

async function open(t, file = ':memory:') {
  const server = app(file)
  if (process.env.LIVE)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  let closed = false
  t.after(() => (closed ? undefined : close()))
  function close() {
    closed = true
    return new Promise((resolve) => server.close(resolve))
  }
  const url = 'http://127.0.0.1:' + (server.address()?.port || 80)
  async function request(target, options = {}) {
    if (process.env.LIVE) return fetch(target, options)
    const body = options.body || ''
    const headers = Object.entries(options.headers || {}).map(
      ([k, v]) => k + ': ' + v,
    )
    const raw = [
      (options.method || 'GET') + ' ' + new URL(target).pathname + ' HTTP/1.0',
      'Host: 127.0.0.1',
      'Connection: close',
      'Content-Length: ' + Buffer.byteLength(body),
      ...headers,
      '',
      body,
    ]
    return new Promise((resolve, reject) => {
      const chunks = []
      const socket = new Duplex({
        read() {},
        write(chunk, encoding, done) {
          chunks.push(Buffer.from(chunk))
          done()
        },
      })
      socket.once('error', reject)
      socket.once('finish', () => {
        const result = Buffer.concat(chunks).toString()
        resolve(
          new Response(result.slice(result.indexOf('\r\n\r\n') + 4), {
            status: Number(result.split(' ')[1]),
          }),
        )
        socket.destroy()
      })
      server.emit('connection', socket)
      socket.push(Buffer.from(raw.join('\r\n')))
    })
  }
  async function api(data, status = 200) {
    const res = await request(
      url + '/api',
      data
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
          }
        : {},
    )
    assert.equal(res.status, status)
    return res.json()
  }
  return { api, url, close, request }
}
test('serves a parsable client and rejects foreign origins', async (t) => {
  const { url, request } = await open(t)
  const html = await (await request(url)).text()
  new Function(html.split('<script>')[1].split('</script>')[0])
  assert.equal(
    (
      await request(url + '/api', {
        headers: { Origin: 'https://example.org' },
      })
    ).status,
    403,
  )
})
test('survives database reopen', async (t) => {
  const file = './test-' + process.pid + '-' + Date.now() + '.sqlite'
  t.after(() => unlinkSync(file))
  const first = await open(t, file)
  const saved = await first.api(sample)
  await first.close()
  assert.deepEqual(await (await open(t, file)).api(), saved)
})
const sample = { action: 'add', sku: 'a-1', name: 'Cable', qty: 5, minimum: 2 }
test('rejects duplicate SKU and invalid counts', async (t) => {
  const { api } = await open(t)
  await api(sample)
  await api({ ...sample, sku: 'A-1' }, 400)
  await api({ ...sample, sku: 'b', qty: 0.1 }, 400)
  assert.equal((await api()).items.length, 1)
})
test('competing issues cannot overdraw or create phantom movements', async (t) => {
  const { api, url, request } = await open(t)
  await api(sample)
  const move = { action: 'move', id: 1, delta: -3, reason: 'Order' }
  const issue = () =>
    request(url + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(move),
    })
  const results = await Promise.all([issue(), issue()])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400])
  const state = await api()
  assert.equal(state.items[0].qty, 2)
  assert.deepEqual(
    state.history.map((m) => m.delta),
    [-3, 5],
  )
  await api(move, 400)
  assert.equal((await api({ ...move, delta: 4 })).items[0].qty, 6)
})
test('units required to clear the inclusive low stock threshold', async (t) => {
  const { api } = await open(t)
  const state = await api({ ...sample, qty: 0 })
  assert.equal(state.items[0].replenish, 3)
  const add = { action: 'move', id: 1, delta: 2, reason: 'Delivery' }
  assert.equal((await api(add)).items[0].replenish, 1)
  assert.equal((await api(add)).items[0].replenish, 0)
})
