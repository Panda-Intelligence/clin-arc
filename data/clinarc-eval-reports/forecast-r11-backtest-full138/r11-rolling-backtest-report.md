# ClinArc × Pegasus — R11 Rolling Backtest & P10–P90 Calibration Report

- **Verdict**: `PASS`
- **Prior Cutoff vs. Holdout Window**: Priors frozen at `<= 2024` (`sha256=db46f0be5262654d...`) | Holdout `>= 2025`
- **Unique 2025+ ACTUAL Holdout Trials**: `138` trials (`371` active rolling time-slice evaluations, `400` Philox-32 trajectories/slice)

## 1. Pooled Head-to-Head Model Comparison

| Model | LPI MedAE (wks) | LPI WAPE (%) | +12w Enroll WAPE (%) | P10–P90 Central 80% Cov | P90 Upper 90% Cov | Quantile ECE | CRPS (wks) | Winkler-80 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `NAIVE_LINEAR_EXTRAPOLATION` | 4.042 | 60.43% | 10.43% | 62.0% | 87.3% | 12.63% | 17.324 | 95.078 |
| `HOMOGENEOUS_L0_POISSON_GAMMA` | 6.149 | 65.46% | 12.09% | 47.2% | 96.5% | 27.14% | 21.331 | 154.248 |
| **`CLINARC_HIERARCHICAL_EB`** | **3.393** (-16.06%) | **24.79%** | **5.76%** | **81.9%** | **93.3%** | **5.31%** | **7.112** | **42.293** |

### Multi-Center Cohort Sub-Analysis (Sites >= 2, n=92 slices)

| Model | Multi-Site LPI MedAE (wks) | MedAE Reduction vs Naive | Multi-Site LPI WAPE (%) | Central P10–P90 Cov | One-Sided P90 Cov | CRPS (wks) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `NAIVE_LINEAR_EXTRAPOLATION` | 21.213 | — | 124.8% | 41.3% | 96.7% | 48.366 |
| `HOMOGENEOUS_L0_POISSON_GAMMA` | 18.351 | — | 122.71% | 29.3% | 96.7% | 54.003 |
| **`CLINARC_HIERARCHICAL_EB`** | **6.351** | **70.06%** | **29.08%** | **80.4%** | **89.1%** | **10.665** |

## 2. Rolling Time-Slice Breakdown (W8 / W16 / W24 / W36)

| Slice | Active Trials | Naive MedAE (wks) | Hom-EB MedAE (wks) | ClinArc MedAE (wks) | MedAE Reduction vs Naive | Central P10–P90 Cov (80% nom.) | One-Sided P90 Cov (90% nom.) | ClinArc CRPS |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **W8** | 138 | 4.509 | 9.488 | **3.5** | **22.38%** | 83.3% | 93.5% | 10.608 |
| **W16** | 107 | 3.638 | 5.286 | **3.776** | **-3.79%** | 79.4% | 89.7% | 6.168 |
| **W24** | 77 | 4.618 | 4.59 | **2.8** | **39.37%** | 85.7% | 96.1% | 4.448 |
| **W36** | 49 | 4.219 | 3.592 | **3.096** | **26.62%** | 77.5% | 95.9% | 3.513 |

## 3. Quantile Reliability Curve (ClinArc Hierarchical EB)

| Nominal Quantile | Empirical Coverage | Calibration Error |
| :---: | :---: | :---: |
| P10 (10.0%) | 11.3% | 1.3 pp |
| P25 (25.0%) | 31.3% | 6.3 pp |
| P50 (50.0%) | 58.5% | 8.5 pp |
| P75 (75.0%) | 82.2% | 7.2 pp |
| P90 (90.0%) | 93.3% | 3.3 pp |
