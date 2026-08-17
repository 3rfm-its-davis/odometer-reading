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
  fitOls,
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
      ]),
    );
    assert.deepEqual(
      [...readSelectedJsonObjects(source, new Set(["keep", "alsoKeep"]))],
      [
        { keep: "first", alsoKeep: 1 },
        { keep: "second", alsoKeep: 2 },
      ],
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
    [13, 41],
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

test("zero predictions are omitted from every ratio quantity only", () => {
  const result = summarizeForTest([
    { userId: "u1", vmt: 10, predicted: 0 },
    { userId: "u2", vmt: 5, predicted: 5 },
    { userId: "u2", vmt: 0, predicted: 10 },
  ]);
  assert.equal(result.n_observations, 3);
  assert.equal(result.n_ratio, 2);
  assert.equal(result.mean_diff, 0);
  assert.equal(result.mean_ratio, 0.5);
  assert.ok(Math.abs(Number(result.ratio_of_sums) - 1 / 3) < 1e-12);
});

test("nullable survey covariates preserve missing values", () => {
  assert.equal(testInternals.surveyNumber(null, "Q6_1", true), null);
  assert.throws(
    () => testInternals.surveyNumber(null, "Q11_1"),
    /Survey field Q11_1 is empty/,
  );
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
    [10, 2, 4, 7],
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
        [1, 2, 3],
      ),
    /rank deficient/,
  );
});

test("cluster covariance matches a hand-calculated intercept-only model", () => {
  const result = fitOls(
    [[1], [1], [1], [1], [1], [1]],
    [1, 2, 4, 6, 7, 10],
    ["a", "a", "b", "b", "c", "c"],
  );
  assert.equal(result.covariance, "participant-clustered");
  assert.equal(result.degreesOfFreedom, 2);
  assert.ok(Math.abs(result.coefficients[0].estimate - 5) < 1e-12);
  assert.ok(
    Math.abs(result.coefficients[0].stdError - Math.sqrt(49 / 12)) < 1e-12,
  );
});

test("public output privacy check rejects encrypted email", () => {
  const directory = temporaryDirectory();
  try {
    const token = "a".repeat(64);
    fs.writeFileSync(path.join(directory, "bad.csv"), `value\n${token}\n`);
    assert.throws(
      () => testInternals.verifyPublicOutputs(directory, [token]),
      /Encrypted email/,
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
      JSON.stringify([{ safe: { LocationLatitude: "redacted" } }]),
    );
    assert.throws(
      () => testInternals.verifyPublicOutputs(directory, []),
      /Forbidden source property/,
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
      "new",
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
      "old",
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
