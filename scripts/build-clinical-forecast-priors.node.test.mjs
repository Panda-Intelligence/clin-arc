import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertSourceClearedForMode,
  buildClinicalForecastPriorsArtifact,
  computeSiteEmpiricalBayesPosterior,
  fitHierarchicalEmpiricalBayesPriors,
  ingestAactFlatFiles,
  ingestTrialPanoramaJsonl,
  loadLicenseLedger,
  lookupEmpiricalBayesPrior,
  parseDelimitedLine
} from './build-clinical-forecast-priors.mjs'

describe('Public clinical trial prior extractor & Empirical Bayes table builder', () => {
  it('enforces license-ledger.json gates, blocks eval-cache paths, and rejects holdout files', () => {
    const ledger = loadLicenseLedger()

    // TrialPanorama (Apache-2.0) & ISRCTN (CC0/CC-BY-4.0) pass commercial-cleared mode
    assert.equal(
      assertSourceClearedForMode({
        sourceKey: 'trialpanorama',
        filePath: 'data/clinarc-corpus/track-m2-trialpanorama/train.jsonl',
        mode: 'commercial-cleared',
        ledger
      }).canTrain,
      'PERMITTED'
    )
    assert.equal(
      assertSourceClearedForMode({
        sourceKey: 'isrctn',
        filePath: 'data/clinarc-corpus/track-d-isrctn-cleared/train.jsonl',
        mode: 'commercial-cleared',
        ledger
      }).canTrain,
      'PERMITTED'
    )

    // eval-cache benchmark files are strictly blocked even for cleared datasets
    assert.throws(
      () =>
        assertSourceClearedForMode({
          sourceKey: 'trialpanorama',
          filePath: 'data/eval-cache/trial_panorama.jsonl',
          mode: 'commercial-cleared',
          ledger
        }),
      /ERR_EVAL_CACHE_CONTAMINATION/
    )

    // Holdout split filenames (blind-test.jsonl, val.jsonl, test.jsonl) are strictly blocked
    assert.throws(
      () =>
        assertSourceClearedForMode({
          sourceKey: 'isrctn',
          filePath: 'data/clinarc-corpus/track-d-isrctn-cleared/blind-test.jsonl',
          mode: 'commercial-cleared',
          ledger
        }),
      /ERR_HOLDOUT_SPLIT_CONTAMINATION/
    )

    // ClinicalTrials.gov / AACT is blocked in commercial-cleared mode while canTrain=PENDING_COUNSEL_REVIEW,
    // but allowed in research-eval mode (canProcess=PERMITTED)
    assert.throws(
      () =>
        assertSourceClearedForMode({
          sourceKey: 'aact',
          filePath: '/tmp/aact_dump',
          mode: 'commercial-cleared',
          ledger
        }),
      /LICENSE_GATE_BLOCKED/
    )
    assert.equal(
      assertSourceClearedForMode({
        sourceKey: 'aact',
        filePath: '/tmp/aact_dump',
        mode: 'research-eval',
        ledger
      }).canProcess,
      'PERMITTED'
    )

    // PROHIBITED entries remain blocked even in research-eval mode
    const prohibitedLedger = {
      entries: [
        {
          source: 'ClinicalTrials.gov API v2 Study Metadata',
          canProcess: 'PERMITTED',
          canTrain: 'PROHIBITED'
        }
      ]
    }
    assert.throws(
      () =>
        assertSourceClearedForMode({
          sourceKey: 'aact',
          filePath: '/tmp/aact_dump',
          mode: 'research-eval',
          ledger: prohibitedLedger
        }),
      /LICENSE_GATE_BLOCKED/
    )
  })

  it('ingests CTTI AACT pipe-delimited relational tables with temporal cutoff and flow joins', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'clinarc-aact-test-'))
    try {
      assert.deepEqual(parseDelimitedLine('NCT01|"Phase 3|ADC"|240', '|'), [
        'NCT01',
        'Phase 3|ADC',
        '240'
      ])

      writeFileSync(
        join(tmpDir, 'studies.txt'),
        [
          'nct_id|study_type|phase|overall_status|enrollment|enrollment_type|start_date|primary_completion_date|brief_title',
          'NCT04100001|INTERVENTIONAL|PHASE3|COMPLETED|240|ACTUAL|2021-01-10|2022-07-10|ADC Study in NSCLC',
          'NCT04100002|INTERVENTIONAL|PHASE3|COMPLETED|180|ACTUAL|2022-03-01|2023-06-01|Trastuzumab Deruxtecan in Breast Cancer',
          'NCT04100003|INTERVENTIONAL|PHASE3|COMPLETED|300|ACTUAL|2021-05-01|2022-05-01|Monoclonal Antibody in Plaque Psoriasis',
          'NCT06999999|INTERVENTIONAL|PHASE3|RECRUITING|200|ESTIMATED|2025-04-01|2027-04-01|Future Holdout Trial',
          'NCT04100099|OBSERVATIONAL|NA|COMPLETED|500|ACTUAL|2021-01-01|2022-01-01|Observational Registry'
        ].join('\n'),
        'utf8'
      )

      writeFileSync(
        join(tmpDir, 'facilities.txt'),
        [
          'nct_id|country|status',
          'NCT04100001|China|COMPLETED',
          'NCT04100001|China|COMPLETED',
          'NCT04100001|United States|COMPLETED',
          'NCT04100001|Germany|COMPLETED',
          'NCT04100002|United States|COMPLETED',
          'NCT04100002|France|COMPLETED',
          'NCT04100003|United States|COMPLETED',
          'NCT04100003|Canada|COMPLETED'
        ].join('\n'),
        'utf8'
      )

      writeFileSync(
        join(tmpDir, 'browse_conditions.txt'),
        [
          'nct_id|downcase_mesh_term',
          'NCT04100001|carcinoma, non-small-cell lung',
          'NCT04100002|breast neoplasms',
          'NCT04100003|psoriasis'
        ].join('\n'),
        'utf8'
      )

      writeFileSync(
        join(tmpDir, 'interventions.txt'),
        [
          'nct_id|intervention_type|name',
          'NCT04100001|BIOLOGICAL|Sacituzumab tirumotecan ADC',
          'NCT04100002|BIOLOGICAL|Trastuzumab deruxtecan',
          'NCT04100003|BIOLOGICAL|Risankizumab'
        ].join('\n'),
        'utf8'
      )

      writeFileSync(
        join(tmpDir, 'milestones.txt'),
        [
          'nct_id|period|title|count',
          'NCT04100001|Overall Study|SCREENED|400',
          'NCT04100001|Overall Study|STARTED|240',
          'NCT04100001|Overall Study|COMPLETED|180',
          'NCT04100002|Overall Study|SCREENED|310',
          'NCT04100002|Overall Study|STARTED|180',
          'NCT04100003|Overall Study|STARTED|300'
        ].join('\n'),
        'utf8'
      )

      writeFileSync(
        join(tmpDir, 'drop_withdrawals.txt'),
        [
          'nct_id|reason|count',
          'NCT04100001|Adverse Event|24',
          'NCT04100001|Progressive Disease|36',
          'NCT04100002|Adverse Event / Toxicity|18',
          'NCT04100002|Withdrawal by Subject|22',
          'NCT04100003|Lost to Follow-up|21'
        ].join('\n'),
        'utf8'
      )

      const { observations, skippedStats } = await ingestAactFlatFiles(tmpDir, { cutoffYear: 2024 })
      assert.equal(observations.length, 3)
      assert.equal(skippedStats.temporal_cutoff_future, 1)
      assert.equal(skippedStats.non_interventional, 1)

      const nsclc = observations.find((o) => o.trialId === 'NCT04100001')
      assert.equal(nsclc.therapeuticArea, 'ONCOLOGY_SOLID')
      assert.equal(nsclc.phase, 'PHASE3')
      assert.equal(nsclc.modality, 'ADC_BISPECIFIC')
      assert.equal(nsclc.region, 'GLOBAL_MULTI')
      assert.equal(nsclc.siteCount, 4)
      assert.equal(nsclc.screenedCount, 400)
      assert.equal(nsclc.startedCount, 240)
      assert.equal(nsclc.droppedCount, 60)
      assert.equal(nsclc.aeDroppedCount, 24)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('ingests TrialPanorama train records while rejecting test/holdout rows and fits shrinking EB posteriors', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'clinarc-tp-eb-test-'))
    try {
      const tpFile = join(tmpDir, 'train.jsonl')
      const rows = [
        {
          targetSplit: 'train',
          row: {
            nct_id: 'NCT03900001',
            study_type: 'INTERVENTIONAL',
            phase: 'PHASE3',
            enrollment: 260,
            enrollment_type: 'ACTUAL',
            start_date: '2020-02-01',
            primary_completion_date: '2021-08-01',
            site_count: 20,
            conditions: 'Non-Small Cell Lung Cancer',
            interventions: 'Biological: Datopotamab deruxtecan',
            screened_count: 420,
            started_count: 260,
            dropped_count: 58,
            ae_dropped_count: 22
          }
        },
        {
          targetSplit: 'train',
          row: {
            nct_id: 'NCT03900002',
            study_type: 'INTERVENTIONAL',
            phase: 'PHASE3',
            enrollment: 220,
            enrollment_type: 'ACTUAL',
            start_date: '2021-01-15',
            primary_completion_date: '2022-07-15',
            site_count: 22,
            conditions: 'Metastatic Breast Cancer',
            interventions: 'Biological: Sacituzumab govitecan',
            screened_count: 360,
            started_count: 220,
            dropped_count: 48,
            ae_dropped_count: 19
          }
        },
        {
          targetSplit: 'eval-holdout-test',
          row: {
            nct_id: 'NCT03999999',
            study_type: 'INTERVENTIONAL',
            phase: 'PHASE3',
            enrollment: 999,
            start_date: '2021-01-01',
            primary_completion_date: '2022-01-01',
            site_count: 10,
            conditions: 'Lung Cancer'
          }
        }
      ]
      writeFileSync(tpFile, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')

      const tpRes = await ingestTrialPanoramaJsonl(tpFile, { cutoffYear: 2024 })
      assert.equal(tpRes.observations.length, 2)
      assert.equal(tpRes.skippedStats.heldout_split, 1)

      const hierarchy = fitHierarchicalEmpiricalBayesPriors(tpRes.observations, {
        minFineCellCount: 2
      })
      const lookup = lookupEmpiricalBayesPrior(hierarchy, {
        therapeuticArea: 'ONCOLOGY_SOLID',
        phase: 'PHASE3',
        modality: 'ADC_BISPECIFIC',
        region: 'GLOBAL_MULTI'
      })
      assert.equal(lookup.matchedLevel, 'L3_FINE_STRATUM')

      // Sparse unseen modality automatically backs off to L2_TA_PHASE
      const backoffLookup = lookupEmpiricalBayesPrior(hierarchy, {
        therapeuticArea: 'ONCOLOGY_SOLID',
        phase: 'PHASE3',
        modality: 'CELL_GENE',
        region: 'CN'
      })
      assert.equal(backoffLookup.matchedLevel, 'L2_TA_PHASE')
      assert.ok(lookup.cell.siteWeeklyRandomizationGamma.alpha0 > 0)
      assert.ok(lookup.cell.siteWeeklyRandomizationGamma.beta0PseudoSiteWeeks > 0)
      assert.ok(
        lookup.cell.siteWeeklyRandomizationGamma.p10 <= lookup.cell.siteWeeklyRandomizationGamma.p50
      )
      assert.ok(
        lookup.cell.siteWeeklyRandomizationGamma.p50 <= lookup.cell.siteWeeklyRandomizationGamma.p90
      )

      // Cold start (weeksOpen = 0) relies 100% on prior; 24 weeks open shrinks monotonically toward empirical site rate
      const coldStartPost = computeSiteEmpiricalBayesPosterior(lookup.cell, {
        weeksOpen: 0,
        observedRandomized: 0
      })
      assert.equal(coldStartPost.priorShrinkageWeight, 1)

      const fastSitePost = computeSiteEmpiricalBayesPosterior(lookup.cell, {
        weeksOpen: 24,
        observedRandomized: 24, // 1.0 subject/week >> ~0.18 prior
        observedScreened: 34,
        cycleExposures: 80,
        observedDropouts: 2
      })
      assert.ok(fastSitePost.priorShrinkageWeight < 0.5)
      assert.ok(
        fastSitePost.posteriorSiteWeeklyRandMean > lookup.cell.siteWeeklyRandomizationGamma.meanRate
      )
      assert.ok(fastSitePost.posteriorSiteWeeklyRandMean < 1.0)

      // End-to-end artifact build check in commercial-cleared mode
      const outJson = join(tmpDir, 'priors-v1.json')
      const outTsv = join(tmpDir, 'priors-v1.tsv')
      const built = await buildClinicalForecastPriorsArtifact({
        mode: 'commercial-cleared',
        ledgerPath: join(process.cwd(), 'docs/clinarc/license-ledger.json'),
        trialPanoramaJsonl: tpFile,
        isrctnJsonl: null,
        aactDir: null,
        aactCsv: null,
        ctgovJsonl: null,
        fetchHfTrialPanorama: false,
        cutoffYear: 2024,
        minFineCellCount: 2,
        outPath: outJson,
        outTsvPath: outTsv
      })
      assert.equal(built.payload.commercialDistributionCleared, true)
      assert.equal(built.sha256.length, 64)
      assert.ok(built.tsvText.includes('ONCOLOGY_SOLID|PHASE3'))
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
