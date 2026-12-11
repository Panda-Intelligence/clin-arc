# ClinArc × Pegasus — R11 Rolling Backtest & P10–P90 Calibration Report

- **Verdict**: `PASS`
- **Prior Cutoff vs. Holdout Window**: Priors frozen at `<= 2024` (`sha256=db46f0be5262654d...`) | Holdout `>= 2025`
- **Unique 2025+ ACTUAL Holdout Trials**: `87` trials (`207` active rolling time-slice evaluations, `400` Philox-32 trajectories/slice)

## 1. Pooled Head-to-Head Model Comparison

| Model | LPI MedAE (wks) | LPI WAPE (%) | +12w Enroll WAPE (%) | P10–P90 Central 80% Cov | P90 Upper 90% Cov | Quantile ECE | CRPS (wks) | Winkler-80 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `NAIVE_LINEAR_EXTRAPOLATION` | 2.845 | 39.89% | 9.41% | 61.8% | 86.0% | 10.25% | 10.017 | 61.582 |
| `HOMOGENEOUS_L0_POISSON_GAMMA` | 4.429 | 47.07% | 10.95% | 51.2% | 96.6% | 24.78% | 12.999 | 104.374 |
| **`CLINARC_HIERARCHICAL_EB`** | **2.857** (--0.42%) | **15.23%** | **5.08%** | **85.0%** | **93.7%** | **4.05%** | **3.782** | **25.609** |

### Multi-Center Cohort Sub-Analysis (Sites >= 2, n=42 slices)

| Model | Multi-Site LPI MedAE (wks) | MedAE Reduction vs Naive | Multi-Site LPI WAPE (%) | Central P10–P90 Cov | One-Sided P90 Cov | CRPS (wks) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `NAIVE_LINEAR_EXTRAPOLATION` | 10.272 | — | 110.38% | 35.7% | 92.9% | 34.55 |
| `HOMOGENEOUS_L0_POISSON_GAMMA` | 11.86 | — | 116.25% | 26.2% | 92.9% | 40.8 |
| **`CLINARC_HIERARCHICAL_EB`** | **4.428** | **56.89%** | **18.97%** | **78.6%** | **88.1%** | **5.656** |

## 2. Rolling Time-Slice Breakdown (W8 / W16 / W24 / W36)

| Slice | Active Trials | Naive MedAE (wks) | Hom-EB MedAE (wks) | ClinArc MedAE (wks) | MedAE Reduction vs Naive | Central P10–P90 Cov (80% nom.) | One-Sided P90 Cov (90% nom.) | ClinArc CRPS |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **W8** | 87 | 2.876 | 5.857 | **3** | **-4.31%** | 88.5% | 96.5% | 4.545 |
| **W16** | 60 | 3.102 | 3.599 | **3.213** | **-3.58%** | 81.7% | 88.3% | 3.379 |
| **W24** | 40 | 2.914 | 3.964 | **2.107** | **27.69%** | 82.5% | 95.0% | 3.351 |
| **W36** | 20 | 1.679 | 2.184 | **2.572** | **-53.19%** | 85.0% | 95.0% | 2.531 |

## 3. Quantile Reliability Curve (ClinArc Hierarchical EB)

| Nominal Quantile | Empirical Coverage | Calibration Error |
| :---: | :---: | :---: |
| P10 (10.0%) | 8.7% | -1.3 pp |
| P25 (25.0%) | 28.5% | 3.5 pp |
| P50 (50.0%) | 56.5% | 6.5 pp |
| P75 (75.0%) | 80.2% | 5.2 pp |
| P90 (90.0%) | 93.7% | 3.7 pp |
