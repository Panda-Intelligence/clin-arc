import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import {
  MinimalControlPlaneService,
  generatePinnedEd25519KeyPairPem,
  seedD1AndR2OperationalPreviewState
} from '../src/control-plane-core.ts'
import { CloudflareD1AndR2Store } from '../src/d1-r2-storage.ts'
import { LocalMemoryR2BucketAdapter, LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'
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

// Boot local preview on real SQLite-backed D1 + R2 adapter + pinned Ed25519 signing key
const d1 = new LocalSqliteD1Adapter(':memory:')
d1.applyMigrations(join(process.cwd(), 'migrations'))
const r2 = new LocalMemoryR2BucketAdapter()
const pinnedKeys = generatePinnedEd25519KeyPairPem()
const pinnedPrivatePem = process.env.ED25519_PRIVATE_KEY_PEM ?? pinnedKeys.privateKeyPem

const signer = new MinimalControlPlaneService({ ed25519PrivateKeyPem: pinnedPrivatePem })
const store = new CloudflareD1AndR2Store(d1, r2)
await seedD1AndR2OperationalPreviewState(store, signer)

const worker = createControlPlaneWorker()

const staticAssetFetcher = {
  async fetch(request) {
    const reqUrl = new URL(request.url)
    const relPath = reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, '')
    const safeRel = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '')
    let candidatePath = join(distDir, safeRel)
    if (existsSync(candidatePath) && statSync(candidatePath).isDirectory()) candidatePath = join(candidatePath, 'index.html')
    if (!existsSync(candidatePath)) {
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
    // A configured HTTPS origin is the explicit reverse-proxy boundary; forwarded
    // host/proto headers are not trusted to choose OAuth redirect destinations.
    const configuredOrigin = process.env.ADMIN_PUBLIC_ORIGIN
    // Canonicalize transport only. Forward the original setting below so OIDC
    // still rejects paths, query strings, fragments, credentials and non-HTTPS.
    const address = server.address()
    const boundPort = address && typeof address !== 'string' ? address.port : port
    const requestOrigin =
      configuredOrigin === undefined ? `http://${host}:${boundPort}` : new URL(configuredOrigin).origin
    const fullUrl = `${requestOrigin}${req.url ?? '/'}`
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
      ALLOW_LOCAL_PREVIEW_NO_AUTH:
        process.env.ALLOW_LOCAL_PREVIEW_NO_AUTH ?? (process.env.ADMIN_PUBLIC_ORIGIN ? '0' : '1'),
      ADMIN_PUBLIC_ORIGIN: process.env.ADMIN_PUBLIC_ORIGIN,
      ADMIN_OIDC_ALLOWLIST: process.env.ADMIN_OIDC_ALLOWLIST,
      GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID,
      GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
      MICROSOFT_OAUTH_CLIENT_ID: process.env.MICROSOFT_OAUTH_CLIENT_ID,
      MICROSOFT_OAUTH_CLIENT_SECRET: process.env.MICROSOFT_OAUTH_CLIENT_SECRET,
      MICROSOFT_OAUTH_TENANT_ID: process.env.MICROSOFT_OAUTH_TENANT_ID,
      STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
      CONTROL_PLANE_ADMIN_TOKEN: process.env.CONTROL_PLANE_ADMIN_TOKEN,
      ED25519_PRIVATE_KEY_PEM: pinnedPrivatePem,
      REQUIRE_PINNED_ED25519: '1',
      CONTROL_PLANE_DB: d1,
      RULE_PACK_BUCKET: r2,
      ASSETS: staticAssetFetcher
    })

    res.statusCode = workerResp.status
    workerResp.headers.forEach((value, key) => {
      if (key !== 'set-cookie') res.setHeader(key, value)
    })
    const cookies = workerResp.headers.getSetCookie()
    if (cookies.length) res.setHeader('set-cookie', cookies)
    const respBuf = Buffer.from(await workerResp.arrayBuffer())
    res.end(respBuf)
  } catch (err) {
    res.statusCode = 500
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: 'INTERNAL_PREVIEW_ERROR', detail: String(err) }))
  }
})

server.listen(port, host, () => {
  const address = server.address()
  const listeningPort = address && typeof address !== 'string' ? address.port : port
  const previewOrigin = ['http', `//${host}:${listeningPort}`].join(':')
  console.log(
    `ClinArc Kumo Control-Plane Preview (D1+R2+PinnedEd25519) listening on ${previewOrigin}`
  )
})
