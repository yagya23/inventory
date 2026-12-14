import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { setup, list, change, port } from './model.js'

export function app(file = new URL('./data.sqlite', import.meta.url)) {
  const db = new DatabaseSync(file)
  setup(db)
  const html = readFileSync(new URL('./index.html', import.meta.url))
  const server = createServer(async (req, res) => {
    const reply = (code, data) => {
      res.writeHead(code, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(data))
    }
    const host = req.headers.host
    if (
      !['localhost', '127.0.0.1'].includes(host?.split(':')[0]) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host)
    )
      return reply(403, 'Local access only')
    if (req.url === '/' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Frame-Options': 'DENY',
      })
      return res.end(html)
    }
    if (req.url !== '/api') return reply(404, 'Unknown path')
    try {
      if (req.method === 'POST') {
        if (req.headers['content-type'] !== 'application/json')
          return reply(415, 'Expected JSON')
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (body.length > 4096) return reply(413, 'Too large')
        }
        let input
        try {
          input = JSON.parse(body)
        } catch {
          return reply(400, 'Malformed JSON')
        }
        if (!input || typeof input !== 'object')
          return reply(400, 'Expected object')
        db.exec('BEGIN IMMEDIATE')
        try {
          change(db, input)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      } else if (req.method !== 'GET') return reply(405, 'Unsupported method')
      reply(200, list(db))
    } catch (error) {
      if (error instanceof RangeError) return reply(400, error.message)
      console.error(error)
      reply(500, 'Storage error')
    }
  })
  server.on('close', () => db.close())
  return server
}
if (import.meta.main)
  app().listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port))
