import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright'

// Runs only against a fresh in-memory loopback preview and isolated browser contexts.
test(
  'operator invitation through sponsor editing, version history and deprovisioning',
  { timeout: 90000 },
  async (t) => {
    const child = spawn(process.execPath, ['scripts/dev-preview.mjs'], {
      cwd: new URL('../', import.meta.url),
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: '0',
        ALLOW_LOCAL_PREVIEW_NO_AUTH: '1'
      }
    })
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const done = once(child, 'exit')
        child.kill()
        await done
      }
    })
    const lines = createInterface({ input: child.stdout })
    t.after(() => lines.close())
    const [message] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) })
    const base = String(message).match(/http:\/\/127\.0\.0\.1:\d+$/)?.[0]
    assert.ok(base)
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.CLINARC_TEST_BROWSER_CHANNEL
        ? { channel: process.env.CLINARC_TEST_BROWSER_CHANNEL }
        : {})
    })
    t.after(() => browser.close())
    const admin = await browser.newPage()
    await admin.goto(base + '/')
    await admin.getByRole('button', { name: 'Create organization and owner invitation' }).click()
    const ownerLink = await admin.getByLabel(/One-time owner invitation/).inputValue()
    const owner = await browser.newPage()
    await owner.goto(ownerLink)
    await owner.getByRole('button', { name: 'Accept invitation' }).click()
    await owner.getByLabel('Public NCT ID').fill('NCT12345678')
    await owner.getByRole('button', { name: 'Add study' }).click()
    await owner.getByRole('link', { name: 'NCT12345678' }).waitFor()
    await owner.getByRole('button', { name: 'Invite new member to study' }).click()
    const memberLink = await owner.getByLabel(/One-time invitation/).inputValue()
    const member = await browser.newPage()
    await member.goto(memberLink)
    await member.getByRole('button', { name: 'Accept invitation' }).click()
    await member.getByRole('link', { name: 'NCT12345678' }).waitFor()
    assert.equal(await member.getByRole('button', { name: 'Add study' }).count(), 0)
    await owner.getByRole('combobox', { name: 'Study access level' }).selectOption('editor')
    await owner.getByRole('button', { name: 'Set study access' }).click()
    await owner.getByText('NCT12345678 · editor', { exact: true }).waitFor()
    await member.getByRole('button', { name: 'Refresh workspace' }).click()
    await member.getByLabel('Study phase NCT12345678').selectOption('PHASE3')
    await member.getByText(/Revision 2/).waitFor()
    await member.getByRole('button', { name: 'History' }).click()
    await member.getByRole('list', { name: 'Study history' }).waitFor()
    assert.equal(await member.locator('[aria-label="Study history"] li').count(), 2)
    await member.getByRole('button', { name: 'Sign out' }).click()
    await member.getByText(/Open a fresh invitation/).waitFor()
    await owner.getByRole('button', { name: 'Issue replacement sign-in link' }).click()
    const replacement = await owner.getByLabel(/One-time invitation/).inputValue()
    assert.notEqual(replacement, memberLink)
    await member.goto(replacement)
    await member.getByRole('button', { name: 'Accept invitation' }).click()
    await member.getByLabel('Study phase NCT12345678').waitFor()
    assert.equal(await member.getByRole('list', { name: 'Access history' }).count(), 0)
    owner.once('dialog', (dlg) => dlg.accept())
    await owner.getByRole('button', { name: 'Revoke member' }).click()
    await owner.getByRole('button', { name: 'Revoke member' }).waitFor({ state: 'detached' })
    await member.getByRole('button', { name: 'Refresh workspace' }).click()
    await member.getByText(/Open a fresh invitation/).waitFor()
    const events = owner.getByRole('list', { name: 'Access history' })
    await events.getByText('Membership revoked', { exact: true }).waitFor()
    await events.getByText('Invitation replaced', { exact: true }).waitFor()
    assert.equal(await events.getByText('Study access changed', { exact: true }).count(), 2)
  }
)
