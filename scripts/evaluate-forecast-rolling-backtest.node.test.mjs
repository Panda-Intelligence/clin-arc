import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { fitHierarchicalEmpiricalBayesPriors } from './build-clinical-forecast-priors.mjs'
import {
  PhiloxStream,
  buildRealizedWeeklyTrajectory,
  calendarSeasonalityMultiplier,
  computeEnsembleCrps,
  mulHiLoU32,
  observeCausalSnapshotAtCutWeek,
  philox2x32R10,
  runRollingBacktestEvaluation
} from './evaluate-forecast-rolling-backtest.mjs'

describe('R11 Rolling Backtest & P10-P90 Calibration Coverage Evaluator', () => {
  it('computes bit-exact 64-bit mulHiLoU32 products and deterministic Philox-2x32-10 streams', () => {
    const pairs = [
      [0xffffffff, 0xd256d193],
      [0x80000001, 0x9e3779b9],
      [0x12345678, 0x9abcdef0],
      [0, 0xd256d193],
      [1, 1]
    ]
    for (const [a, b] of pairs) {
      const { hi, lo } = mulHiLoU32(a, b)
      const reconstructed = (BigInt(hi) << 32n) + BigInt(lo)
      const expected = BigInt(a >>> 0) * BigInt(b >>> 0)
      assert.equal(reconstructed, expected)
    }

    const rA = philox2x32R10(7, 42, 0x20261210)
    const rB = philox2x32R10(7, 42, 0x20261210)
    const rC = philox2x32R10(8, 42, 0x20261210)
    assert.deepEqual(rA, rB)
    assert.notDeepEqual(rA, rC)

    const s1 = new PhiloxStream(0xdeadbeef, 99)
    const s2 = new PhiloxStream(0xdeadbeef, 99)
    let gammaSum = 0
    const N = 2000
    for (let i = 0; i < N; i += 1) {
      const g1 = s1.sampleGamma(3.6, 2.0)
      const g2 = s2.sampleGamma(3.6, 2.0)
      assert.equal(g1, g2)
      gammaSum += g1
    }
    const empiricalMean = gammaSum / N
    assert.ok(
      Math.abs(empiricalMean - 1.8) < 0.08,
      `Expected Gamma mean ~1.8, got ${empiricalMean}`
    )

    // Verify 52-week calendar seasonality normalization stays centered near 1.0
    const startMs = Date.UTC(2025, 0, 1)
    for (const region of ['CN', 'US', 'EU', 'GLOBAL_MULTI']) {
      let sumMult = 0
      for (let w = 1; w <= 52; w += 1) {
        sumMult += calendarSeasonalityMultiplier(startMs, w, region)
      }
      const meanMult = sumMult / 52
      assert.ok(
        Math.abs(meanMult - 1.0) < 0.02,
        `Seasonality mean for ${region} drifted to ${meanMult}`
      )
    }
  })

  it('enforces temporal anti-leakage cutoff and zero train/holdout ID contamination fail-closed', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'clinarc-r11-leak-test-'))
    try {
      const hierarchy = fitHierarchicalEmpiricalBayesPriors([])
      const leakyPriorsPath = join(workDir, 'leaky-priors.json')
      writeFileSync(
        leakyPriorsPath,
        JSON.stringify({
          schemaVersion: '1.0.0',
          antiLeakageCutoffYear: 2025,
          hierarchy
        }),
        'utf8'
      )

      const holdoutPath = join(workDir, 'holdout-2025.jsonl')
      const makeStudyLine = (
        nctId,
        startDate,
        endDate,
        count,
        type = 'ACTUAL',
        status = 'COMPLETED'
      ) =>
        JSON.stringify({
          nctId,
          study: {
            protocolSection: {
              identificationModule: { nctId, briefTitle: 'Phase 3 NSCLC ADC Study' },
              statusModule: {
                overallStatus: status,
                startDateStruct: { date: startDate },
                primaryCompletionDateStruct: { date: endDate }
              },
              designModule: {
                studyType: 'INTERVENTIONAL',
                phases: ['PHASE3'],
                enrollmentInfo: { count, type }
              },
              conditionsModule: { conditions: ['Non-Small Cell Lung Cancer'] },
              armsInterventionsModule: {
                interventions: [{ type: 'BIOLOGICAL', name: 'Datopotamab deruxtecan' }]
              },
              contactsLocationsModule: {
                locations: [{ country: 'United States' }, { country: 'Germany' }]
              }
            }
          }
        })

      writeFileSync(
        holdoutPath,
        makeStudyLine('NCT09900001', '2025-02-01', '2025-11-15', 60) + '\n',
        'utf8'
      )

      // 1. Cutoff 2025 vs minHoldoutYear 2025 -> must throw ERR_TEMPORAL_LEAKAGE_DETECTED
      await assert.rejects(
        () =>
          runRollingBacktestEvaluation({
            priorsPath: leakyPriorsPath,
            holdoutCtgovPaths: [holdoutPath],
            minHoldoutYear: 2025
          }),
        /ERR_TEMPORAL_LEAKAGE_DETECTED/
      )

      // 2. Clean cutoff 2024, but NCT09900001 also exists in <=2024 train file -> must throw ERR_SPLIT_CONTAMINATION
      const cleanPriorsPath = join(workDir, 'clean-priors.json')
      writeFileSync(
        cleanPriorsPath,
        JSON.stringify({
          schemaVersion: '1.0.0',
          antiLeakageCutoffYear: 2024,
          hierarchy
        }),
        'utf8'
      )
      const contaminatedTrainPath = join(workDir, 'train.jsonl')
      writeFileSync(
        contaminatedTrainPath,
        makeStudyLine('NCT09900001', '2023-03-01', '2024-05-01', 60) + '\n',
        'utf8'
      )

      await assert.rejects(
        () =>
          runRollingBacktestEvaluation({
            priorsPath: cleanPriorsPath,
            holdoutCtgovPaths: [holdoutPath],
            verifyDisjointTrainPath: contaminatedTrainPath,
            minHoldoutYear: 2025
          }),
        /ERR_SPLIT_CONTAMINATION/
      )
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  it('beats naive linear and homogeneous baselines with calibrated P10-P90 intervals on 2025+ multi-site trials', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'clinarc-r11-calib-test-'))
    try {
      // Build a frozen <=2024 Empirical Bayes prior table from synthetic historical Oncology & Cardio cohorts
      const trainObs = []
      for (let i = 1; i <= 25; i += 1) {
        trainObs.push({
          trialId: `HIST_ONC_${i}`,
          source: 'AACT_SQL_CSV',
          split: 'train',
          studyType: 'INTERVENTIONAL',
          startYear: 2022,
          therapeuticArea: 'ONCOLOGY_SOLID',
          phase: 'PHASE3',
          modality: 'ADC_BISPECIFIC',
          region: 'GLOBAL_MULTI',
          enrollment: 140 + (i % 5) * 20,
          isActualEnrollment: true,
          siteCount: 25,
          durationWeeks: 48 + (i % 6) * 4,
          screenedCount: 240,
          startedCount: 150,
          droppedCount: 30,
          aeDroppedCount: 10
        })
        trainObs.push({
          trialId: `HIST_CARD_${i}`,
          source: 'AACT_SQL_CSV',
          split: 'train',
          studyType: 'INTERVENTIONAL',
          startYear: 2023,
          therapeuticArea: 'CARDIOMETABOLIC',
          phase: 'PHASE3',
          modality: 'SMALL_MOLECULE',
          region: 'GLOBAL_MULTI',
          enrollment: 320 + (i % 6) * 30,
          isActualEnrollment: true,
          siteCount: 20,
          durationWeeks: 36 + (i % 5) * 3,
          screenedCount: 430,
          startedCount: 330,
          droppedCount: 38,
          aeDroppedCount: 8
        })
      }

      const hierarchy = fitHierarchicalEmpiricalBayesPriors(trainObs, { minFineCellCount: 3 })
      const priorsPath = join(workDir, 'priors-2024.json')
      writeFileSync(
        priorsPath,
        JSON.stringify({
          schemaVersion: '1.0.0',
          antiLeakageCutoffYear: 2024,
          hierarchy
        }),
        'utf8'
      )

      // Generate 54 held-out 2025-2026 multi-site completed trials via AACT CSV format
      const rng = new PhiloxStream(0x20250101, 777)
      const csvLines = [
        'nct_id,study_type,overall_status,start_date,end_date,phase,enrollment,enrollment_type,site_count,cn_sites,us_sites,eu_sites,conditions_text,interventions_text'
      ]
      for (let i = 1; i <= 54; i += 1) {
        const isOnc = i % 2 === 0
        const sites = isOnc ? 24 : 18
        const rateDraw = isOnc ? rng.sampleGamma(6.0, 6.0 / 0.12) : rng.sampleGamma(6.0, 6.0 / 0.45)
        const durWeeks = isOnc ? 42 + (i % 7) * 3 : 32 + (i % 6) * 3
        const targetN = Math.max(30, Math.round(sites * durWeeks * rateDraw * 0.82))
        const startMs = Date.UTC(2025, i % 6, 5)
        const endMs = startMs + Math.round(durWeeks * 7 * 86400 * 1000)
        const sd = new Date(startMs).toISOString().slice(0, 10)
        const ed = new Date(endMs).toISOString().slice(0, 10)
        csvLines.push(
          [
            `NCT098${String(i).padStart(5, '0')}`,
            'INTERVENTIONAL',
            'COMPLETED',
            sd,
            ed,
            'PHASE3',
            targetN,
            'ACTUAL',
            sites,
            Math.floor(sites * 0.25),
            Math.floor(sites * 0.45),
            Math.ceil(sites * 0.3),
            isOnc ? 'Metastatic Non-Small Cell Lung Cancer' : 'Type 2 Diabetes Heart Failure',
            isOnc ? 'BIOLOGICAL:Datopotamab deruxtecan' : 'DRUG:Empagliflozin oral tablet'
          ].join(',')
        )
      }

      const holdoutCsvPath = join(workDir, 'aact-holdout-2025.csv')
      writeFileSync(holdoutCsvPath, csvLines.join('\n') + '\n', 'utf8')

      // Verify causal snapshot invariants on a single trial trajectory
      const sampleTrial = {
        trialId: 'NCT09800002',
        startMs: Date.UTC(2025, 1, 5),
        therapeuticArea: 'ONCOLOGY_SOLID',
        region: 'GLOBAL_MULTI',
        siteCount: 24,
        targetEnrollment: 120,
        actualDurationWeeks: 46
      }
      const traj = buildRealizedWeeklyTrajectory(sampleTrial, 0.38)
      assert.equal(traj.cumRandomizedByWeek[traj.totalWeeksInt], 120)
      const snap8 = observeCausalSnapshotAtCutWeek(sampleTrial, traj, 8)
      assert.ok(snap8.completedScreenedTotal >= snap8.observedRandomized)
      assert.ok(snap8.openSitesAtCut >= 1 && snap8.openSitesAtCut <= 24)

      // Verify exact CRPS non-negativity and zero collapse on degenerate point mass
      assert.equal(computeEnsembleCrps([20, 20, 20, 20], 20), 0)
      assert.ok(Math.abs(computeEnsembleCrps([20, 20, 20, 20], 25) - 5) < 1e-9)

      const { report, predictionLedgerRows } = await runRollingBacktestEvaluation({
        priorsPath,
        holdoutAactCsvPath: holdoutCsvPath,
        minHoldoutYear: 2025,
        cutWeeks: [8, 16, 24, 36],
        numTrajectories: 250
      })

      assert.equal(report.cohortSummary.totalUniqueHoldoutTrials, 54)
      assert.ok(predictionLedgerRows.length > 100)

      const mClin = report.pooledComparison.models.CLINARC_HIERARCHICAL_EB_STATE_MACHINE
      const mNaive = report.pooledComparison.models.NAIVE_LINEAR_EXTRAPOLATION
      const mHom = report.pooledComparison.models.HOMOGENEOUS_L0_POISSON_GAMMA

      assert.ok(
        report.pooledComparison.medAeReductionVsNaivePct >= 25.0,
        `Expected >=25% MedAE reduction vs Naive, got ${report.pooledComparison.medAeReductionVsNaivePct}%`
      )
      assert.ok(mClin.crpsWeeks < mNaive.crpsWeeks)
      assert.ok(mClin.crpsWeeks < mHom.crpsWeeks)
      assert.ok(
        mClin.p10ToP90Central80Coverage >= 0.72 && mClin.p10ToP90Central80Coverage <= 0.88,
        `Central P10-P90 coverage out of band: ${mClin.p10ToP90Central80Coverage}`
      )
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })
})
