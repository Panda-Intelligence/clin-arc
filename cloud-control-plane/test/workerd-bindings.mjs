/* eslint-disable @typescript-eslint/explicit-function-return-type -- standalone JavaScript acceptance runner */
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  openSync,
  closeSync
} from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { stagingConfiguration } from '../scripts/prepare-staging-config.mts'

const root = fileURLToPath(new URL('../', import.meta.url))
const cli = process.env.CLINARC_WRANGLER || 'wrangler'
const runtimeEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  CI: '1',
  WRANGLER_SEND_METRICS: 'false'
}

async function loopbackPort() {
  const server = net.createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  )
  return port
}

function request(origin, path, body, headers = {}) {
  // Only the ephemeral loopback server uses Wrangler's self-signed test certificate.
  return new Promise((resolve, reject) => {
    const req = https.request(
      origin + path,
      {
        method: body === undefined ? 'GET' : 'POST',
        rejectUnauthorized: false,
        timeout: 5000,
        headers: { origin, 'content-type': 'application/json', ...headers }
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          try {
            const bytes = Buffer.concat(chunks)
            const json = res.headers['content-type']?.includes('application/json')
              ? JSON.parse(bytes)
              : undefined
            resolve({ status: res.statusCode, headers: res.headers, bytes, json })
          } catch (error) {
            reject(error)
          }
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('Loopback Worker request timed out')))
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

test(
  'workerd preserves tenant-scoped studies, version history and signed R2 objects on restart',
  { timeout: 150_000 },
  async () => {
    const port = await loopbackPort()
    const origin = 'https://127.0.0.1:' + port
    const tempRoot = join(root, '.wrangler')
    mkdirSync(tempRoot, { recursive: true })
    const dir = mkdtempSync(join(tempRoot, 'test-bindings-'))
    const configPath = join(dir, 'wrangler.json')
    const state = join(dir, 'state')
    const log = join(dir, 'worker.log')
    const config = stagingConfiguration(randomUUID())
    const admin = randomBytes(32).toString('base64url')
    const adminAuth = { authorization: 'Bearer ' + admin }
    const call = (path, body, headers) => request(origin, path, body, headers)
    const invoke = (args) =>
      execFileSync(cli, [...args, '--config', configPath], {
        cwd: root,
        env: runtimeEnv,
        timeout: 50_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    let child, exited
    async function stop() {
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        await exited
      }
      child = undefined
    }
    async function start() {
      const fd = openSync(log, 'a', 0o600)
      try {
        child = spawn(
          cli,
          [
            'dev',
            '--local',
            '--ip',
            '127.0.0.1',
            '--local-protocol',
            'https',
            '--port',
            String(port),
            '--persist-to',
            state,
            '--config',
            configPath
          ],
          {
            cwd: root,
            env: runtimeEnv,
            stdio: ['ignore', fd, fd]
          }
        )
      } finally {
        closeSync(fd)
      }
      exited = once(child, 'close')
      for (let i = 0; i < 150; i++) {
        if (child.exitCode !== null || child.signalCode !== null) break
        try {
          if ((await call('/healthz')).status === 200) return
        } catch {
          /* Wrangler is still starting. */
        }
        await delay(200)
      }
      const logText = readFileSync(log, 'utf8')
      const reason = logText.includes('compatibility date')
        ? 'Check Wrangler compatibility with ' + config.compatibility_date
        : 'Verify Wrangler installation and asset build'
      throw new Error('Local Worker failed to start. ' + reason)
    }
    async function signIn(inviteUrl) {
      const invitation = new URLSearchParams(new URL(inviteUrl).hash.slice(1)).get('invite')
      const response = await call('/v1/sponsor/redeem', { invite: invitation })
      assert.equal(response.status, 200)
      const value = response.headers['set-cookie'][0]
      assert.match(value, /HttpOnly; Secure; SameSite=Strict/)
      const cookie = value.split(';')[0]
      const session = await call('/v1/sponsor/session', undefined, { cookie })
      assert.equal(session.status, 200)
      return { cookie, 'x-clinarc-sponsor-csrf': session.json.csrf }
    }

    try {
      config.name = 'clinarc-test-bindings'
      config.vars.ADMIN_PUBLIC_ORIGIN = origin
      config.vars.REQUIRE_PINNED_ED25519 = '1'
      config.d1_databases[0].database_name = 'clinarc-test-bindings'
      config.r2_buckets[0].bucket_name = 'clinarc-test-bindings'
      writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 })
      const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' })
      writeFileSync(
        join(dir, '.dev.vars'),
        'ED25519_PRIVATE_KEY_PEM=' +
          JSON.stringify(pem) +
          '\nCONTROL_PLANE_ADMIN_TOKEN=' +
          admin +
          '\n',
        { mode: 0o600 }
      )
      const dbArgs = ['CONTROL_PLANE_DB', '--local', '--persist-to', state]
      invoke(['d1', 'migrations', 'apply', ...dbArgs])
      const rows = JSON.parse(
        invoke([
          'd1',
          'execute',
          ...dbArgs,
          '--command',
          'SELECT name FROM d1_migrations ORDER BY id',
          '--json'
        ])
      )
      const expected = readdirSync(config.d1_databases[0].migrations_dir)
        .filter((n) => n.endsWith('.sql'))
        .sort()
      assert.deepEqual(
        rows[0].results.map((r) => r.name),
        expected
      )
      await start()
      const health = (await call('/healthz')).json
      assert.ok(health.d1Bound && health.r2Bound && health.pinnedSigningKey)
      const page = await call('/sponsor/')
      assert.equal(page.status, 200)
      assert.match(page.bytes.toString(), /Sponsor workspace/)
      assert.equal((await call('/v1/admin/overview')).status, 401)
      const org = await call('/v1/admin/sponsor/organizations', {}, adminAuth)
      assert.equal(org.status, 201)
      const owner = await signIn(org.json.inviteUrl)
      const invite = new URLSearchParams(new URL(org.json.inviteUrl).hash.slice(1)).get('invite')
      assert.equal((await call('/v1/sponsor/redeem', { invite })).status, 403)
      assert.equal((await call('/v1/admin/overview', undefined, owner)).status, 401)
      const created = await call(
        '/v1/sponsor/studies',
        { registryId: 'NCT12345678', phase: 'PHASE2' },
        owner
      )
      assert.equal(created.status, 201)
      const studyId = created.json.studyId
      const access = await call('/v1/sponsor/invites', { studyId, role: 'editor' }, owner)
      assert.equal(access.status, 201)
      const member = await signIn(access.json.inviteUrl)
      const edit = { studyId, phase: 'PHASE3', revision: 1 }
      assert.equal((await call('/v1/sponsor/studies/update', edit, member)).status, 200)
      assert.equal((await call('/v1/sponsor/studies/update', edit, owner)).status, 409)
      const outside = await call('/v1/admin/sponsor/organizations', {}, adminAuth)
      const outsider = await signIn(outside.json.inviteUrl)
      const versions = '/v1/sponsor/studies/' + studyId + '/versions'
      assert.equal((await call(versions, undefined, outsider)).status, 404)
      assert.equal(
        (await call('/v1/sponsor/studies/update', { ...edit, revision: 2 }, outsider)).status,
        404
      )
      const publication = await call(
        '/v1/admin/rules/sign',
        { version: '97.0.0', channel: 'canary' },
        adminAuth
      )
      assert.equal(publication.status, 201)
      assert.equal(publication.json.ruleCount, 8)
      async function verifyPack() {
        const downloaded = await call('/v1/updates/rule-pack/97.0.0')
        assert.equal(downloaded.status, 200)
        assert.equal(
          createHash('sha256').update(downloaded.bytes).digest('hex'),
          publication.json.manifest.sha256
        )
      }
      await verifyPack()
      await stop()
      await start()
      const audit = await call('/v1/sponsor/audit', undefined, owner)
      assert.equal(audit.status, 200)
      assert.ok(
        audit.json.events.some(
          (e) => e.eventType === 'INVITE_REDEEMED' && e.memberId === access.json.memberId
        )
      )
      assert.equal((await call('/v1/sponsor/audit', undefined, member)).status, 404)
      const history = await call(versions, undefined, owner)
      assert.deepEqual(
        history.json.versions.map((entry) => entry.phase),
        ['PHASE3', 'PHASE2']
      )
      await verifyPack()
      assert.equal(
        (await call('/v1/sponsor/members/revoke', { memberId: access.json.memberId }, owner))
          .status,
        200
      )
      assert.equal((await call('/v1/sponsor/studies', undefined, member)).status, 401)
      const revoked = await call('/v1/sponsor/audit', undefined, owner)
      assert.equal(revoked.json.events[0].eventType, 'MEMBER_REVOKED')
      assert.equal(revoked.json.events[0].memberId, access.json.memberId)
    } finally {
      await stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
