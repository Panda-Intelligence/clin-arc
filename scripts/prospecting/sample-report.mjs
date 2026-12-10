#!/usr/bin/env node
// Builds a sample ClinArc QA report from a trial's public Protocol and ICF on ClinicalTrials.gov,
// for attaching to a first outreach message.
//
//   node scripts/prospecting/sample-report.mjs NCT03033511 --out ../clinarc-samples
//
// The documents are processed locally only (license ledger: CT.gov canProcess = PERMITTED;
// canUploadThirdParty = PROHIBITED). Do not redistribute the source PDFs. Before sending anything,
// check every finding by hand: send only findings that hold up, phrased as points to check.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ClinArcMainCoordinator } from '../../src/main/clinarc/ipc-handlers.ts'
import { TesseractOcrEngine } from '../../src/main/clinarc/ocr/tesseract-engine.ts'
import { sourceOcrRuntimePaths } from '../../src/main/clinarc/ocr/runtime-paths.ts'

const HEADERS = { 'user-agent': 'clinarc-sample-report/0.1' }
const NCT_RE = /^NCT\d{8}$/

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}

/**
 * Picks the protocol and ICF documents; a combined document can serve both roles. Sponsors often
 * post consent addenda next to the main consent form, so addenda and short forms are used only
 * when nothing else is posted, and otherwise the largest document is taken.
 */
export function pickDocuments(largeDocs) {
  const isPartial = (d) =>
    /\b(?:addendum|addenda|short form|assent|summary of changes)\b/i.test(
      `${d.label ?? ''} ${d.filename ?? ''}`
    )
  const best = (docs) => {
    const main = docs.filter((d) => !isPartial(d))
    return [...(main.length > 0 ? main : docs)].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0]
  }
  return {
    protocol: best(largeDocs.filter((d) => d.hasProtocol)),
    icf: best(largeDocs.filter((d) => d.hasIcf))
  }
}

export function documentUrl(nctId, filename) {
  return `https://cdn.clinicaltrials.gov/large-docs/${nctId.slice(-2)}/${nctId}/${encodeURIComponent(filename)}`
}

async function download(url, target) {
  const res = await fetch(url, { headers: HEADERS, redirect: 'error' })
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`)
  writeFileSync(target, Buffer.from(await res.arrayBuffer()))
}

async function main() {
  const nctId = (process.argv[2] ?? '').toUpperCase()
  if (!NCT_RE.test(nctId)) throw new Error('Usage: sample-report.mjs NCT00000000 [--out DIR]')
  const outRoot = resolve(arg('out', '../clinarc-samples'))
  const meta = await (
    await fetch(
      `https://clinicaltrials.gov/api/v2/studies/${nctId}?fields=NCTId,BriefTitle,LeadSponsorName,DocumentSection`,
      { headers: HEADERS }
    )
  ).json()
  const docs = meta.documentSection?.largeDocumentModule?.largeDocs ?? []
  const { protocol, icf } = pickDocuments(docs)
  if (!protocol) throw new Error(`${nctId} has no public protocol document.`)

  const sourceDir = join(outRoot, nctId, 'sources')
  const reportDir = join(outRoot, nctId, 'report')
  mkdirSync(sourceDir, { recursive: true })
  const sources = []
  for (const [role, doc] of [
    ['PROTOCOL', protocol],
    ['ICF', icf]
  ]) {
    if (!doc) continue
    const target = join(sourceDir, `${role}_${doc.filename}`)
    await download(documentUrl(nctId, doc.filename), target)
    sources.push({ documentId: `${nctId}-${role}`, role, filePath: target })
  }

  const coordinator = new ClinArcMainCoordinator({
    sessionIndexDir: mkdtempSync(join(tmpdir(), 'clinarc-sample-')),
    // Offline OCR reads scanned pages; --no-ocr skips it.
    ocrEngine: process.argv.includes('--no-ocr')
      ? undefined
      : new TesseractOcrEngine(sourceOcrRuntimePaths(resolve(import.meta.dirname, '../..'))),
    rulePackPath: resolve(
      import.meta.dirname,
      '../../resources/clinarc-rules/core-consistency-v1.json'
    )
  })
  await coordinator.prepareOcr({ sources })
  const snapshot = coordinator.runPreCheck({
    sessionId: nctId,
    outputDir: reportDir,
    actorAlias: 'ClinArc sample',
    sources
  })
  const exported = coordinator.exportQaReport({
    sessionId: snapshot.sessionId,
    actorAlias: 'ClinArc sample'
  })
  const byState = {}
  for (const f of snapshot.findings) byState[f.state] = (byState[f.state] ?? 0) + 1
  console.log(
    JSON.stringify(
      {
        nctId,
        title: meta.protocolSection?.identificationModule?.briefTitle,
        sponsor: meta.protocolSection?.sponsorCollaboratorsModule?.leadSponsor?.name,
        documents: sources.map((s) => s.role),
        parse: snapshot.parseBlindSpots.map((b) => `${b.role}:${b.parseStatus}`),
        findings: byState,
        rulesNotChecked: (snapshot.ruleCoverage ?? [])
          .filter((c) => c.status !== 'EVALUATED')
          .map((c) => c.ruleId),
        // The findings to check by hand before anything is sent.
        toCheck: snapshot.findings
          .filter((f) => f.state === 'CONFLICT' || f.state === 'NEEDS_HUMAN_VERIFICATION')
          .map((f) => ({
            state: f.state,
            ruleId: f.ruleId,
            summary: f.summary,
            where: (f.sourceEvidence ?? [])
              .slice(0, 3)
              .map((e) => [e.documentRole, `p${e.pageNumber}`, e.cellRef].filter(Boolean).join(' '))
          })),
        report: exported.outputDir
      },
      null,
      2
    )
  )
  await coordinator.dispose()
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
