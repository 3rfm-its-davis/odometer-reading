# Public analysis outputs

This directory contains publishable analysis outputs while excluding participant-linked records and quasi-identifying survey data.

## Included

- `sensitivity.csv`: condition-by-aggregation-unit sensitivity results
- `survey_rounding.csv`: variable-by-metric rounding summaries
- `covariates.csv`: model coefficient summaries
- `attrition.csv`: group-by-variable participation summaries
- `run_log_public.txt`: execution checks and aggregate model diagnostics with participant-specific log lines removed
- `intervals_comparison.svg`: full-range interval comparison figure used in the manuscript
- `intervals_comparison_zoom.svg`: 0-200 mile interval comparison figure used in the manuscript

## Excluded

Participant-level and interval-level tables, the deidentified survey intermediate, and the full run log are not included. In this small, defined population, combinations of response time, birth year, and sociodemographic categories can act as quasi-identifiers.

The two interval comparison figures are included because they are manuscript figures and encode only the two plotted coordinates and the weekday-wrap group. They contain no UUID, participant ID, embedded title, description, or metadata. Participant comparison, residual, and Bland-Altman figures are excluded because they are not used in the manuscript and therefore do not need to be public.

No input data are published. Reproducing the complete output set requires the private study inputs, which remain outside this repository.
