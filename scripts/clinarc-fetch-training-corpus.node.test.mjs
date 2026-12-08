import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignAntiLeakageSplit,
  buildCtgovLargeDocUrl,
  buildIsrctnDateWindows,
  evaluatePmcCommercialLicense,
  extractIsrctnTrialBlocks,
  extractLargeDocEntries,
  extractLinkedNctIds,
  parseAndSanitizeIsrctnTrialXml,
  sanitizeCtgovStudy,
} from './clinarc-fetch-training-corpus.mjs';

test('sanitizeCtgovStudy strips all personal contacts, emails, and phones while preserving clinical protocol fields', () => {
  const raw = {
    protocolSection: {
      identificationModule: { nctId: 'NCT06095115', briefTitle: 'Phase 3 Oncology Study' },
      sponsorCollaboratorsModule: {
        leadSponsor: { name: 'Example Pharma' },
        responsibleParty: { type: 'PRINCIPAL_INVESTIGATOR', investigatorFullName: 'Dr. Jane Doe' },
      },
      contactsLocationsModule: {
        centralContacts: [{ name: 'Alice', email: 'alice@example.org', phone: '555-0100' }],
        overallOfficials: [{ name: 'Dr. Bob', affiliation: 'Hospital' }],
        locations: [
          {
            facility: 'London Site',
            city: 'London',
            contacts: [{ name: 'Site Coord', email: 'coord@example.org' }],
          },
        ],
      },
    },
    resultsSection: {
      moreInfoModule: {
        pointOfContact: { email: 'results@example.org', phone: '555-0199' },
      },
    },
  };

  const cleaned = sanitizeCtgovStudy(raw);
  const serialized = JSON.stringify(cleaned);
  assert.equal(serialized.includes('alice@example.org'), false);
  assert.equal(serialized.includes('coord@example.org'), false);
  assert.equal(serialized.includes('results@example.org'), false);
  assert.equal(serialized.includes('Dr. Jane Doe'), false);
  assert.equal(cleaned.protocolSection.identificationModule.nctId, 'NCT06095115');
  assert.equal(cleaned.protocolSection.contactsLocationsModule.locations[0].city, 'London');
});

test('assignAntiLeakageSplit enforces temporal cutoffs (<=2024 train, 2025 val, >=2026 blind-test)', () => {
  assert.equal(
    assignAntiLeakageSplit({
      protocolSection: { statusModule: { studyFirstSubmitDate: '2023-07-14' } },
    }),
    'train'
  );
  assert.equal(
    assignAntiLeakageSplit({
      protocolSection: { statusModule: { studyFirstSubmitDate: '2025-03-01' } },
    }),
    'val'
  );
  assert.equal(
    assignAntiLeakageSplit({
      protocolSection: { statusModule: { studyFirstSubmitDate: '2026-10-12' } },
    }),
    'blind-test'
  );
});

test('buildCtgovLargeDocUrl and extractLargeDocEntries construct official CDN links tagged eval-only', () => {
  const url = buildCtgovLargeDocUrl('NCT06095115', 'Prot_000.pdf');
  assert.ok(url.endsWith('/large-docs/15/NCT06095115/Prot_000.pdf'));

  const entries = extractLargeDocEntries({
    protocolSection: { identificationModule: { nctId: 'NCT06095115' } },
    documentSection: {
      largeDocumentModule: {
        largeDocs: [
          { filename: 'Prot_000.pdf', hasProtocol: true, hasSap: false, hasIcf: false, size: 12345 },
        ],
      },
    },
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].canTrain, 'PENDING_COUNSEL_REVIEW');
  assert.equal(entries[0].hasProtocol, true);
});

test('evaluatePmcCommercialLicense accepts only CC0 and CC-BY and rejects CC-BY-NC / ND / missing', () => {
  const ccBy = `<article><permissions><license xlink:href="http://creativecommons.org/licenses/by/4.0/"><license-p>Open Access CC BY 4.0</license-p></license></permissions></article>`;
  const cc0 = `<article><permissions><license xlink:href="http://creativecommons.org/publicdomain/zero/1.0/"><license-p>CC0 1.0</license-p></license></permissions></article>`;
  const ccNc = `<article><permissions><license xlink:href="http://creativecommons.org/licenses/by-nc/4.0/"><license-p>Non-Commercial</license-p></license></permissions></article>`;
  const ccNd = `<article><permissions><license xlink:href="http://creativecommons.org/licenses/by-nd/4.0/"><license-p>NoDerivs</license-p></license></permissions></article>`;

  assert.equal(evaluatePmcCommercialLicense(ccBy).cleared, true);
  assert.equal(evaluatePmcCommercialLicense(cc0).cleared, true);
  assert.equal(evaluatePmcCommercialLicense(ccNc).cleared, false);
  assert.equal(evaluatePmcCommercialLicense(ccNd).cleared, false);
  assert.equal(evaluatePmcCommercialLicense('<article></article>').cleared, false);
});

test('extractLinkedNctIds deduplicates and normalizes NCT IDs from XML', () => {
  assert.deepEqual(
    extractLinkedNctIds('Registered under nct06095115 and NCT04267848 (see NCT06095115).'),
    ['NCT04267848', 'NCT06095115']
  );
});

test('parseAndSanitizeIsrctnTrialXml extracts UK ISRCTN fields, strips <contacts>, and redacts inline emails', () => {
  const xmlFeed = `<?xml version="1.0"?><allTrials><fullTrial><trial>
    <isrctn>12345678</isrctn>
    <dateAssigned>2026-04-12</dateAssigned>
    <title>UK Phase II Oncology Pre-Check Study</title>
    <condition>Non-small cell lung cancer</condition>
    <inclusion>Age &gt;= 18 years; confirmed NSCLC</inclusion>
    <targetNumberOfParticipants>120</targetNumberOfParticipants>
    <plainEnglishSummary>Study evaluating safety. Who is the main contact? Dr Smith, dr.smith@nhs.uk (linked to NCT06095115)</plainEnglishSummary>
    <contacts><contact><email>private@nhs.uk</email><forename>John</forename></contact></contacts>
  </trial></fullTrial></allTrials>`;

  const blocks = extractIsrctnTrialBlocks(xmlFeed);
  assert.equal(blocks.length, 1);
  const parsed = parseAndSanitizeIsrctnTrialXml(blocks[0]);
  assert.equal(parsed.isrctnId, 'ISRCTN12345678');
  assert.equal(parsed.split, 'blind-test');
  assert.equal(parsed.targetNumberOfParticipants, '120');
  assert.equal(parsed.inclusion, 'Age >= 18 years; confirmed NSCLC');
  assert.equal(JSON.stringify(parsed).includes('private@nhs.uk'), false);
  assert.equal(JSON.stringify(parsed).includes('dr.smith@nhs.uk'), false);
  assert.ok(parsed.plainEnglishSummary.includes('[REDACTED_EMAIL]'));
  assert.deepEqual(parsed.linkedNctIds, ['NCT06095115']);
});

test('buildIsrctnDateWindows covers 1900-01-01 through 2035-01-01 contiguously without gaps', () => {
  const wins = buildIsrctnDateWindows();
  const chronological = [...wins].reverse();
  assert.equal(chronological[0][0], '1900-01-01T00:00:00');
  assert.equal(chronological[chronological.length - 1][1], '2035-01-01T00:00:00');
  for (let i = 1; i < chronological.length; i += 1) {
    assert.equal(chronological[i - 1][1], chronological[i][0]);
  }
});
