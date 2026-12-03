import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { MinimalControlPlaneService, seedOperationalPreviewState } from '../src/control-plane-core.ts'
import { createControlPlaneWorker } from '../src/worker.ts'

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
}

const port = Number.parseInt(process.env.PORT ?? '8788', 10)
const host = process.env.HOST ?? '127.0.0.1'
const distDir = join(process.cwd(), 'dist/client')

const service = new MinimalControlPlaneService()
seedOperationalPreviewState(service)
const worker = createControlPlaneWorker(service)

const staticAssetFetcher = {
  async fetch(request) {
    const reqUrl = new URL(request.url)
    const relPath = reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, '')
    const safeRel = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '')
    let candidatePath = join(distDir, safeRel)
    if (!existsSync(candidatePath) || statSync(candidatePath).isDirectory()) {
      candidatePath = join(distDir, 'index.html')
    }
    if (!existsSync(candidatePath)) {
      return new Response('Run `npm run build` inside cloud-control-plane first.', { status: 503 })
    }
    const ext = extname(candidatePath)
    const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream'
    return new Response(readFileSync(candidatePath), {
      status: 200,
      headers: { 'content-type': contentType }
    })
  }
}

const server = createServer(async (req, res) => {
  try {
    const proto = 'http'
    const fullUrl = `${proto}://${host}:${port}${req.url ?? '/'}`
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bodyBuffer = Buffer.concat(chunks)

    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(', '))
    }

    const method = req.method ?? 'GET'
    const fetchReq = new Request(fullUrl, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : bodyBuffer
    })

    const workerResp = await worker.fetch(fetchReq, {
      ALLOW_LOCAL_PREVIEW_NO_AUTH: '1',
      CONTROL_PLANE_ADMIN_TOKEN: process.env.CONTROL_PLANE_ADMIN_TOKEN,
      ASSETS: staticAssetFetcher
    })

    res.statusCode = workerResp.status
    workerResp.headers.forEach((value, key) => {
      res.setHeader(key, value)
    })
    const respBuf = Buffer.from(await workerResp.arrayBuffer())
    res.end(respBuf)
  } catch (err) {
    res.statusCode = 500
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: 'INTERNAL_PREVIEW_ERROR', detail: String(err) }))
  }
})

server.listen(port, host, () => {
  const previewOrigin = ['http', `//${host}:${port}`].join(':')
  console.log(`ClinArc Kumo Control-Plane Preview listening on ${previewOrigin}`)
})
