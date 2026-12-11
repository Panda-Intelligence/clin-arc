-- =============================================================================
-- ClinArc × Pegasus · AACT (Aggregate Analysis of ClinicalTrials.gov)
-- Public-Domain Structural Prior Extraction Query (PostgreSQL)
--
-- Usage against CTTI AACT Cloud PostgreSQL (https://aact.ctti-clinicaltrials.org):
--   psql -h aact-db.ctti-clinicaltrials.org -p 5432 -U <AACT_USER> -d aact \
--     -v cutoff_date="'2024-12-31'" \
--     -f scripts/aact-forecast-priors-query.sql > data/clinarc-priors/aact-studies-export.csv
--
-- Compliance & Anti-Leakage Guarantees:
--   1. Queries ONLY structured NLM registry tables (studies, facilities,
--      browse_conditions, interventions, milestones, drop_withdrawals).
--      NEVER accesses sponsor-uploaded PDF documents or investigator PII/contacts.
--   2. Strict temporal anti-leakage cutoff: start_date <= 2024-12-31 so all
--      2025+ trials remain untouched for rolling time-forward backtesting (R11).
-- =============================================================================

\pset format csv
\pset tuples_only off

WITH facility_agg AS (
  SELECT
    f.nct_id,
    COUNT(*)::int AS site_count,
    COUNT(DISTINCT f.country)::int AS country_count,
    SUM(CASE WHEN f.country IN ('China', 'Taiwan', 'Hong Kong') THEN 1 ELSE 0 END)::int AS cn_sites,
    SUM(CASE WHEN f.country IN ('United States', 'Canada') THEN 1 ELSE 0 END)::int AS us_sites,
    SUM(
      CASE
        WHEN f.country IN (
          'United Kingdom', 'Germany', 'France', 'Spain', 'Italy',
          'Poland', 'Belgium', 'Netherlands', 'Sweden', 'Denmark', 'Switzerland'
        ) THEN 1
        ELSE 0
      END
    )::int AS eu_sites
  FROM ctgov.facilities f
  GROUP BY f.nct_id
),
condition_agg AS (
  SELECT
    bc.nct_id,
    STRING_AGG(DISTINCT bc.downcase_mesh_term, '; ' ORDER BY bc.downcase_mesh_term) AS mesh_terms
  FROM ctgov.browse_conditions bc
  GROUP BY bc.nct_id
),
raw_condition_agg AS (
  SELECT
    c.nct_id,
    STRING_AGG(DISTINCT c.downcase_name, '; ' ORDER BY c.downcase_name) AS raw_conditions
  FROM ctgov.conditions c
  GROUP BY c.nct_id
),
intervention_agg AS (
  SELECT
    i.nct_id,
    STRING_AGG(
      DISTINCT (COALESCE(i.intervention_type, 'OTHER') || ':' || COALESCE(i.name, '')),
      '; '
    ) AS interventions_summary
  FROM ctgov.interventions i
  GROUP BY i.nct_id
),
milestone_agg AS (
  SELECT
    m.nct_id,
    SUM(CASE WHEN UPPER(m.title) = 'SCREENED' THEN COALESCE(m.count, 0) ELSE 0 END)::int AS screened_count,
    SUM(CASE WHEN UPPER(m.title) = 'STARTED' THEN COALESCE(m.count, 0) ELSE 0 END)::int AS started_count,
    SUM(CASE WHEN UPPER(m.title) = 'COMPLETED' THEN COALESCE(m.count, 0) ELSE 0 END)::int AS completed_count
  FROM ctgov.milestones m
  WHERE LOWER(COALESCE(m.period, 'overall study')) LIKE '%overall%'
     OR LOWER(COALESCE(m.period, '')) LIKE '%treatment%'
  GROUP BY m.nct_id
),
dropout_agg AS (
  SELECT
    dw.nct_id,
    SUM(COALESCE(dw.count, 0))::int AS total_drop_count,
    SUM(
      CASE
        WHEN LOWER(COALESCE(dw.reason, '')) SIMILAR TO '%(adverse event|toxicity|side effect|intolerance)%'
        THEN COALESCE(dw.count, 0)
        ELSE 0
      END
    )::int AS ae_drop_count
  FROM ctgov.drop_withdrawals dw
  GROUP BY dw.nct_id
)
SELECT
  s.nct_id,
  s.study_type,
  COALESCE(s.phase, 'NA') AS phase,
  COALESCE(s.overall_status, 'UNKNOWN') AS overall_status,
  s.enrollment,
  COALESCE(s.enrollment_type, 'ESTIMATED') AS enrollment_type,
  TO_CHAR(s.start_date, 'YYYY-MM-DD') AS start_date,
  COALESCE(s.start_date_type, 'ESTIMATED') AS start_date_type,
  TO_CHAR(COALESCE(s.primary_completion_date, s.completion_date), 'YYYY-MM-DD') AS end_date,
  COALESCE(s.number_of_arms, 1) AS number_of_arms,
  COALESCE(fa.site_count, 1) AS site_count,
  COALESCE(fa.country_count, 1) AS country_count,
  COALESCE(fa.cn_sites, 0) AS cn_sites,
  COALESCE(fa.us_sites, 0) AS us_sites,
  COALESCE(fa.eu_sites, 0) AS eu_sites,
  COALESCE(ca.mesh_terms, rca.raw_conditions, '') AS conditions_text,
  COALESCE(ia.interventions_summary, '') AS interventions_text,
  COALESCE(ma.screened_count, 0) AS screened_count,
  COALESCE(ma.started_count, 0) AS started_count,
  COALESCE(ma.completed_count, 0) AS completed_count,
  COALESCE(da.total_drop_count, 0) AS total_drop_count,
  COALESCE(da.ae_drop_count, 0) AS ae_drop_count
FROM ctgov.studies s
LEFT JOIN facility_agg fa ON fa.nct_id = s.nct_id
LEFT JOIN condition_agg ca ON ca.nct_id = s.nct_id
LEFT JOIN raw_condition_agg rca ON rca.nct_id = s.nct_id
LEFT JOIN intervention_agg ia ON ia.nct_id = s.nct_id
LEFT JOIN milestone_agg ma ON ma.nct_id = s.nct_id
LEFT JOIN dropout_agg da ON da.nct_id = s.nct_id
WHERE s.study_type = 'INTERVENTIONAL'
  AND s.enrollment IS NOT NULL
  AND s.enrollment >= 10
  AND s.start_date IS NOT NULL
  AND s.start_date >= DATE '2012-01-01'
  AND s.start_date <= DATE '2024-12-31'
  AND COALESCE(s.primary_completion_date, s.completion_date) > s.start_date + INTERVAL '30 days'
ORDER BY s.nct_id;
