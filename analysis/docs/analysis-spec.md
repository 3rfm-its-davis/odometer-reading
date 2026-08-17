# Analysis specification: self-reported VMT against odometer-derived VMT

**Project.** Automated Framework to Measure Vehicle Miles Traveled by Collecting Odometer Readings via Messaging Services.

**Status.** This specification is fixed before the analysis is implemented. It is committed ahead of the analysis code so that the record of what was decided, and when, is independent of the results. See §7.

**Scope.** This repository holds research-specific processing only. The deployed system code lives separately at `3rfm-its-davis/odometer-reading` and is not modified here.

---

## 1. Inputs

| File                                     | Contents                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `posts_7_28_2025.json`                   | Export of the `Post` table (178 rows)                                                                                           |
| `users_7_28_2025_non_initialized.json`   | Export of the `User` table (79 rows)                                                                                            |
| `survey_email_encrypted.csv`             | Qualtrics prescreening responses (190 rows, 56 columns). `Q13_1` holds the AES-256 ciphertext of the respondent's email address |
| `odometer-readings-claude-opus-4-5.json` | Output of the automated reading module. Not used in the comparison; retained for the extraction-accuracy figures                |

All inputs are read-only. The code must not write to them.

**These files are not committed.** They contain encrypted email addresses, IP addresses, and IP-derived coordinates. Add them to `.gitignore` and record their location in the README.

---

## 2. Time zones

The two sources are recorded on different clocks. This must be resolved before any date arithmetic is written.

| Source           | Stored time zone                       | Basis                                                                                      |
| ---------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `Post.createdAt` | **UTC** (trailing `Z`)                 | ISO 8601 notation in the export                                                            |
| `RecordedDate`   | **`America/Denver`, with DST applied** | Qualtrics account setting is Mountain Time; DST behaviour verified against the data (§2.1) |

### 2.1 Verification of DST behaviour

The Qualtrics setting is displayed as `UTC -07:00 — Mountain Time (US & Canada)`, which reads like a fixed offset, but the exported timestamps follow DST. Fieldwork ran from 2024-12-13 to 2025-07-22 and therefore crosses a DST boundary, so treating the offset as fixed shifts the summer half by one hour.

The test used is that `activatedAt` (UTC) cannot precede the time the respondent completed the survey. Counting impossible negative lags under each interpretation:

| Interpretation                 | Negative lags | 5th percentile of lag |
| ------------------------------ | ------------- | --------------------- |
| `America/Denver` (DST applied) | 4             | **+0.03 h**           |
| Fixed UTC-7 (no DST)           | 13            | -0.91 h               |
| `America/Los_Angeles`          | 42            | -0.97 h               |

The four remaining negatives under `America/Denver` are all duplicate responses (§4.1) and disappear once the first-response rule is applied.

### 2.2 Target zone

**Convert every timestamp to `America/Los_Angeles` before taking a calendar date.** Q11 asks the respondent about their own days ("Day 0 (Today)"), so calendar dates must be respondent-local. Of the 152 respondents with coordinates, 144 fall in the Pacific longitude band and 125 within roughly the Sacramento area.

Use `zoneinfo`. Do not use a fixed UTC offset, because the study period crosses a DST boundary.

### 2.3 Respondents outside Pacific

Derive a `tz_flag` from the survey coordinates using

```
tz_flag = "pacific" if LocationLongitude < -114.05 else "non_pacific"
```

Three of the 55 analysis participants are flagged `non_pacific`; all three fall in the Central band. Process them in `America/Los_Angeles` along with everyone else. The offset is two hours, so an evening submission may be assigned to the adjacent calendar day. That error is of the same order as the endpoint ambiguity already inherent in the design (§7), or smaller, and the primary comparison is a window total rather than a daily rate.

Report a sensitivity analysis excluding these three (§6.6, item 5). Do not add a coordinate-to-time-zone dependency for three cases.

Coordinates are used once, to derive `tz_flag`, and are then dropped (§4.4).

### 2.4 Check after conversion

Converted to Pacific, submission times must show

```
peak 15:00-20:00, trough 00:00-06:00
```

This is consistent with the manuscript's account of when participants submit. If the distribution does not reproduce, the conversion is wrong; stop rather than continue.

---

## 3. Preprocessing: submissions

### 3.1 Exclude study-team test uploads (required)

Drop every post whose `postedById` is

```
000a698f-f04a-446e-8d25-5ebbd7696b6f
0007afe9-17ec-4b1b-93ce-7e843111ee50
```

Five posts are affected (`41574862-IMG-1` through `-4`, and `75822320-IMG-1`). After exclusion the counts must be

```
173 posts total / 170 approved / 2 rejected / 1 submitted
64 distinct posters / 55 participants with two or more approved images / 106 intervals
```

Stop if these do not reproduce.

**Both accounts also hold a survey response and must be excluded on the survey side as well (§4.2).**

### 3.2 Approved images only

Filter on `postStatusId == "approved"`. `Post.reading` is `Float @default(0)`, so unreviewed and rejected images carry a reading of 0, which is not an odometer reading of zero. Filter before differencing.

### 3.3 Correct three readings (required)

For `58402251-IMG-1/2/3` the study team read the trip reading, which was displayed beside the odometer, and dropped its decimal point.

| Post id          | Stored (wrong) | Corrected (odometer) |
| ---------------- | -------------- | -------------------- |
| `58402251-IMG-1` | 85073          | **100885**           |
| `58402251-IMG-2` | 85201          | **100898**           |
| `58402251-IMG-3` | 85294          | **100908**           |

Basis for the correction: restoring the decimal point gives trip readings of 8507.3 / 8520.1 / 8529.4, whose intervals are 12.8 and 9.3 miles. The odometer intervals are 13 and 10 miles. The two agree within the odometer's integer rounding, which is what identifies the corrected values. Differencing the stored values gives 128 and 93 miles, wrong by an order of magnitude.

Apply the correction through a constant table in the code and log the before and after values. Do not edit the input file.

### 3.4 Instrument flag

`62380238-IMG-1/2` are trip readings recorded deliberately, because the screen the participant photographed displayed no total odometer, only a trip reading and a remaining driving range. The values are correct and must not be changed. Set `instrument = "trip"` for these two posts and `instrument = "odometer"` for all others.

These are the only two readings in the dataset with a fractional part.

---

## 4. Preprocessing: survey responses, and the join

### 4.1 Keep the first response per respondent

Where several rows share a `Q13_1` value, **keep only the one with the earliest `RecordedDate`.** Three email addresses are affected, with two, three, and two responses respectively.

The pattern is that a respondent completed the survey, registered, and then completed the survey again later. The later responses therefore carry a `RecordedDate` after `activatedAt`, which is the source of the four negative lags in §2.1. Applying this rule reduces the count of negative lags to zero.

Two of the 55 analysis participants are affected, so this rule also changes the reference date used in the interval comparison. Use the first response.

### 4.2 Exclude study-team responses (required)

Each of the two accounts in §3.1 holds one survey response. **Exclude both from every survey-side tabulation, including the rounding analysis in §5.**

After exclusion:

```
rows with a non-empty Q13_1     145   (all have Finished == 1)
distinct email ciphertexts      141
minus the two study-team rows   139
```

139 is the figure reported in the manuscript. It is the count of distinct respondents, counting a repeat respondent once and excluding the study team. Stop if this does not reproduce.

### 4.3 Join

The join key is the email ciphertext alone. Prescreening answers were never written to the study database (`cron.server.ts` extracts `QID9_1` and nothing else), so they exist only in the Qualtrics export.

```
survey.Q13_1  ==  User.email
```

Participant emails are encrypted deterministically (AES-256 with a fixed IV), so the ciphertexts can be matched directly. **Strip surrounding whitespace and lowercase both sides before matching**; both are 64-character hex strings.

Expected: all 79 user rows match, and all 55 participants with two or more approved images have a response. Stop and check normalisation if fewer match.

### 4.4 Drop identifying columns

Drop `IPAddress`, `RecipientLastName`, `RecipientFirstName`, `RecipientEmail`, and `ExternalReference`.

Use `LocationLatitude` and `LocationLongitude` once, to derive `tz_flag` (§2.3), then drop them. Keep only the flag.

Use `Q13_1` for the join only. Do not carry it into any output. Identify participants by `User.id`.

---

## 5. Analysis A: rounding structure in the self-reports

This analysis does not depend on the odometer data and covers every respondent, including those who never submitted an image. It stands whatever the comparison in §6 produces. It uses no timestamps, so it is unaffected by §2.

### 5.1 Population

The 139 respondents remaining after §4.1 and §4.2.

### 5.2 Variables

- `q9_total` = `Q9_6`, miles driven in the last seven days, asked as a single number
- `q11_daily[0..6]` = `Q11_1` through `Q11_7`, where Day 0 is the day the respondent completed the survey
- `q11_total` = the sum of `q11_daily`

### 5.3 Tabulations

For each variable, report the percentage of values that are exact multiples of 5, 10, 25, 50, and 100. Reference values:

|             | n   | %5   | %10  | %25  | %50  | %100 |
| ----------- | --- | ---- | ---- | ---- | ---- | ---- |
| `q9_total`  | 139 | 89.2 | 78.4 | 54.0 | 48.9 | 27.3 |
| `q11_total` | 139 | 58.3 | 41.7 | 12.9 | 10.8 | 5.0  |
| `q11_daily` | 973 | 57.7 | 41.0 | 8.5  | 6.6  | —    |

If these do not reproduce, the preprocessing differs from this specification.

Also report the twenty most frequent values of each variable, the count of zeros among `q11_daily` (reference: 212 of 973, 21.8%), and a within-respondent comparison of `q9_total` against `q11_total`.

### 5.4 Constraint on interpretation

Q9 and Q11 differ in two respects at once: recall against prediction, and one weekly figure against seven daily figures. The instrument cannot separate these, so the difference in coarseness cannot be attributed to either alone. The defensible statement is that asking for a single weekly total produces coarser rounding than asking for seven daily values. Q22 repeats the wording of Q11 but has no column in the export and cannot be used to break the confound.

---

## 6. Analysis B: comparison against odometer readings

### 6.1 Valid intervals

For participant _u_, order the approved posts by `createdAt` as `p_1 .. p_n`. Interval _k_ is the pair `(p_k, p_{k+1})`.

Conditions:

1. Same participant.
2. Same instrument. Both of `62380238`'s readings are `trip`, so that participant's single interval qualifies.
3. `vmt_odo >= 0`. **A negative difference is a data error; stop.** None occur in the data as specified.
4. No cap on the number of images per participant. All 106 intervals are used. Figure 7 in the manuscript reports 102 because it caps at three approved images per participant; the difference is intended and should not be reconciled.

Four intervals have `vmt_odo == 0`. These are valid observations of a participant who did not drive during the interval and must not be dropped. The primary ratio takes `q11_pred` as its denominator, so a zero numerator raises no division problem.

### 6.2 Predicted mileage

Let `day_index(t)` be the Pacific calendar date of `t` minus the Pacific calendar date of `RecordedDate`, in days.

Q11 supplies Day 0 through Day 6 only. Fill later days by **weekday-preserving repetition**:

```
q11_for_day(d) = q11_daily[d mod 7]      for d >= 0
```

Day 0 through Day 6 is exactly one week, so this repetition preserves the day of week rather than imposing a flat average. Observed indices reach Day 14, so the wrap applies at most twice.

For interval `(p_k, p_{k+1})`:

```
q11_pred = sum( q11_for_day(d) for d in [day_index(p_k)+1 .. day_index(p_{k+1})] )
```

The start day is excluded because the odometer at `p_k` already accounts for driving up to that moment.

Also compute `q11_pred_incl`, the same sum with the start day included, as a sensitivity column. Emit both.

Load carried by the repetition, measured after time-zone conversion:

```
311 observation-days in total, of which 58 (18.6%) fall beyond Day 6
18 participants require the wrap, 37 do not, and 3 lie entirely beyond Day 6
```

### 6.3 Units of aggregation

Both of the following are produced.

**Per participant** (one row each, 55 rows):

```
vmt_odo_total  = reading(p_n) - reading(p_1)
q11_pred_total = sum( q11_for_day(d) for d in [day_index(p_1)+1 .. day_index(p_n)] )
duration_days  = createdAt(p_n) - createdAt(p_1), in fractional days
```

**Per interval** (106 rows): the same quantities at interval level. Forty-seven participants contribute more than one interval, so observations are correlated within participant. **Any regression or test must use standard errors clustered on participant, or a mixed model.** Do not report an ordinary least squares or Pearson p-value as if the intervals were independent.

### 6.4 Primary quantities

Compare window totals rather than daily rates. The endpoint ambiguity described in §7 is roughly constant in absolute terms, so converting to a daily rate inflates it for short windows.

Sign and direction, fixed here so that they are not mixed:

```
ratio = vmt_odo / q11_pred        greater than 1 means the self-report understated
diff  = vmt_odo - q11_pred        positive      means the self-report understated
```

Produce:

- the paired values of `vmt_odo` and `q11_pred` for plotting
- `diff` and `ratio`
- Pearson and Spearman correlations
- a Bland-Altman style agreement plot, difference against mean

Daily rates (`vmt_odo / duration_days` against `q11_pred / n_days`) are reported as a secondary quantity only.

**Intervals with `q11_pred == 0`.** Fifteen of the 106 intervals are affected: the respondent predicted no driving on every day the interval covers, so `ratio` is undefined.

- Exclude them from any `ratio` quantity, leaving n = 91
- Retain them in `diff` and in the plots. Zero is a legitimate answer, and dropping these intervals would remove understatements selectively
- Log the identifiers and `vmt_odo` of every excluded interval

Apply the same rule at participant level and log how many participants are affected.

### 6.5 Q9 is not compared against the odometer

Q9 asks about the seven days preceding the survey. Odometer observation begins a median of 0.80 days after the survey (p25 0.08, p75 2.34, maximum 10.73, all after time-zone conversion), so the two periods do not overlap. Comparing them would set a respondent's sense of a typical week against a realised but different week, which does not test recall error.

Q9 is used only in §5.

### 6.6 Sensitivity analyses

Run and report all of these regardless of what the primary result looks like.

1. Excluding the 18 participants whose observation window extends beyond Day 6
2. Excluding the 3 participants whose window lies entirely beyond Day 6. Required, because for these three the predicted value is entirely a product of the repetition rule
3. Using `q11_pred_incl` in place of `q11_pred`
4. Excluding `62380238`, whose readings come from a different instrument
5. Excluding the 3 participants flagged `non_pacific` (§2.3)
6. Without the correction in §3.3, to quantify its effect. For the log only; not for the manuscript

### 6.7 Covariates

Report results both with and without covariates.

- `Q6_1`, vehicles in the household
- `Q8_1`, drivers of the selected vehicle
- `Q10_1`, reported difficulty of answering Q9
- `Q12_1`, reported confidence in Q11
- `Q1_1` birth year, `Q2` gender, `Q3` household income, `Q4` education

For multi-vehicle households, in addition to entering `Q6_1` as a covariate, report a stratified result restricted to `Q6_1 == 1`. Q7 instructs multi-vehicle households to keep to a single vehicle throughout, so the target vehicle should be unique, but compliance cannot be verified from the data.

---

## 7. Fixed in advance

**The conditions below are settled before any result is seen and are not to be revised in response to one.** If any of them is changed, record the reason and both the previous and the revised result.

- The population is 55 participants and 106 intervals. There is no graded subsetting
- The primary quantity is a window total, with `ratio = vmt_odo / q11_pred`
- Q9 is not compared against the odometer
- Every sensitivity analysis in §6.6 is run and reported

**Known asymmetry in how the result can be read.** The timing of a photograph relative to that day's driving is unknown: it may be taken before, during, or after. Submission time is also not capture time. Both are discussed in the manuscript. Together they leave up to roughly a day of uncertainty at each end of an interval, against a median observation window of 3.9 days. This behaves largely as random noise and therefore attenuates correlation.

- If agreement is **good**, the noise worked against finding it, so the result is conservative and can be stated as such
- If agreement is **poor**, self-report error and endpoint noise cannot be separated within this design. The defensible statement is that the two do not agree and that the temporal resolution of the method is one contributing cause

---

## 8. Outputs

Everything is written to disk. No figure enters the manuscript until the supporting output exists as a file and has been confirmed.

```
out/
  participants.csv        per participant (55 rows)
  intervals.csv           per interval (106 rows)
  survey_rounding.csv     tabulations from §5 (139 respondents)
  sensitivity.csv         primary quantities under each condition in §6.6
  covariates.csv          results with and without covariates, §6.7
  run_log.txt             exclusion counts, corrections applied, the result of every
                          expected-value check, intervals dropped from ratio quantities,
                          and the run timestamp
```

`run_log.txt` must record the outcome of the check in §2.4, the submission-side counts in §3.1, the survey-side counts in §4.2, and the join counts in §4.3. If any check fails, exit with an error rather than writing output.

No output may contain a plaintext or encrypted email address, an IP address, or a coordinate.

---

## 9. Open questions

None. §1 through §8 are sufficient to implement.

If an unanticipated case arises, stop and raise it rather than resolving it by assumption. In particular, if any expected value fails to reproduce (`173 / 170 / 2 / 1`, 64 posters, 55 participants, 106 intervals, 139 respondents), some step of the preprocessing differs from this specification and the run must not continue.
