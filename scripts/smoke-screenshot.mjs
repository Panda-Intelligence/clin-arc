// Launches the built app (out/) with a DevTools port, waits for the window, and saves a PNG
// screenshot plus any renderer console errors. Usage: node scripts/smoke-screenshot.mjs <out.png>
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const outPath = process.argv[2] ?? 'clinarc-smoke.png'
const port = 9333
const electronPath = createRequire(import.meta.url)('electron')
const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ELECTRON_RENDERER_URL: '' }
})
let mainLog = ''
child.stdout.on('data', (d) => (mainLog += d))
child.stderr.on('data', (d) => (mainLog += d))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function findPage() {
  for (let i = 0; i < 60; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = targets.find((t) => t.type === 'page')
      if (page) return page
    } catch {
      // not up yet
    }
    await sleep(500)
  }
  throw new Error(`No renderer page appeared.\n${mainLog}`)
}

try {
  const page = await findPage()
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r, { once: true }))
  let id = 0
  const pending = new Map()
  const errors = []
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails.exception?.description ?? 'exception')
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
    }
  })
  const send = (method, params = {}) =>
    new Promise((r) => {
      const msgId = ++id
      pending.set(msgId, r)
      ws.send(JSON.stringify({ id: msgId, method, params }))
    })
  await send('Runtime.enable')
  await send('Page.enable')
  await sleep(2500)
  const title = await send('Runtime.evaluate', {
    expression: 'document.title + " | " + document.body.innerText.slice(0, 400)',
    returnByValue: true
  })
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(outPath, Buffer.from(shot.result.data, 'base64'))
  console.log('TEXT:', title.result.result.value)
  console.log('ERRORS:', errors.length ? errors.join('\n') : 'none')
  console.log('SAVED:', outPath)
  ws.close()
} finally {
  child.kill()
}
