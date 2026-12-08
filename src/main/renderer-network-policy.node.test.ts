import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isRendererRequestAllowed } from './renderer-network-policy.ts'

test('bundled files and inline resources are allowed', () => {
  assert.equal(isRendererRequestAllowed('file:///Applications/ClinArc.app/index.html'), true)
  assert.equal(isRendererRequestAllowed('data:image/png;base64,AAAA'), true)
  assert.equal(isRendererRequestAllowed('blob:file:///abc'), true)
})

test('remote hosts and loopback services are refused in production', () => {
  assert.equal(isRendererRequestAllowed('https://example.com/x.js'), false)
  assert.equal(isRendererRequestAllowed('http://127.0.0.1:8080/v1/chat'), false)
  assert.equal(isRendererRequestAllowed('ws://localhost:5173/'), false)
  assert.equal(isRendererRequestAllowed('not a url'), false)
})

test('only the exact dev server origin is allowed in development', () => {
  const dev = 'http://localhost:5173'
  assert.equal(isRendererRequestAllowed('http://localhost:5173/src/main.tsx', dev), true)
  assert.equal(isRendererRequestAllowed('ws://localhost:5173/', dev), true)
  assert.equal(isRendererRequestAllowed('http://localhost:5174/', dev), false)
  assert.equal(isRendererRequestAllowed('https://cdn.example.com/', dev), false)
})
