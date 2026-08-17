import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  AnalysisError,
  prediction,
  runAtomic,
  summarizeForTest,
  testInternals,
} from "./pipeline";
import { readSelectedJsonObjects } from "./selectiveJson";
import {
  fisherFreemanHalton,
  fitOls,
  mannWhitneyU,
  studentTCdf,
  studentTQuantile,
  tukeyHinges,
} from "./statistics";

function temporaryDirectory(): string {
  return fs.mkdtempSync(path.join(process.cwd(), ".analysis-test-"));
}

test("selective JSON materializes only requested fields", () => {
  const directory = temporaryDirectory();
  try {
    const source = path.join(directory, "source.json");
    fs.writeFileSync(
      source,
      JSON.stringify([
        {
          keep: "first",
          private: { nested: ["do not retain", 42] },
          privatePrimitive: 123,
          alsoKeep: 1,
        },
        {
          keep: "second",
          private: "do not retain",
          privatePrimitive: false,
          alsoKeep: 2,
        },
      ])
    );
    assert.deepEqual(
      [...readSelectedJsonObjects(source, new Set(["keep", "alsoKeep"]))],
      [
        { keep: "first", alsoKeep: 1 },
        { keep: "second", alsoKeep: 2 },
      ]
    );
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("selective JSON rejects malformed skipped values and trailing content", () => {
  const directory = temporaryDirectory();
  try {
    const malformed = path.join(directory, "malformed.json");
    fs.writeFileSync(malformed, '[{"keep":1,"private":not-json}]');
    assert.throws(() => [
      ...readSelectedJsonObjects(malformed, new Set(["keep"])),
    ]);
    const trailing = path.join(directory, "trailing.json");
    fs.writeFileSync(trailing, "[]garbage");
    assert.throws(() => [...readSelectedJsonObjects(trailing, new Set())]);
    const invalidEscape = path.join(directory, "invalid-escape.json");
    fs.writeFileSync(invalidEscape, '[{"keep":1,"private":"bad\\q"}]');
    assert.throws(() => [
      ...readSelectedJsonObjects(invalidEscape, new Set(["keep"])),
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("prediction excludes or includes the start and wraps by weekday", () => {
  const daily = [1, 2, 3, 4, 5, 6, 7];
  assert.equal(prediction(daily, 1, 8), 30);
  assert.equal(prediction(daily, 0, 8), 31);
  assert.equal(prediction(daily, 7, 7), 1);
});

test("Tukey hinges exclude the median in an odd sample", () => {
  assert.deepEqual(
    tukeyHinges(Array.from({ length: 55 }, (_, index) => index)),
    [13, 41]
  );
});

test("Student t distribution matches reference values", () => {
  assert.ok(Math.abs(studentTCdf(2.2281388519649385, 10) - 0.975) < 1e-12);
  assert.ok(Math.abs(studentTQuantile(0.975, 10) - 2.2281388519649385) < 1e-10);
});

test("survey timestamps apply Denver DST before Pacific conversion", () => {
  const winter = testInternals.parseSurveyDateTime("1/15/2025 18:00:00");
  const summer = testInternals.parseSurveyDateTime("7/15/2025 18:00:00");
  assert.equal(winter.pacific.hour, 17);
  assert.equal(summer.pacific.hour, 17);
  assert.equal(winter.pacific.offset, -8 * 60);
  assert.equal(summer.pacific.offset, -7 * 60);
});

test("zero predictions are omitted from row ratios but retained in ratio of sums", () => {
  const result = summarizeForTest([
    { userId: "u1", vmt: 10, predicted: 0 },
    { userId: "u2", vmt: 5, predicted: 5 },
    { userId: "u2", vmt: 0, predicted: 10 },
  ]);
  assert.equal(result.n_observations, 3);
  assert.equal(result.n_ratio, 2);
  assert.equal(result.mean_diff, 0);
  assert.equal(result.mean_ratio, 0.5);
  assert.equal(result.ratio_of_sums, 1);
});

test("nullable survey covariates preserve missing values", () => {
  assert.equal(testInternals.surveyNumber(null, "Q6_1", true), null);
  assert.throws(
    () => testInternals.surveyNumber(null, "Q11_1"),
    /Survey field Q11_1 is empty/
  );
});

test("covariate codes collapse to the amended fixed groups", () => {
  assert.equal(testInternals.recodeGender(1), "woman");
  assert.equal(testInternals.recodeGender(3), "man_or_another_gender_identity");
  assert.equal(testInternals.recodeIncome(1), "under_50000");
  assert.equal(testInternals.recodeIncome(2), "50000_to_99999");
  assert.equal(testInternals.recodeIncome(6), "100000_or_more");
  assert.equal(testInternals.recodeIncome(5), null);
  assert.equal(testInternals.recodeEducation(4), "bachelors_or_below");
  assert.equal(testInternals.recodeEducation(5), "above_bachelors");
  assert.equal(testInternals.recodeEducation(7), null);
});

test("adjusted model uses common centering constants and five indicators", () => {
  const source = [
    {
      userId: "u1",
      vmt: 20,
      predicted: 10,
      covariates: {
        q6Vehicles: 2,
        q8Drivers: 2,
        q10Difficulty: 3,
        q12Confidence: 4,
        gender: "man_or_another_gender_identity" as const,
        income: "100000_or_more" as const,
        education: "above_bachelors" as const,
        ageGroup: "35_or_above" as const,
      },
    },
  ];
  const centers = {
    q6Vehicles: 1.5,
    q8Drivers: 1.25,
    q10Difficulty: 2.5,
    q12Confidence: 3.5,
  };
  const design = testInternals.buildModelDesign(source, true, false, centers);
  assert.equal(design.terms.length, 11);
  assert.deepEqual(
    design.matrix[0],
    [1, 10, 0.5, 0.75, 0.5, 0.5, 1, 0, 1, 1, 1]
  );
  const singleVehicle = testInternals.buildModelDesign(
    source,
    true,
    true,
    centers
  );
  assert.equal(singleVehicle.terms.length, 10);
  assert.equal(singleVehicle.terms.includes("q6_vehicles_centered"), false);
});

test("OLS estimates a known line", () => {
  const design = [
    [1, 0],
    [1, 1],
    [1, 2],
    [1, 3],
    [1, 4],
  ];
  const outcome = [1, 3.2, 4.8, 7.1, 9];
  const result = fitOls(design, outcome);
  assert.ok(Math.abs(result.coefficients[0].estimate - 1.04) < 1e-10);
  assert.ok(Math.abs(result.coefficients[1].estimate - 1.99) < 1e-10);
  assert.equal(result.covariance, "OLS");
});

test("OLS remains defined for a unit-leverage category", () => {
  const result = fitOls(
    [
      [1, 0, 1],
      [1, 1, 0],
      [1, 2, 0],
      [1, 3, 0],
    ],
    [10, 2, 4, 7]
  );
  assert.equal(result.n, 4);
  assert.equal(result.coefficients.length, 3);
});

test("OLS rejects rank-deficient designs", () => {
  assert.throws(
    () =>
      fitOls(
        [
          [1, 1],
          [1, 1],
          [1, 1],
        ],
        [1, 2, 3]
      ),
    /rank deficient/
  );
});

test("cluster covariance matches a hand-calculated intercept-only model", () => {
  const result = fitOls(
    [[1], [1], [1], [1], [1], [1]],
    [1, 2, 4, 6, 7, 10],
    ["a", "a", "b", "b", "c", "c"]
  );
  assert.equal(result.covariance, "participant-clustered");
  assert.equal(result.degreesOfFreedom, 2);
  assert.ok(Math.abs(result.coefficients[0].estimate - 5) < 1e-12);
  assert.ok(
    Math.abs(result.coefficients[0].stdError - Math.sqrt(49 / 12)) < 1e-12
  );
});

test("Fisher-Freeman-Halton exact test matches a 2-by-2 reference", () => {
  const pValue = fisherFreemanHalton([1, 9], [11, 3]);
  assert.ok(Math.abs(pValue - 0.0027594561852200836) < 1e-12);
});

test("Mann-Whitney U uses a two-sided continuity-corrected approximation", () => {
  const result = mannWhitneyU([1, 2, 3], [4, 5, 6]);
  assert.equal(result.u, 0);
  assert.equal(result.n1, 3);
  assert.equal(result.n2, 3);
  assert.ok(Math.abs(result.pValue - 0.0808556) < 1e-6);
});

test("comparison title option preserves all manuscript plot elements", () => {
  const predicted = [0, 10, 20, 250];
  const observed = [5, 14, 24, 260];
  const wraps = [false, true, false, true];
  const fit = fitOls(
    predicted.map((value) => [1, value]),
    observed
  );
  const titled = testInternals.comparisonSvg(
    predicted,
    observed,
    wraps,
    fit,
    "Interval",
    200
  );
  const titleless = testInternals.comparisonSvg(
    predicted,
    observed,
    wraps,
    fit,
    "Interval",
    200,
    { showTitles: false }
  );
  const manuscript = testInternals.comparisonSvg(
    predicted,
    observed,
    wraps,
    fit,
    "Interval",
    200,
    { labelStyle: "manuscript", showTitles: false }
  );
  assert.match(titled, /Interval window totals \(0-200 miles\)/);
  assert.match(titled, /1 of 4 observations outside/);
  assert.doesNotMatch(titleless, /Interval window totals/);
  assert.doesNotMatch(titleless, /observations outside/);
  assert.doesNotMatch(titleless, /Exploratory weekday-wrap grouping/);
  const plotStart = '  <line x1="82" y1="68"';
  assert.ok(titled.indexOf(plotStart) >= 0);
  assert.ok(titleless.indexOf(plotStart) >= 0);
  assert.equal(
    titleless.slice(titleless.indexOf(plotStart)),
    titled.slice(titled.indexOf(plotStart))
  );
  assert.match(titleless, /Q11 predicted VMT \(miles\)/);
  assert.match(titleless, /Odometer-derived VMT \(miles\)/);
  assert.match(titleless, /<polygon/);
  assert.match(titleless, /stroke="#e5e5e5"/);
  assert.match(titleless, /data-role="axis-tick"/);
  assert.match(titleless, /stroke="#9f1239"/);
  assert.match(titleless, /stroke="#111827"/);
  assert.match(titleless, /Exploratory: weekday wrap required/);
  assert.match(manuscript, /Self-reported VMT \(miles\)/);
  assert.match(manuscript, /Odometer-based VMT \(miles\)/);
  assert.match(manuscript, /Observation within the estimated week/);
  assert.match(manuscript, /Observation extending beyond the estimated week/);
  assert.doesNotMatch(
    manuscript,
    /Q11 predicted|Odometer-derived|Exploratory|weekday wrap/
  );
  assert.equal(
    manuscript
      .replace("Self-reported VMT (miles)", "Q11 predicted VMT (miles)")
      .replace("Odometer-based VMT (miles)", "Odometer-derived VMT (miles)")
      .replace(
        "Observation within the estimated week",
        "Exploratory: no weekday wrap"
      )
      .replace(
        "Observation extending beyond the estimated week",
        "Exploratory: weekday wrap required"
      ),
    titleless
  );
  assert.doesNotMatch(manuscript, /<(?:title|desc|metadata)\b/i);
  assert.doesNotMatch(manuscript, /\buser_id\b/i);
  assert.doesNotMatch(
    manuscript,
    /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i
  );
  const residuals = testInternals.residualSvg(fit, wraps, "Interval");
  assert.match(residuals, /residuals against fitted values/);
  assert.match(residuals, /Residual \(miles\)/);
});

test("public output privacy check rejects encrypted email", () => {
  const directory = temporaryDirectory();
  try {
    const token = "a".repeat(64);
    fs.writeFileSync(path.join(directory, "bad.csv"), `value\n${token}\n`);
    assert.throws(
      () => testInternals.verifyPublicOutputs(directory, [token]),
      /Encrypted email/
    );
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("public output privacy check rejects nested forbidden property", () => {
  const directory = temporaryDirectory();
  try {
    fs.writeFileSync(
      path.join(directory, "bad.json"),
      JSON.stringify([{ safe: { LocationLatitude: "redacted" } }])
    );
    assert.throws(
      () => testInternals.verifyPublicOutputs(directory, []),
      /Forbidden source property/
    );
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("public output privacy check rejects plaintext email and IP values", () => {
  for (const sensitive of [
    "person@example.com",
    '"person"@example.com',
    "192.0.2.10",
    "192.0.2.10:443",
    "2001:db8::1",
    "2001:db8::",
    "::1",
  ]) {
    const directory = temporaryDirectory();
    try {
      fs.writeFileSync(path.join(directory, "bad.txt"), sensitive);
      assert.throws(() => testInternals.verifyPublicOutputs(directory, []));
    } finally {
      fs.rmSync(directory, { recursive: true });
    }
  }
});

test("public run log removes participant lines and contains no UUID", () => {
  const uuid = "00130e83-c898-4282-b27c-57354eec547a";
  const publicLog = testInternals.filterPublicRunLog(
    [
      "VMT analysis run",
      "PASS participants with at least two approved posts: 55",
      `RATIO_EXCLUDED unit=interval user_id=${uuid} interval_index=2`,
      `DETAIL user_id=${uuid}`,
      "MODEL unit=participant sample=all n=55 participants=55",
      "",
    ].join("\n")
  );
  assert.match(publicLog, /PASS participants/);
  assert.match(publicLog, /MODEL unit=participant/);
  assert.doesNotMatch(publicLog, /RATIO_EXCLUDED|\buser_id\b/i);
  assert.doesNotMatch(
    publicLog,
    /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i
  );
  assert.throws(
    () => testInternals.filterPublicRunLog(`PASS opaque_id=${uuid}\n`),
    /UUID found/
  );
});

test("public release validates byte-identical aggregates and safe SVGs", () => {
  const directory = temporaryDirectory();
  try {
    const publicDirectory = path.join(directory, "public");
    fs.mkdirSync(publicDirectory);
    for (const name of [
      "sensitivity.csv",
      "survey_rounding.csv",
      "covariates.csv",
      "attrition.csv",
    ]) {
      const content = `name,value\n${name},1\n`;
      fs.writeFileSync(path.join(directory, name), content);
      fs.writeFileSync(path.join(publicDirectory, name), content);
    }
    fs.writeFileSync(
      path.join(publicDirectory, "run_log_public.txt"),
      "PASS all expected-value checks passed\n"
    );
    fs.writeFileSync(
      path.join(publicDirectory, "README.md"),
      "# Aggregate outputs\n"
    );
    const safeSvgs = new Map([
      ["intervals_comparison.svg", { circles: 76, orangePaths: 32 }],
      ["intervals_comparison_zoom.svg", { circles: 71, orangePaths: 22 }],
    ]);
    const markerSvg = (counts: { circles: number; orangePaths: number }) =>
      `<svg xmlns="http://www.w3.org/2000/svg">${"<circle/>".repeat(
        counts.circles
      )}${'<path fill="#D55E00"/>'.repeat(counts.orangePaths)}</svg>\n`;
    for (const [name, counts] of safeSvgs) {
      fs.writeFileSync(path.join(publicDirectory, name), markerSvg(counts));
    }
    testInternals.verifyPublicReleaseDirectory(directory);
    fs.writeFileSync(
      path.join(publicDirectory, "intervals_comparison_zoom.svg"),
      markerSvg({ circles: 70, orangePaths: 22 })
    );
    assert.throws(
      () => testInternals.verifyPublicReleaseDirectory(directory),
      /marker counts/
    );
    fs.writeFileSync(
      path.join(publicDirectory, "intervals_comparison_zoom.svg"),
      markerSvg(safeSvgs.get("intervals_comparison_zoom.svg")!)
    );
    fs.appendFileSync(path.join(publicDirectory, "sensitivity.csv"), "changed");
    assert.throws(
      () => testInternals.verifyPublicReleaseDirectory(directory),
      /does not match/
    );
    fs.copyFileSync(
      path.join(directory, "sensitivity.csv"),
      path.join(publicDirectory, "sensitivity.csv")
    );
    fs.appendFileSync(
      path.join(publicDirectory, "intervals_comparison.svg"),
      "<!-- user_id -->"
    );
    assert.throws(
      () => testInternals.verifyPublicReleaseDirectory(directory),
      /Participant identifier/
    );
    fs.writeFileSync(
      path.join(publicDirectory, "intervals_comparison.svg"),
      `${markerSvg(
        safeSvgs.get("intervals_comparison.svg")!
      )}<!-- 00130e83-c898-4282-b27c-57354eec547a -->`
    );
    assert.throws(
      () => testInternals.verifyPublicReleaseDirectory(directory),
      /UUID found/
    );
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("publish replaces marked output and removes backup", () => {
  const directory = temporaryDirectory();
  try {
    const output = path.join(directory, "out");
    fs.mkdirSync(output);
    fs.writeFileSync(path.join(output, ".analysis-output"), "old");
    fs.writeFileSync(path.join(output, "value.txt"), "old");
    const stage = path.join(directory, "stage");
    fs.mkdirSync(stage);
    fs.writeFileSync(path.join(stage, ".analysis-output"), "new");
    fs.writeFileSync(path.join(stage, "value.txt"), "new");
    testInternals.checkOutputTarget(output);
    testInternals.publish(stage, output);
    assert.equal(
      fs.readFileSync(path.join(output, "value.txt"), "utf8"),
      "new"
    );
    assert.equal(fs.existsSync(path.join(directory, ".out.backup")), false);
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("output target recovers an interrupted marked backup", () => {
  const directory = temporaryDirectory();
  try {
    const output = path.join(directory, "out");
    const backup = path.join(directory, ".out.backup");
    fs.mkdirSync(backup);
    fs.writeFileSync(path.join(backup, ".analysis-output"), "old");
    fs.writeFileSync(path.join(backup, "value.txt"), "old");
    testInternals.checkOutputTarget(output);
    assert.equal(
      fs.readFileSync(path.join(output, "value.txt"), "utf8"),
      "old"
    );
    assert.equal(fs.existsSync(backup), false);
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("input and output directories may not overlap", () => {
  const directory = temporaryDirectory();
  try {
    assert.throws(() => runAtomic(directory, directory), AnalysisError);
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});
