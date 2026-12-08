import test from 'node:test'
import assert from 'node:assert/strict'
import { activationCodeFromArgv, parseActivationLink } from './deep-link.ts'

const code = 'CLINARC-ACT-ABCD-EFGH-JK23'

test('accepts only well-formed activation links', () => {
  assert.equal(parseActivationLink(`clinarc://activate?code=${code}`), code)
  assert.equal(parseActivationLink(`clinarc:activate?code=${code.toLowerCase()}`), code)
  assert.equal(parseActivationLink(`clinarc://activate?code=${code}x`), undefined)
  assert.equal(parseActivationLink(`clinarc://open?code=${code}`), undefined)
  assert.equal(parseActivationLink(`https://activate?code=${code}`), undefined)
  assert.equal(parseActivationLink('clinarc://activate?code=CLINARC-ACT-0000-1111-OOOO'), undefined)
  assert.equal(parseActivationLink('not a url'), undefined)
})

test('finds the link among command-line arguments', () => {
  assert.equal(
    activationCodeFromArgv(['/Applications/ClinArc', '--flag', `clinarc://activate?code=${code}`]),
    code
  )
  assert.equal(activationCodeFromArgv(['/Applications/ClinArc', '--user-data-dir=/x']), undefined)
})
