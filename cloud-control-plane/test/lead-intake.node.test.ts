import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import defaultWorker, { createControlPlaneWorker, type ControlPlaneEnv } from '../src/worker.ts'
import { LocalSqliteD1Adapter } from '../src/local-sqlite-d1-adapter.ts'

const site = 'https://clinarc.io'
const service = 'https://app.clinarc.test'
const admin = { authorization: 'Bearer lead-test-admin' }

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { email: 'sponsor@example.test', organization: 'Example Sponsor', name: 'Test Contact',
    topic: 'pilot', seats: '1-5', consent: true, website: '', requestId: randomUUID(),
    turnstileToken: randomUUID(), ...overrides }
}

function setup(verifyFetch?: typeof fetch): {
  db: LocalSqliteD1Adapter
  env: ControlPlaneEnv
  calls: { url: string; body: Record<string, unknown> }[]
  request(path: string, data?: unknown, headers?: Record<string, string>, env?: ControlPlaneEnv): Promise<Response>
  publicCall(data?: unknown, headers?: Record<string, string>, env?: ControlPlaneEnv): Promise<Response>
  count(): Promise<number | null>
} {
  const db = new LocalSqliteD1Adapter()
  db.applyMigrations()
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const worker = createControlPlaneWorker(undefined, { leadVerifyFetch: verifyFetch ?? (async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> })
    return Response.json({ success: true, hostname: 'clinarc.io', action: 'clinarc_lead' })
  }) })
  const env: ControlPlaneEnv = { CONTROL_PLANE_DB: db, CONTROL_PLANE_ADMIN_TOKEN: 'lead-test-admin',
    LEAD_ALLOWED_ORIGINS: site, LEAD_TURNSTILE_SECRET_KEY: 'test-only-turnstile-secret' }
  const request = (path: string, data?: unknown, headers: Record<string, string> = {}, overrides = env): Promise<Response> =>
    worker.fetch(new Request(service+path, { method: data === undefined ? 'GET' : 'POST',
      headers: { origin: site, 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.10', ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) }), overrides)
  return { db, env, calls, request, publicCall: (data = body(), headers, overrides) => request('/v1/leads',data,headers,overrides),
    count: () => db.prepare('SELECT COUNT(*) AS n FROM inbound_leads').first<number>('n') }
}

test('lead receipt follows durable commit, survives recreation, and contains no contact data', async (t) => {
  const f=setup(); t.after(() => f.db.close())
  const input=body()
  const r=await f.publicCall(input)
  assert.equal(r.status,201)
  assert.equal(r.headers.get('access-control-allow-origin'),site)
  assert.equal(r.headers.get('access-control-allow-credentials'),null)
  assert.equal(r.headers.get('cache-control'),'no-store')
  const receipt=await r.json() as { accepted: boolean; reference: string }
  assert.deepEqual(Object.keys(receipt).sort(),['accepted','reference'])
  assert.equal(receipt.accepted,true)
  assert.match(receipt.reference,/^lead_[0-9a-f-]{36}$/)
  const record=await f.db.prepare('SELECT * FROM inbound_leads').first()
  assert.equal(record?.email,'sponsor@example.test')
  assert.equal(record?.consent_version,'contact-v1')
  assert.equal(Number(record?.expires_at_sec)-Number(record?.created_at_sec),90*86400)
  assert.ok(!JSON.stringify(record).includes(String(input.turnstileToken)))
  assert.ok(!JSON.stringify(record).includes('192.0.2.10'))
  const audit=await f.db.prepare('SELECT summary FROM admin_audit_events WHERE action_type=?1').bind('LEAD_RECEIVED').first()
  assert.equal(audit?.summary,'Business contact request received')
  assert.deepEqual(Object.keys(f.calls[0].body).sort(),['idempotency_key','response','secret'])
  assert.equal(f.calls[0].url,'https://challenges.cloudflare.com/turnstile/v0/siteverify')
  const recreated=createControlPlaneWorker(undefined,{ leadVerifyFetch: async () => { throw new Error('Must reuse committed receipt') } })
  const retry=await recreated.fetch(new Request(service+'/v1/leads',{ method:'POST',headers:{origin:site,'content-type':'application/json'},
    body:JSON.stringify({...input,turnstileToken:'new-token-after-timeout'}) }),f.env)
  assert.equal(retry.status,200)
  assert.deepEqual(await retry.json(),receipt)
  assert.equal(await f.count(),1)
  assert.equal((await f.publicCall({...input,organization:'Changed organization'})).status,409)
})

test('ingress fails closed for missing configuration, bad origins, preflight, and invalid bounded JSON', async (t) => {
  const f=setup(); t.after(() => f.db.close())
  assert.equal((await f.publicCall(body(),{}, {...f.env,CONTROL_PLANE_DB:undefined})).status,503)
  assert.equal((await f.publicCall(body(),{}, {...f.env,LEAD_TURNSTILE_SECRET_KEY:''})).status,503)
  for (const origin of ['https://attacker.test','https://clinarc.io.attacker.test','null','']) {
    const r=await f.publicCall(body(),{origin});assert.equal(r.status,403);assert.equal(r.headers.get('access-control-allow-origin'),null)
  }
  assert.equal((await f.publicCall(body(),{}, {...f.env,LEAD_ALLOWED_ORIGINS:'https://clinarc.io/contact/'})).status,403)
  assert.equal((await f.publicCall(body(),{'content-type':'text/plain'})).status,415)
  const worker=createControlPlaneWorker()
  const preflight=await worker.fetch(new Request(service+'/v1/leads',{method:'OPTIONS',headers:{origin:site,
    'access-control-request-method':'POST','access-control-request-headers':'Content-Type'}}),f.env)
  assert.equal(preflight.status,204)
  assert.equal(preflight.headers.get('access-control-allow-methods'),'POST')
  const badPreflight=await worker.fetch(new Request(service+'/v1/leads',{method:'OPTIONS',headers:{origin:site,
    'access-control-request-method':'POST','access-control-request-headers':'Authorization'}}),f.env)
  assert.equal(badPreflight.status,403)
  for (const invalid of [body({notes:'Do not persist arbitrary clinical content'}),body({consent:false}),body({website:'spam'}),
    body({topic:['pilot']}),body({seats:['1-5']}),body({email:'invalid'}),body({name:'A\nB'}),body({organization:''}),
    body({requestId:'123'}),body({turnstileToken:'x'.repeat(2049)})]) {
    assert.equal((await f.publicCall(invalid)).status,400)
  }
  const oversized=await f.publicCall(body({organization:'x'.repeat(9000)}))
  assert.equal(oversized.status,413)
  assert.equal(oversized.headers.get('access-control-allow-origin'),site)
  const broken=await worker.fetch(new Request(service+'/v1/leads',{method:'POST',headers:{origin:site,'content-type':'application/json'},body:'{'}),f.env)
  assert.equal(broken.status,400)
  assert.equal(f.calls.length,0)
  assert.equal(await f.count(),0)
})

test('Turnstile hostname, action and success are checked; provider errors never create leads', async (t) => {
  for (const result of [{success:false,hostname:'clinarc.io',action:'clinarc_lead'},
    {success:true,hostname:'attacker.test',action:'clinarc_lead'},
    {success:true,hostname:'clinarc.io',action:'other'},null]) {
    const f=setup(async () => Response.json(result));t.after(() => f.db.close())
    assert.equal((await f.publicCall()).status,400);assert.equal(await f.count(),0)
  }
  for (const verify of [async () => new Response('upstream',{status:503}),
    async () => { throw new Error('Do not expose secret in failure') },async () => new Response('not JSON')]) {
    const f=setup(verify);t.after(() => f.db.close())
    const r=await f.publicCall();assert.equal(r.status,503)
    assert.deepEqual(await r.json(),{error:'LEAD_VERIFICATION_UNAVAILABLE'});assert.equal(await f.count(),0)
  }
})

test('concurrent retries are idempotent and a successful challenge cannot be replayed for another lead', async (t) => {
  const f=setup();t.after(() => f.db.close())
  const input=body()
  const responses=await Promise.all([f.publicCall(input),f.publicCall(input)])
  assert.deepEqual(responses.map((r) => r.status).sort(),[200,201])
  assert.deepEqual(await responses[0].json(),await responses[1].json())
  assert.equal(await f.count(),1)
  const replay=await f.publicCall({...input,requestId:randomUUID(),email:'different@example.test'})
  assert.equal(replay.status,400)
  assert.deepEqual(await replay.json(),{error:'LEAD_CHALLENGE_ALREADY_USED'})
  assert.equal(await f.count(),1)
})

test('atomic IP, email and global rate bounds resist concurrent verified requests', async (t) => {
  const f=setup();t.after(() => f.db.close())
  const results=await Promise.all(Array.from({length:10},(_,i) => f.publicCall(body({email:`contact${i}@example.test`}))))
  assert.equal(results.filter((r) => r.status===201).length,5)
  assert.equal(results.filter((r) => r.status===429).length,5)
  assert.equal(await f.count(),5)
  const other=setup();t.after(() => other.db.close())
  for(let i=0;i<3;i++) assert.equal((await other.publicCall(body(),{'cf-connecting-ip':`192.0.2.${i}`})).status,i<2?201:429)
  const global=setup();t.after(() => global.db.close())
  const statuses=await Promise.all(Array.from({length:101},(_,i) => global.publicCall(body({email:`contact${i}@example.test`}),{'cf-connecting-ip':`198.51.100.${i}`})))
  assert.equal(statuses.filter((r) => r.status===201).length,100)
  assert.equal(statuses.filter((r) => r.status===429).length,1)
  assert.equal(await global.count(),100)
})

test('audit failure rolls back intake and a subsequent retry can recover without a false receipt', async (t) => {
  const f=setup();t.after(() => f.db.close())
  await f.db.prepare("CREATE TRIGGER fail_lead_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action_type='LEAD_RECEIVED' BEGIN SELECT RAISE(ABORT,'fixture failure'); END").run()
  const input=body()
  const response=await f.publicCall(input)
  assert.equal(response.status,503);assert.equal(await f.count(),0)
  await f.db.prepare('DROP TRIGGER fail_lead_audit').run()
  assert.equal((await f.publicCall(input)).status,201)
})

test('administrator inbox is private, paginated, auditable, and purges expired contact details', async (t) => {
  const f=setup();t.after(() => f.db.close())
  for(let i=0;i<3;i++) assert.equal((await f.publicCall(body({email:`inbox${i}@example.test`}))).status,201)
  assert.equal((await f.request('/v1/admin/leads')).status,401)
  assert.equal((await f.request('/v1/admin/leads/status',{reference:'lead_'+randomUUID(),status:'closed'})).status,401)
  const first=await f.request('/v1/admin/leads?limit=2',undefined,admin)
  const page=await first.json() as { leads: { reference: string }[]; nextCursor: string }
  assert.equal(first.status,200);assert.equal(page.leads.length,2);assert.ok(page.nextCursor)
  const next=await f.request('/v1/admin/leads?limit=2&cursor='+encodeURIComponent(page.nextCursor),undefined,admin)
  const tail=await next.json() as {leads: {reference: string}[];nextCursor: null}
  assert.equal(tail.leads.length,1);assert.equal(tail.nextCursor,null)
  assert.ok(!page.leads.some((l) => l.reference===tail.leads[0].reference))
  const reference=page.leads[0].reference
  const change=await f.request('/v1/admin/leads/status',{reference,status:'contacted'},admin)
  assert.equal(change.status,200)
  assert.equal((await f.request('/v1/admin/leads/status',{reference,status:'contacted'},admin)).status,200)
  assert.equal(await f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action_type='LEAD_STATUS_CHANGED'").first('n'),1)
  assert.equal((await f.request('/v1/admin/leads/status',{reference,status:'arbitrary'},admin)).status,400)
  assert.equal((await f.request('/v1/admin/leads?limit=999',undefined,admin)).status,400)
  await f.db.prepare('UPDATE inbound_leads SET expires_at_sec=0 WHERE reference=?1').bind(reference).run()
  await defaultWorker.scheduled({},f.env)
  assert.equal(await f.count(),2)
  assert.equal((await f.request('/v1/admin/leads/status',{reference,status:'closed'},admin)).status,404)
  assert.equal((await f.request('/v1/admin/leads',undefined,admin)).headers.get('cache-control'),'no-store')
})
