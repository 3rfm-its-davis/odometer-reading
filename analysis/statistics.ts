import { Matrix, pseudoInverse, SingularValueDecomposition } from "ml-matrix";

const LANCZOS_COEFFICIENTS = [
  676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406,
  12.507343278686905, -0.13857109526572012, 9.984369578019572e-6,
  1.5056327351493116e-7,
];

function logGamma(value: number): number {
  if (value < 0.5) {
    return (
      Math.log(Math.PI) -
      Math.log(Math.sin(Math.PI * value)) -
      logGamma(1 - value)
    );
  }
  const shifted = value - 1;
  let series = 0.9999999999998099;
  for (let index = 0; index < LANCZOS_COEFFICIENTS.length; index += 1) {
    series += LANCZOS_COEFFICIENTS[index] / (shifted + index + 1);
  }
  const scale = shifted + LANCZOS_COEFFICIENTS.length - 0.5;
  return (
    0.5 * Math.log(2 * Math.PI) +
    (shifted + 0.5) * Math.log(scale) -
    scale +
    Math.log(series)
  );
}

function betaContinuedFraction(a: number, b: number, x: number): number {
  const maximumIterations = 200;
  const epsilon = 3e-14;
  const minimum = 1e-300;
  const sum = a + b;
  const aPlusOne = a + 1;
  const aMinusOne = a - 1;
  let c = 1;
  let d = 1 - (sum * x) / aPlusOne;
  if (Math.abs(d) < minimum) d = minimum;
  d = 1 / d;
  let result = d;
  for (let iteration = 1; iteration <= maximumIterations; iteration += 1) {
    const twice = 2 * iteration;
    let coefficient =
      (iteration * (b - iteration) * x) / ((aMinusOne + twice) * (a + twice));
    d = 1 + coefficient * d;
    if (Math.abs(d) < minimum) d = minimum;
    c = 1 + coefficient / c;
    if (Math.abs(c) < minimum) c = minimum;
    d = 1 / d;
    result *= d * c;
    coefficient =
      (-(a + iteration) * (sum + iteration) * x) /
      ((a + twice) * (aPlusOne + twice));
    d = 1 + coefficient * d;
    if (Math.abs(d) < minimum) d = minimum;
    c = 1 + coefficient / c;
    if (Math.abs(c) < minimum) c = minimum;
    d = 1 / d;
    const delta = d * c;
    result *= delta;
    if (Math.abs(delta - 1) < epsilon) return result;
  }
  throw new Error("Incomplete-beta continued fraction did not converge");
}

function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const factor = Math.exp(
    logGamma(a + b) -
      logGamma(a) -
      logGamma(b) +
      a * Math.log(x) +
      b * Math.log1p(-x)
  );
  return x < (a + 1) / (a + b + 2)
    ? (factor * betaContinuedFraction(a, b, x)) / a
    : 1 - (factor * betaContinuedFraction(b, a, 1 - x)) / b;
}

export function studentTCdf(value: number, degreesOfFreedom: number): number {
  if (!(degreesOfFreedom > 0) || Number.isNaN(value)) return Number.NaN;
  if (value === Number.NEGATIVE_INFINITY) return 0;
  if (value === Number.POSITIVE_INFINITY) return 1;
  const beta = regularizedIncompleteBeta(
    degreesOfFreedom / (degreesOfFreedom + value ** 2),
    degreesOfFreedom / 2,
    0.5
  );
  return value >= 0 ? 1 - beta / 2 : beta / 2;
}

export function studentTQuantile(
  probability: number,
  degreesOfFreedom: number
): number {
  if (
    probability < 0 ||
    probability > 1 ||
    !(degreesOfFreedom > 0) ||
    Number.isNaN(probability)
  ) {
    return Number.NaN;
  }
  if (probability === 0) return Number.NEGATIVE_INFINITY;
  if (probability === 1) return Number.POSITIVE_INFINITY;
  if (probability === 0.5) return 0;
  if (probability < 0.5) {
    return -studentTQuantile(1 - probability, degreesOfFreedom);
  }
  let lower = 0;
  let upper = 1;
  while (studentTCdf(upper, degreesOfFreedom) < probability) upper *= 2;
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const midpoint = (lower + upper) / 2;
    if (studentTCdf(midpoint, degreesOfFreedom) < probability) {
      lower = midpoint;
    } else {
      upper = midpoint;
    }
  }
  return (lower + upper) / 2;
}

export interface CoefficientResult {
  estimate: number;
  stdError: number;
  ciLow: number;
  ciHigh: number;
  pValue: number;
}

export interface OlsResult {
  coefficients: CoefficientResult[];
  covarianceMatrix: number[][];
  covariance: "OLS" | "participant-clustered";
  degreesOfFreedom: number;
  fitted: number[];
  n: number;
  rank: number;
  residuals: number[];
  rSquared: number;
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 1
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

export function tukeyHinges(values: readonly number[]): [number, number] {
  if (values.length < 2) throw new Error("Quartiles require two observations");
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  const lower = ordered.slice(0, middle);
  const upper = ordered.slice(middle + (ordered.length % 2));
  return [median(lower), median(upper)];
}

export function sampleStandardDeviation(values: readonly number[]): number {
  if (values.length < 2) return Number.NaN;
  const center = mean(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - center) ** 2, 0) /
      (values.length - 1)
  );
}

export function pearson(
  left: readonly number[],
  right: readonly number[]
): number {
  if (left.length !== right.length || left.length < 2) return Number.NaN;
  const leftMean = mean(left);
  const rightMean = mean(right);
  let covariance = 0;
  let leftVariance = 0;
  let rightVariance = 0;
  for (let index = 0; index < left.length; index += 1) {
    const leftDelta = left[index] - leftMean;
    const rightDelta = right[index] - rightMean;
    covariance += leftDelta * rightDelta;
    leftVariance += leftDelta ** 2;
    rightVariance += rightDelta ** 2;
  }
  const denominator = Math.sqrt(leftVariance * rightVariance);
  return denominator === 0 ? Number.NaN : covariance / denominator;
}

function averageRanks(values: readonly number[]): number[] {
  const ordered = values
    .map((value, index) => ({ index, value }))
    .sort(
      (left, right) => left.value - right.value || left.index - right.index
    );
  const ranks = Array<number>(values.length);
  let start = 0;
  while (start < ordered.length) {
    let end = start + 1;
    while (
      end < ordered.length &&
      ordered[end].value === ordered[start].value
    ) {
      end += 1;
    }
    const averageRank = (start + 1 + end) / 2;
    for (let index = start; index < end; index += 1) {
      ranks[ordered[index].index] = averageRank;
    }
    start = end;
  }
  return ranks;
}

function normalCdf(value: number): number {
  const absolute = Math.abs(value);
  const t = 1 / (1 + 0.2316419 * absolute);
  const density = Math.exp(-(absolute ** 2) / 2) / Math.sqrt(2 * Math.PI);
  const upperTail =
    density *
    (0.31938153 * t -
      0.356563782 * t ** 2 +
      1.781477937 * t ** 3 -
      1.821255978 * t ** 4 +
      1.330274429 * t ** 5);
  return value >= 0 ? 1 - upperTail : upperTail;
}

export interface MannWhitneyResult {
  n1: number;
  n2: number;
  pValue: number;
  u: number;
  z: number;
}

export function mannWhitneyU(
  first: readonly number[],
  second: readonly number[]
): MannWhitneyResult {
  if (
    first.length === 0 ||
    second.length === 0 ||
    [...first, ...second].some((value) => !Number.isFinite(value))
  ) {
    throw new Error("Mann-Whitney samples must be non-empty and finite");
  }
  const combined = [...first, ...second];
  const ranks = averageRanks(combined);
  const rankSumFirst = ranks
    .slice(0, first.length)
    .reduce((sum, value) => sum + value, 0);
  const uFirst = rankSumFirst - (first.length * (first.length + 1)) / 2;
  const uSecond = first.length * second.length - uFirst;
  const u = Math.min(uFirst, uSecond);
  const expected = (first.length * second.length) / 2;
  const tieCounts = new Map<number, number>();
  for (const value of combined) {
    tieCounts.set(value, (tieCounts.get(value) ?? 0) + 1);
  }
  const tieSum = [...tieCounts.values()].reduce(
    (sum, count) => sum + count ** 3 - count,
    0
  );
  const total = combined.length;
  const variance =
    (first.length *
      second.length *
      (total + 1 - tieSum / (total * (total - 1)))) /
    12;
  if (!(variance > 0)) {
    return { n1: first.length, n2: second.length, pValue: 1, u, z: 0 };
  }
  const correctedDistance = Math.max(0, Math.abs(uFirst - expected) - 0.5);
  const z = correctedDistance / Math.sqrt(variance);
  const pValue = Math.min(1, 2 * (1 - normalCdf(z)));
  return { n1: first.length, n2: second.length, pValue, u, z };
}

function logCombination(total: number, selected: number): number {
  if (selected < 0 || selected > total) return Number.NEGATIVE_INFINITY;
  return (
    logGamma(total + 1) -
    logGamma(selected + 1) -
    logGamma(total - selected + 1)
  );
}

export function fisherFreemanHalton(
  firstRow: readonly number[],
  secondRow: readonly number[]
): number {
  if (
    firstRow.length !== secondRow.length ||
    firstRow.length < 2 ||
    [...firstRow, ...secondRow].some(
      (value) => !Number.isInteger(value) || value < 0
    )
  ) {
    throw new Error("Fisher exact test requires a non-negative 2-by-k table");
  }
  const columns = firstRow.map((value, index) => value + secondRow[index]);
  const firstTotal = firstRow.reduce((sum, value) => sum + value, 0);
  const grandTotal = columns.reduce((sum, value) => sum + value, 0);
  if (firstTotal === 0 || firstTotal === grandTotal) {
    throw new Error("Fisher exact test requires observations in both rows");
  }
  const denominator = logCombination(grandTotal, firstTotal);
  const observedLogProbability =
    firstRow.reduce(
      (sum, value, index) => sum + logCombination(columns[index], value),
      0
    ) - denominator;
  const futureCapacity = Array(columns.length + 1).fill(0) as number[];
  for (let index = columns.length - 1; index >= 0; index -= 1) {
    futureCapacity[index] = futureCapacity[index + 1] + columns[index];
  }
  let pValue = 0;
  const enumerate = (
    column: number,
    remaining: number,
    logNumerator: number
  ): void => {
    if (column === columns.length - 1) {
      if (remaining < 0 || remaining > columns[column]) return;
      const logProbability =
        logNumerator + logCombination(columns[column], remaining) - denominator;
      if (logProbability <= observedLogProbability + 1e-12) {
        pValue += Math.exp(logProbability);
      }
      return;
    }
    const minimum = Math.max(0, remaining - futureCapacity[column + 1]);
    const maximum = Math.min(columns[column], remaining);
    for (let value = minimum; value <= maximum; value += 1) {
      enumerate(
        column + 1,
        remaining - value,
        logNumerator + logCombination(columns[column], value)
      );
    }
  };
  enumerate(0, firstTotal, 0);
  return Math.min(1, pValue);
}

export function spearman(
  left: readonly number[],
  right: readonly number[]
): number {
  if (left.length !== right.length) return Number.NaN;
  return pearson(averageRanks(left), averageRanks(right));
}

function outerProduct(vector: readonly number[]): Matrix {
  const result = Matrix.zeros(vector.length, vector.length);
  for (let row = 0; row < vector.length; row += 1) {
    for (let column = 0; column < vector.length; column += 1) {
      result.set(row, column, vector[row] * vector[column]);
    }
  }
  return result;
}

function addInPlace(target: Matrix, value: Matrix): void {
  for (let row = 0; row < target.rows; row += 1) {
    for (let column = 0; column < target.columns; column += 1) {
      target.set(row, column, target.get(row, column) + value.get(row, column));
    }
  }
}

export function fitOls(
  design: readonly (readonly number[])[],
  outcome: readonly number[],
  clusters?: readonly string[]
): OlsResult {
  if (design.length !== outcome.length || design.length === 0) {
    throw new Error("Regression design and outcome dimensions differ");
  }
  const columnCount = design[0].length;
  if (
    columnCount === 0 ||
    design.some((row) => row.length !== columnCount) ||
    design.some((row) => row.some((value) => !Number.isFinite(value))) ||
    outcome.some((value) => !Number.isFinite(value))
  ) {
    throw new Error("Regression data are incomplete or non-finite");
  }
  if (clusters !== undefined && clusters.length !== design.length) {
    throw new Error("Cluster vector has the wrong length");
  }

  const x = new Matrix(design.map((row) => [...row]));
  const y = Matrix.columnVector(outcome);
  const pinv = pseudoInverse(x);
  const beta = pinv.mmul(y).to1DArray();
  const fitted = x.mmul(Matrix.columnVector(beta)).to1DArray();
  const residuals = outcome.map((value, index) => value - fitted[index]);
  const decomposition = new SingularValueDecomposition(x, {
    autoTranspose: true,
  });
  const rank = decomposition.rank;
  if (rank !== columnCount) {
    throw new Error(
      `Regression design is rank deficient (${rank} identified columns of ${columnCount})`
    );
  }
  const bread = pinv.mmul(pinv.transpose());
  let covariance: Matrix;
  let covarianceName: OlsResult["covariance"];
  let degreesOfFreedom: number;

  if (clusters === undefined) {
    covarianceName = "OLS";
    degreesOfFreedom = design.length - rank;
    if (degreesOfFreedom <= 0) {
      throw new Error("Regression has no residual degrees of freedom");
    }
    const residualVariance =
      residuals.reduce((sum, value) => sum + value ** 2, 0) / degreesOfFreedom;
    covariance = Matrix.mul(bread, residualVariance);
  } else {
    covarianceName = "participant-clustered";
    const meat = Matrix.zeros(columnCount, columnCount);
    const scores = new Map<string, number[]>();
    for (let index = 0; index < design.length; index += 1) {
      const score = scores.get(clusters[index]) ?? Array(columnCount).fill(0);
      for (let column = 0; column < columnCount; column += 1) {
        score[column] += design[index][column] * residuals[index];
      }
      scores.set(clusters[index], score);
    }
    if (scores.size < 2 || design.length <= columnCount) {
      throw new Error("Cluster covariance has insufficient degrees of freedom");
    }
    for (const score of scores.values()) addInPlace(meat, outerProduct(score));
    const correction =
      (scores.size / (scores.size - 1)) *
      ((design.length - 1) / (design.length - rank));
    meat.mul(correction);
    degreesOfFreedom = scores.size - 1;
    covariance = bread.mmul(meat).mmul(bread);
  }

  if (degreesOfFreedom <= 0) {
    throw new Error("Regression has no residual degrees of freedom");
  }
  const criticalValue = studentTQuantile(0.975, degreesOfFreedom);
  const coefficients = beta.map((estimate, index) => {
    const stdError = Math.sqrt(Math.max(0, covariance.get(index, index)));
    const statistic = stdError === 0 ? Number.NaN : estimate / stdError;
    const pValue = Number.isNaN(statistic)
      ? Number.NaN
      : 2 * studentTCdf(-Math.abs(statistic), degreesOfFreedom);
    return {
      estimate,
      stdError,
      ciLow: estimate - criticalValue * stdError,
      ciHigh: estimate + criticalValue * stdError,
      pValue,
    };
  });

  const outcomeMean = mean(outcome);
  const sumSquaredErrors = residuals.reduce(
    (sum, value) => sum + value ** 2,
    0
  );
  const totalSumSquares = outcome.reduce(
    (sum, value) => sum + (value - outcomeMean) ** 2,
    0
  );
  return {
    coefficients,
    covarianceMatrix: Array.from({ length: covariance.rows }, (_, row) =>
      Array.from({ length: covariance.columns }, (_, column) =>
        covariance.get(row, column)
      )
    ),
    covariance: covarianceName,
    degreesOfFreedom,
    fitted,
    n: design.length,
    rank,
    residuals,
    rSquared:
      totalSumSquares === 0
        ? Number.NaN
        : 1 - sumSquaredErrors / totalSumSquares,
  };
}
