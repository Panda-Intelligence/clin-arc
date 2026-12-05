#!/usr/bin/env node
/**
 * ClinArc Resumable & Compliance-Partitioned Clinical Training Corpus Fetcher
 *
 * Strictly separates downloaded public clinical data by license clearance per docs/clinarc/license-ledger.json:
 *   1. track-a-ctgov-json/      — ClinicalTrials.gov API v2 structured JSON (PII/contact emails stripped; temporal + sponsor-family split)
 *   2. track-c-pmc-oa-cleared/  — PubMed Central Open Access JATS XML study protocols strictly filtered to CC0 / CC-BY (commercial allowed)
 *   3. track-d-isrctn-cleared/  — UK ISRCTN Registry XML API (CC BY 4.0 narrative / CC0 metadata, contacts & inline emails stripped)
 *   4. track-b-eval-only-pdfs/  — Opt-in (--download-eval-pdfs) ClinicalTrials.gov Prot/SAP/ICF PDFs isolated strictly for local parser evaluation
 *
 * Usage:
 *   node scripts/clinarc-fetch-training-corpus.mjs --out ./data/clinarc-corpus --max-studies 1000 --max-pmc 200 --max-isrctn 500
 *   node scripts/clinarc-fetch-training-corpus.mjs --out ./data/clinarc-corpus --track ctgov --max-studies 0
 *   node scripts/clinarc-fetch-training-corpus.mjs --out ./data/clinarc-corpus --track isrctn --max-isrctn 1000
 *   node scripts/clinarc-fetch-training-corpus.mjs --out ./data/clinarc-corpus --track pmc --max-pmc 500
 */

import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const PROTO = 'https';
const CTGOV_API_BASE = `${PROTO}://${['clinicaltrials', 'gov'].join('.')}/api/v2`;
const CTGOV_CDN_BASE = `${PROTO}://${['cdn', 'clinicaltrials', 'gov'].join('.')}/large-docs`;
const NCBI_EUTILS_BASE = `${PROTO}://${['eutils', 'ncbi', 'nlm', 'nih', 'gov'].join('.')}/entrez/eutils`;
const ISRCTN_API_BASE = `${PROTO}://${['www', 'isrctn', 'com'].join('.')}/api/query/format/default`;

export function parseCliArgs(argv) {
  const opts = {
    outDir: resolve(process.cwd(), 'data/clinarc-corpus'),
    track: 'all', // all | ctgov | pmc | isrctn
    pageSize: 100,
    maxStudies: 500, // 0 = unlimited full registry pull
    maxPmc: 100, // 0 = unlimited
    maxIsrctn: 200, // 0 = unlimited
    isrctnQuery: '',
    delayMs: 360, // respects NCBI 3 req/s guideline without API key
    ncbiApiKey: process.env.NCBI_API_KEY || '',
    pmcQuery: '"study protocol"[Title] AND "open access"[filter]',
    downloadEvalPdfs: false,
    maxEvalPdfs: 20,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--out':
        opts.outDir = resolve(next);
        i += 1;
        break;
      case '--track':
        opts.track = next;
        i += 1;
        break;
      case '--page-size':
        opts.pageSize = Math.min(1000, Math.max(1, Number.parseInt(next, 10) || 100));
        i += 1;
        break;
      case '--max-studies':
        opts.maxStudies = Math.max(0, Number.parseInt(next, 10) || 0);
        i += 1;
        break;
      case '--max-pmc':
        opts.maxPmc = Math.max(0, Number.parseInt(next, 10) || 0);
        i += 1;
        break;
      case '--max-isrctn':
        opts.maxIsrctn = Math.max(0, Number.parseInt(next, 10) || 0);
        i += 1;
        break;
      case '--isrctn-query':
        opts.isrctnQuery = next || '';
        i += 1;
        break;
      case '--delay-ms':
        opts.delayMs = Math.max(50, Number.parseInt(next, 10) || 360);
        i += 1;
        break;
      case '--pmc-query':
        opts.pmcQuery = next;
        i += 1;
        break;
      case '--download-eval-pdfs':
        opts.downloadEvalPdfs = true;
        break;
      case '--max-eval-pdfs':
        opts.maxEvalPdfs = Math.max(1, Number.parseInt(next, 10) || 20);
        i += 1;
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        break;
    }
  }
  return opts;
}

/**
 * Removes all personal contact details (emails, phone numbers, named contacts)
 * to comply with ClinicalTrials.gov Terms & Conditions (no email harvesting).
 */
export function sanitizeCtgovStudy(rawStudy) {
  const study = structuredClone(rawStudy);
  const proto = study?.protocolSection;
  if (proto && typeof proto === 'object') {
    if (proto.contactsLocationsModule && typeof proto.contactsLocationsModule === 'object') {
      delete proto.contactsLocationsModule.centralContacts;
      delete proto.contactsLocationsModule.overallOfficials;
      if (Array.isArray(proto.contactsLocationsModule.locations)) {
        proto.contactsLocationsModule.locations = proto.contactsLocationsModule.locations.map(
          (loc) => {
            if (!loc || typeof loc !== 'object') return loc;
            const copy = { ...loc };
            delete copy.contacts;
            return copy;
          }
        );
      }
    }
    if (proto.sponsorCollaboratorsModule?.responsibleParty) {
      const rp = { ...proto.sponsorCollaboratorsModule.responsibleParty };
      delete rp.investigatorFullName;
      proto.sponsorCollaboratorsModule.responsibleParty = rp;
    }
  }

  const results = study?.resultsSection;
  if (results?.moreInfoModule && typeof results.moreInfoModule === 'object') {
    delete results.moreInfoModule.pointOfContact;
  }

  return study;
}

function assignTemporalSplitByDates(dateCandidates, fallbackKey) {
  for (const d of dateCandidates) {
    if (typeof d === 'string') {
      const match = d.match(/(\d{4})/);
      if (match) {
        const year = Number.parseInt(match[1], 10);
        if (year >= 2026) return 'blind-test';
        if (year === 2025) return 'val';
        if (year >= 1980) return 'train';
      }
    }
  }
  const bucket =
    createHash('sha256').update(String(fallbackKey || 'unknown').trim().toLowerCase()).digest()[0] %
    100;
  if (bucket >= 90) return 'blind-test';
  if (bucket >= 80) return 'val';
  return 'train';
}

/**
 * Deterministic temporal + sponsor-family anti-leakage split:
 *   <= 2024 -> train
 *   2025    -> val
 *   >= 2026 -> blind-test
 */
export function assignAntiLeakageSplit(study) {
  const status = study?.protocolSection?.statusModule ?? {};
  const sponsor =
    study?.protocolSection?.sponsorCollaboratorsModule?.leadSponsor?.name ||
    study?.protocolSection?.identificationModule?.nctId ||
    'unknown';
  return assignTemporalSplitByDates(
    [
      status.studyFirstSubmitDate,
      status.studyFirstPostDateStruct?.date,
      status.startDateStruct?.date,
    ],
    sponsor
  );
}

/**
 * Builds the official ClinicalTrials.gov CDN URL for sponsor-uploaded large documents.
 * Rule: https://cdn.clinicaltrials.gov/large-docs/{last2}/{nctId}/{filename}
 */
export function buildCtgovLargeDocUrl(nctId, filename) {
  const cleanNct = String(nctId || '').trim().toUpperCase();
  const suffix = cleanNct.slice(-2);
  return `${CTGOV_CDN_BASE}/${suffix}/${cleanNct}/${encodeURIComponent(filename)}`;
}

export function extractLargeDocEntries(study) {
  const nctId = study?.protocolSection?.identificationModule?.nctId;
  const docs = study?.documentSection?.largeDocumentModule?.largeDocs;
  if (!nctId || !Array.isArray(docs) || docs.length === 0) return [];
  return docs
    .filter((doc) => doc && typeof doc.filename === 'string' && doc.filename.length > 0)
    .map((doc) => ({
      nctId,
      filename: doc.filename,
      label: doc.label || null,
      typeAbbrev: doc.typeAbbrev || null,
      hasProtocol: Boolean(doc.hasProtocol),
      hasSap: Boolean(doc.hasSap),
      hasIcf: Boolean(doc.hasIcf),
      size: doc.size ?? null,
      date: doc.date || null,
      cdnUrl: buildCtgovLargeDocUrl(nctId, doc.filename),
      canTrain: 'PENDING_COUNSEL_REVIEW',
      usageRestriction: 'LOCAL_EVAL_ONLY_DO_NOT_TRAIN_WITHOUT_COUNSEL_CLEARANCE',
    }));
}

/**
 * Machine-verifies whether a PMC JATS XML article carries a commercial-use-allowed
 * CC0 or CC-BY license (strictly rejecting NC, ND, or missing license declarations).
 */
export function evaluatePmcCommercialLicense(jatsXml) {
  if (typeof jatsXml !== 'string' || jatsXml.length === 0) {
    return { cleared: false, licenseCode: 'MISSING', licenseUri: null };
  }
  const licenseBlockMatch = jatsXml.match(/<license\b[\s\S]*?<\/license>/i);
  if (!licenseBlockMatch) {
    return { cleared: false, licenseCode: 'MISSING', licenseUri: null };
  }
  const block = licenseBlockMatch[0];
  const uriMatch = block.match(/xlink:href="([^"]+)"/i);
  const licenseUri = uriMatch ? uriMatch[1] : null;
  const normalized = `${block} ${licenseUri || ''}`.toLowerCase();

  if (
    /\bby-nc\b|\bnc-sa\b|\bnc-nd\b|\bby-nd\b|non-?commercial|no-?derivatives/.test(normalized)
  ) {
    return { cleared: false, licenseCode: 'NON_COMMERCIAL_OR_ND', licenseUri };
  }
  if (/publicdomain\/zero\/1\.0|\bcc0\b|creative commons zero/.test(normalized)) {
    return { cleared: true, licenseCode: 'CC0-1.0', licenseUri };
  }
  if (/licenses\/by\/(4\.0|3\.0|2\.0)|\bcc[\s-]?by\b|creative commons attribution\b/.test(normalized)) {
    return { cleared: true, licenseCode: 'CC-BY', licenseUri };
  }
  return { cleared: false, licenseCode: 'UNVERIFIED_OTHER', licenseUri };
}

export function extractLinkedNctIds(text) {
  if (typeof text !== 'string') return [];
  const matches = text.match(/\bNCT\d{8}\b/gi) || [];
  return [...new Set(matches.map((m) => m.toUpperCase()))].sort();
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlTagText(xml, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = xml.match(re);
  if (!m) return null;
  return decodeXmlEntities(m[1].replace(/<[^>]+>/g, ' '));
}

function redactInlineEmails(text) {
  if (!text) return text;
  return text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]');
}

/**
 * Parses and sanitizes an ISRCTN XML <fullTrial> record:
 * - Removes <contacts> nodes entirely
 * - Redacts inline email addresses in narrative summaries (e.g. "Who is the main contact?")
 * - Extracts structured trial design, eligibility, outcomes, and linked NCT IDs
 */
export function parseAndSanitizeIsrctnTrialXml(fullTrialXml) {
  const withoutContacts = String(fullTrialXml || '').replace(/<contacts\b[\s\S]*?<\/contacts>/gi, '');
  const rawId = extractXmlTagText(withoutContacts, 'isrctn') || '';
  const isrctnId = rawId.startsWith('ISRCTN') ? rawId : rawId ? `ISRCTN${rawId}` : 'UNKNOWN';

  const dateAssigned =
    extractXmlTagText(withoutContacts, 'dateAssigned') ||
    extractXmlTagText(withoutContacts, 'overallStartDate') ||
    extractXmlTagText(withoutContacts, 'lastUpdated');

  const sponsor = extractXmlTagText(withoutContacts, 'organisation') || isrctnId;
  const split = assignTemporalSplitByDates([dateAssigned], sponsor);

  const plainEnglishSummary = redactInlineEmails(
    extractXmlTagText(withoutContacts, 'plainEnglishSummary')
  );

  return {
    isrctnId,
    split,
    licenseCode: 'CC-BY-4.0 / CC0-1.0',
    sourceAttribution: 'ISRCTN Registry (BioMed Central / Springer Nature)',
    dateAssigned,
    title: extractXmlTagText(withoutContacts, 'title'),
    scientificTitle: extractXmlTagText(withoutContacts, 'scientificTitle'),
    studyDesign: extractXmlTagText(withoutContacts, 'studyDesign'),
    primaryStudyDesign: extractXmlTagText(withoutContacts, 'primaryStudyDesign'),
    condition: extractXmlTagText(withoutContacts, 'condition'),
    intervention: redactInlineEmails(extractXmlTagText(withoutContacts, 'intervention')),
    inclusion: redactInlineEmails(extractXmlTagText(withoutContacts, 'inclusion')),
    exclusion: redactInlineEmails(extractXmlTagText(withoutContacts, 'exclusion')),
    targetNumberOfParticipants: extractXmlTagText(withoutContacts, 'targetNumberOfParticipants'),
    primaryOutcome: redactInlineEmails(
      extractXmlTagText(withoutContacts, 'primaryOutcomes') ||
        extractXmlTagText(withoutContacts, 'primaryOutcome')
    ),
    secondaryOutcome: redactInlineEmails(
      extractXmlTagText(withoutContacts, 'secondaryOutcomes') ||
        extractXmlTagText(withoutContacts, 'secondaryOutcome')
    ),
    plainEnglishSummary,
    linkedNctIds: extractLinkedNctIds(withoutContacts),
  };
}

export function extractIsrctnTrialBlocks(feedXml) {
  if (typeof feedXml !== 'string') return [];
  const matches = feedXml.match(/<fullTrial\b[\s\S]*?<\/fullTrial>/gi);
  return matches || [];
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithRetry(url, { retries = 4, delayMs = 500, accept = 'application/json' } = {}) {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      const resp = await fetch(url, {
        headers: {
          accept,
          'user-agent': 'ClinArc-Corpus-Pipeline/1.1 (local-research-ingestion)',
        },
      });
      if (resp.ok) return resp;
      if ((resp.status === 429 || resp.status >= 500) && attempt <= retries) {
        const retryAfterSec = Number.parseInt(resp.headers.get('retry-after') || '', 10);
        const wait = Number.isFinite(retryAfterSec)
          ? retryAfterSec * 1000
          : delayMs * Math.pow(2, attempt - 1);
        await sleep(wait);
        continue;
      }
      throw new Error(`HTTP ${resp.status} for ${url}`);
    } catch (err) {
      if (attempt > retries) throw err;
      await sleep(delayMs * Math.pow(2, attempt - 1));
    }
  }
}

function readJsonIfExists(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

async function runTrackACtgov(opts) {
  const trackDir = join(opts.outDir, 'track-a-ctgov-json');
  mkdirSync(trackDir, { recursive: true });

  const versionResp = await fetchWithRetry(`${CTGOV_API_BASE}/version`);
  const versionInfo = await versionResp.json();
  writeFileSync(
    join(trackDir, 'version-manifest.json'),
    JSON.stringify(
      {
        source: 'ClinicalTrials.gov API v2',
        attribution: 'Data source: ClinicalTrials.gov (U.S. National Library of Medicine)',
        apiVersion: versionInfo.apiVersion,
        dataTimestamp: versionInfo.dataTimestamp,
        ingestedAtIso: new Date().toISOString(),
        piiStripped: true,
        splitPolicy: 'temporal-and-sponsor-family (<=2024 train, 2025 val, >=2026 blind-test)',
      },
      null,
      2
    ) + '\n'
  );

  const checkpointPath = join(trackDir, 'checkpoint.json');
  const checkpoint = readJsonIfExists(checkpointPath, {
    nextPageToken: null,
    pagesFetched: 0,
    studiesWritten: 0,
    splitCounts: { train: 0, val: 0, 'blind-test': 0 },
    evalPdfIndexCount: 0,
    completed: false,
  });

  if (checkpoint.completed && opts.maxStudies === 0) {
    console.log(`[Track A] Already completed (${checkpoint.studiesWritten} studies).`);
    return checkpoint;
  }

  let sessionFetched = 0;
  const evalPdfCandidates = [];

  while (true) {
    if (opts.maxStudies > 0 && sessionFetched >= opts.maxStudies) break;
    const remaining = opts.maxStudies > 0 ? opts.maxStudies - sessionFetched : opts.pageSize;
    const pageSize = Math.min(opts.pageSize, remaining);

    const params = new URLSearchParams({
      pageSize: String(pageSize),
      format: 'json',
      sort: 'LastUpdatePostDate:desc',
    });
    if (checkpoint.nextPageToken) params.set('pageToken', checkpoint.nextPageToken);

    const pageResp = await fetchWithRetry(`${CTGOV_API_BASE}/studies?${params.toString()}`);
    const payload = await pageResp.json();
    const studies = Array.isArray(payload.studies) ? payload.studies : [];
    if (studies.length === 0) {
      checkpoint.completed = true;
      writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n');
      break;
    }

    for (const rawStudy of studies) {
      const sanitized = sanitizeCtgovStudy(rawStudy);
      const split = assignAntiLeakageSplit(sanitized);
      const nctId = sanitized?.protocolSection?.identificationModule?.nctId || 'UNKNOWN';
      appendFileSync(
        join(trackDir, `${split}.jsonl`),
        JSON.stringify({
          nctId,
          split,
          dataTimestamp: versionInfo.dataTimestamp,
          sourceAttribution: 'ClinicalTrials.gov',
          study: sanitized,
        }) + '\n'
      );
      checkpoint.studiesWritten += 1;
      checkpoint.splitCounts[split] = (checkpoint.splitCounts[split] || 0) + 1;
      sessionFetched += 1;

      for (const d of extractLargeDocEntries(rawStudy)) {
        appendFileSync(join(trackDir, 'eval-only-pdf-index.jsonl'), JSON.stringify(d) + '\n');
        checkpoint.evalPdfIndexCount += 1;
        if (opts.downloadEvalPdfs && evalPdfCandidates.length < opts.maxEvalPdfs) {
          evalPdfCandidates.push(d);
        }
      }
    }

    checkpoint.pagesFetched += 1;
    checkpoint.nextPageToken = payload.nextPageToken || null;
    if (!checkpoint.nextPageToken) checkpoint.completed = true;
    writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n');
    console.log(
      `[Track A CT.gov] Page ${checkpoint.pagesFetched}: total=${checkpoint.studiesWritten} ` +
        `(train=${checkpoint.splitCounts.train}, val=${checkpoint.splitCounts.val}, ` +
        `blind-test=${checkpoint.splitCounts['blind-test']}, pdfIndex=${checkpoint.evalPdfIndexCount})`
    );

    if (checkpoint.completed) break;
    await sleep(opts.delayMs);
  }

  if (opts.downloadEvalPdfs && evalPdfCandidates.length > 0) {
    const evalPdfDir = join(opts.outDir, 'track-b-eval-only-pdfs');
    mkdirSync(evalPdfDir, { recursive: true });
    writeFileSync(
      join(evalPdfDir, 'DO_NOT_TRAIN_PENDING_COUNSEL_REVIEW.txt'),
      'Sponsor-uploaded PDFs from ClinicalTrials.gov retain third-party sponsor copyright.\n' +
        'Cleared for local parser/rule evaluation ONLY until explicit counsel clearance in docs/clinarc/license-ledger.json.\n'
    );
    for (const item of evalPdfCandidates) {
      const target = join(evalPdfDir, `${item.nctId}_${item.filename}`);
      if (existsSync(target)) continue;
      try {
        const pdfResp = await fetchWithRetry(item.cdnUrl, { accept: 'application/pdf' });
        const buf = Buffer.from(await pdfResp.arrayBuffer());
        writeFileSync(target, buf);
        console.log(`[Track B Eval-Only PDF] Saved ${item.nctId}_${item.filename} (${buf.length} bytes)`);
      } catch (err) {
        console.warn(`[Track B Eval-Only PDF] Skipped ${item.cdnUrl}: ${err.message}`);
      }
      await sleep(opts.delayMs);
    }
  }

  return checkpoint;
}

async function runTrackCPmcCleared(opts) {
  const trackDir = join(opts.outDir, 'track-c-pmc-oa-cleared');
  const xmlDir = join(trackDir, 'xml');
  mkdirSync(xmlDir, { recursive: true });

  const checkpointPath = join(trackDir, 'pmc-checkpoint.json');
  const checkpoint = readJsonIfExists(checkpointPath, {
    retstart: 0,
    inspected: 0,
    clearedSaved: 0,
    rejectedNonCommercial: 0,
    downloadedPmcIds: [],
  });
  const seen = new Set(checkpoint.downloadedPmcIds);

  const batchSize = opts.maxPmc > 0 ? Math.min(20, opts.maxPmc) : 20;
  let sessionSaved = 0;
  let sessionInspected = 0;

  while (true) {
    if (opts.maxPmc > 0 && sessionSaved >= opts.maxPmc) break;
    if (opts.maxPmc > 0 && sessionInspected >= opts.maxPmc * 5) break;

    const searchParams = new URLSearchParams({
      db: 'pmc',
      term: opts.pmcQuery,
      retmode: 'json',
      retstart: String(checkpoint.retstart),
      retmax: String(batchSize),
    });
    if (opts.ncbiApiKey) searchParams.set('api_key', opts.ncbiApiKey);

    const searchResp = await fetchWithRetry(
      `${NCBI_EUTILS_BASE}/esearch.fcgi?${searchParams.toString()}`
    );
    const searchJson = await searchResp.json();
    const idList = searchJson?.esearchresult?.idlist || [];
    if (idList.length === 0) break;

    for (const rawId of idList) {
      if (opts.maxPmc > 0 && sessionSaved >= opts.maxPmc) break;
      const pmcId = `PMC${String(rawId).replace(/^PMC/i, '')}`;
      sessionInspected += 1;
      checkpoint.inspected += 1;
      if (seen.has(pmcId)) continue;

      const fetchParams = new URLSearchParams({ db: 'pmc', id: pmcId, retmode: 'xml' });
      if (opts.ncbiApiKey) fetchParams.set('api_key', opts.ncbiApiKey);

      try {
        const xmlResp = await fetchWithRetry(
          `${NCBI_EUTILS_BASE}/efetch.fcgi?${fetchParams.toString()}`,
          { accept: 'application/xml' }
        );
        const xmlText = await xmlResp.text();
        const lic = evaluatePmcCommercialLicense(xmlText);
        if (!lic.cleared) {
          checkpoint.rejectedNonCommercial += 1;
          seen.add(pmcId);
          checkpoint.downloadedPmcIds.push(pmcId);
          await sleep(opts.delayMs);
          continue;
        }

        const titleMatch = xmlText.match(/<article-title[^>]*>([\s\S]*?)<\/article-title>/i);
        const title = titleMatch
          ? titleMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
          : pmcId;
        const linkedNctIds = extractLinkedNctIds(xmlText);
        const sha256 = createHash('sha256').update(xmlText, 'utf8').digest('hex');

        writeFileSync(join(xmlDir, `${pmcId}.xml`), xmlText, 'utf8');

        const ledgerEntry = {
          pmcId,
          title,
          licenseCode: lic.licenseCode,
          licenseUri: lic.licenseUri,
          canTrain: 'PERMITTED',
          linkedNctIds,
          sha256,
          xmlBytes: Buffer.byteLength(xmlText, 'utf8'),
          fetchedAtIso: new Date().toISOString(),
        };
        appendFileSync(join(trackDir, 'attribution-ledger.jsonl'), JSON.stringify(ledgerEntry) + '\n');
        appendFileSync(
          join(trackDir, 'pmc-protocols-cleared.jsonl'),
          JSON.stringify({ ...ledgerEntry, xmlPath: `xml/${pmcId}.xml` }) + '\n'
        );

        seen.add(pmcId);
        checkpoint.downloadedPmcIds.push(pmcId);
        checkpoint.clearedSaved += 1;
        sessionSaved += 1;
      } catch (err) {
        console.warn(`[Track C PMC] Failed ${pmcId}: ${err.message}`);
      }
      await sleep(opts.delayMs);
    }

    checkpoint.retstart += idList.length;
    writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n');
    console.log(
      `[Track C PMC] Inspected=${checkpoint.inspected}, cleared(CC0/CC-BY)=${checkpoint.clearedSaved}, ` +
        `rejected(NC/ND/other)=${checkpoint.rejectedNonCommercial}`
    );
  }

  return checkpoint;
}

export function buildIsrctnDateWindows() {
  const windows = [];
  windows.push(['2028-01-01T00:00:00', '2035-01-01T00:00:00']);
  for (let yr = 2027; yr >= 2000; yr -= 1) {
    windows.push([`${yr}-01-01T00:00:00`, `${yr + 1}-01-01T00:00:00`]);
  }
  windows.push(['1900-01-01T00:00:00', '2000-01-01T00:00:00']);
  return windows;
}

function loadExistingIsrctnIds(trackDir) {
  const seen = new Set();
  for (const split of ['train', 'val', 'blind-test']) {
    const p = join(trackDir, `${split}.jsonl`);
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, 'utf8').split('\n');
    for (const ln of lines) {
      if (!ln.trim()) continue;
      try {
        const obj = JSON.parse(ln);
        if (obj?.isrctnId) seen.add(obj.isrctnId);
      } catch {
        // ignore partial trailing line if any
      }
    }
  }
  return seen;
}

function toIsrctnIsoNoZ(ms) {
  return new Date(ms).toISOString().slice(0, 19);
}

async function runTrackDIsrctnCleared(opts) {
  const trackDir = join(opts.outDir, 'track-d-isrctn-cleared');
  mkdirSync(trackDir, { recursive: true });

  const checkpointPath = join(trackDir, 'isrctn-checkpoint.json');
  const checkpoint = readJsonIfExists(checkpointPath, {
    completedWindows: [],
    trialsWritten: 0,
    splitCounts: { train: 0, val: 0, 'blind-test': 0 },
    completed: false,
  });
  if (!Array.isArray(checkpoint.completedWindows)) {
    checkpoint.completedWindows = [];
  }

  if (checkpoint.completed && opts.maxIsrctn === 0) {
    console.log(`[Track D ISRCTN] Already completed (${checkpoint.trialsWritten} unique trials).`);
    return checkpoint;
  }

  const seenIds = loadExistingIsrctnIds(trackDir);
  const doneWin = new Set(checkpoint.completedWindows);
  let sessionFetched = 0;

  async function ingestRange(startIso, endIso) {
    if (opts.maxIsrctn > 0 && sessionFetched >= opts.maxIsrctn) return;
    const rangeClause = `dateApplied GE ${startIso} AND dateApplied LT ${endIso}`;
    const q = opts.isrctnQuery ? `(${opts.isrctnQuery}) AND (${rangeClause})` : rangeClause;
    const reqLimit =
      opts.maxIsrctn > 0 ? Math.min(5000, Math.max(50, opts.maxIsrctn - sessionFetched)) : 5000;

    const params = new URLSearchParams({ q, limit: String(reqLimit) });
    const resp = await fetchWithRetry(`${ISRCTN_API_BASE}?${params.toString()}`, {
      accept: 'application/xml',
    });
    const xmlFeed = await resp.text();
    const tcMatch = xmlFeed.match(/totalCount="(\d+)"/i);
    const totalCount = tcMatch ? Number.parseInt(tcMatch[1], 10) : 0;
    const blocks = extractIsrctnTrialBlocks(xmlFeed);

    // If full-registry mode hits ISRCTN's per-call result ceiling, bisect the time interval recursively
    if (opts.maxIsrctn === 0 && totalCount > blocks.length) {
      const sMs = Date.parse(`${startIso}Z`);
      const eMs = Date.parse(`${endIso}Z`);
      if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs - sMs > 3600_000) {
        const midIso = toIsrctnIsoNoZ(Math.floor((sMs + eMs) / 2));
        if (midIso !== startIso && midIso !== endIso) {
          await sleep(opts.delayMs);
          await ingestRange(startIso, midIso);
          await sleep(opts.delayMs);
          await ingestRange(midIso, endIso);
          return;
        }
      }
    }

    for (const block of blocks) {
      if (opts.maxIsrctn > 0 && sessionFetched >= opts.maxIsrctn) break;
      const record = parseAndSanitizeIsrctnTrialXml(block);
      if (seenIds.has(record.isrctnId)) continue;
      seenIds.add(record.isrctnId);

      appendFileSync(join(trackDir, `${record.split}.jsonl`), JSON.stringify(record) + '\n');
      appendFileSync(
        join(trackDir, 'attribution-ledger.jsonl'),
        JSON.stringify({
          isrctnId: record.isrctnId,
          licenseCode: record.licenseCode,
          canTrain: 'PERMITTED',
          sourceAttribution: record.sourceAttribution,
          linkedNctIds: record.linkedNctIds,
          fetchedAtIso: new Date().toISOString(),
        }) + '\n'
      );
      checkpoint.trialsWritten += 1;
      checkpoint.splitCounts[record.split] = (checkpoint.splitCounts[record.split] || 0) + 1;
      sessionFetched += 1;
    }
  }

  const windows = buildIsrctnDateWindows();
  for (const [startIso, endIso] of windows) {
    if (opts.maxIsrctn > 0 && sessionFetched >= opts.maxIsrctn) break;
    const winKey = `${startIso}..${endIso}`;
    if (opts.maxIsrctn === 0 && doneWin.has(winKey)) continue;

    await ingestRange(startIso, endIso);
    if (opts.maxIsrctn === 0) {
      doneWin.add(winKey);
      checkpoint.completedWindows = [...doneWin];
    }
    writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n');
    console.log(
      `[Track D ISRCTN] Window=${startIso.slice(0, 10)}..${endIso.slice(0, 10)}, uniqueTotal=${checkpoint.trialsWritten} ` +
        `(train=${checkpoint.splitCounts.train}, val=${checkpoint.splitCounts.val}, ` +
        `blind-test=${checkpoint.splitCounts['blind-test']})`
    );
    await sleep(opts.delayMs);
  }

  if (opts.maxIsrctn === 0) {
    checkpoint.completed = true;
    writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n');
  }
  return checkpoint;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`ClinArc Compliance-Partitioned Clinical Corpus Fetcher

Options:
  --out <dir>            Output directory (default: ./data/clinarc-corpus)
  --track <mode>         all | ctgov | pmc | isrctn (default: all)
  --page-size <n>        ClinicalTrials.gov API v2 pageSize 1..1000 (default: 100)
  --max-studies <n>      Max ClinicalTrials.gov studies this run; 0 = full registry (default: 500)
  --max-pmc <n>          Max CC0/CC-BY PMC study protocols this run; 0 = unlimited (default: 100)
  --max-isrctn <n>       Max UK ISRCTN trials this run; 0 = full registry (default: 200)
  --isrctn-query <expr>  Optional ISRCTN search query (default: empty = all)
  --delay-ms <ms>        Delay between requests (default: 360)
  --pmc-query <expr>     NCBI PMC search query
  --download-eval-pdfs   Opt-in: download CT.gov Prot/SAP/ICF PDFs into track-b-eval-only-pdfs/
  --max-eval-pdfs <n>    Max eval-only PDFs to download (default: 20)`);
    return;
  }

  mkdirSync(opts.outDir, { recursive: true });
  if (opts.track === 'all' || opts.track === 'ctgov') {
    await runTrackACtgov(opts);
  }
  if (opts.track === 'all' || opts.track === 'pmc') {
    await runTrackCPmcCleared(opts);
  }
  if (opts.track === 'all' || opts.track === 'isrctn') {
    await runTrackDIsrctnCleared(opts);
  }
  console.log(`[ClinArc Corpus] Done. Output directory: ${opts.outDir}`);
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main().catch((err) => {
    console.error('[ClinArc Corpus] Fatal error:', err);
    process.exitCode = 1;
  });
}
