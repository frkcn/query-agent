import { createServer, type Server } from 'node:http'

export function startHealthServer(port: number, isReady: () => boolean): Server {
  return createServer((req, res) => {
    if (req.url === '/healthz') {
      const ok = isReady()
      res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok }))
      return
    }
    res.writeHead(404).end()
  }).listen(port)
}
