import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { DateTime, FixedOffsetZone, Zone } from "luxon";

import {
  readJsonObjectKeys,
  readSelectedJsonObjects,
  SelectiveJsonError,
} from "./selectiveJson";
import {
  mean,
  median,
  fitOls,
  pearson,
  sampleStandardDeviation,
  spearman,
  tukeyHinges,
} from "./statistics";

const POSTS_FILENAME = "posts_7_28_2025.json";
const USERS_FILENAME = "users_7_28_2025_non_initialized.json";
const SURVEY_FILENAME = "survey_email_encrypted.json";
const PACIFIC_ZONE = "America/Los_Angeles";
const MOUNTAIN_ZONE = "America/Denver";
const DAY_MILLISECONDS = 86_400_000;

const TEAM_USER_IDS = new Set([
  "000a698f-f04a-446e-8d25-5ebbd7696b6f",
  "0007afe9-17ec-4b1b-93ce-7e843111ee50",
]);
const READING_CORRECTIONS = new Map<string, [number, number]>([
  ["58402251-IMG-1", [85073, 100885]],
  ["58402251-IMG-2", [85201, 100898]],
  ["58402251-IMG-3", [85294, 100908]],
]);
const TRIP_POST_IDS = new Set(["62380238-IMG-1", "62380238-IMG-2"]);
const HEX_EMAIL = /^[0-9a-f]{64}$/;
const Q11_FIELDS = Array.from({ length: 7 }, (_, index) => `Q11_${index + 1}`);
const SURVEY_VALUE_FIELDS = [
  "Q9_6",
  ...Q11_FIELDS,
  "Q6_1",
  "Q8_1",
  "Q10_1",
  "Q12_1",
  "Q1_1",
  "Q2",
  "Q3",
  "Q4",
] as const;

type OutputValue = string | number | boolean | null;
type OutputRow = Record<string, OutputValue>;
type SurveyValues = Record<(typeof SURVEY_VALUE_FIELDS)[number], unknown>;

interface UserRecord {
  userId: string;
  encryptedEmail: string;
  activatedAt: DateTime | null;
}

interface PostRecord {
  postId: string;
  userId: string;
  createdAt: DateTime;
  status: string;
  reading: number;
  rawReading: number;
  instrument: "trip" | "odometer";
}

interface SurveyAudit {
  sourceRows: number;
  metadataRows: number;
  nonemptyEmailRows: number;
  distinctEmails: number;
  duplicateGroupSizes: number[];
  respondentsAfterTeamExclusion: number;
  matchedUsers: number;
  matchedAnalysisParticipants: number;
  negativeLagsDenverBeforeDedup: number;
  negativeLagsFixedUtc7BeforeDedup: number;
  negativeLagsLosAngelesBeforeDedup: number;
  negativeLagsAfterDedup: number;
  nonPacificAnalysisParticipants: number;
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface PrivateSurveyRecord extends SurveyValues {
  email: string;
  localParts: LocalDateTimeParts;
  recordedAtPacific: string;
  tzFlag: "pacific" | "non_pacific" | "unknown";
}

interface DeidentifiedSurveyRecord extends SurveyValues {
  user_id: string;
  recorded_at_pacific: string;
  tz_flag: "pacific" | "non_pacific" | "unknown";
}

interface PreparedSurveyRecord {
  userId: string;
  recordedAtPacific: DateTime;
  tzFlag: "pacific" | "non_pacific" | "unknown";
  q9: number;
  q11: number[];
  q6Vehicles: number | null;
  q8Drivers: number | null;
  q10Difficulty: number | null;
  q12Confidence: number | null;
  birthYear: number | null;
  gender: string | null;
  income: string | null;
  education: string | null;
}

interface ParticipantRow extends OutputRow {
  user_id: string;
  instrument: string;
  approved_post_count: number;
  interval_count: number;
  start_day_index: number;
  end_day_index: number;
  duration_days: number;
  n_days: number;
  vmt_odo_total: number;
  q11_pred_total: number;
  q11_pred_incl: number;
  diff: number;
  ratio: number;
  diff_incl: number;
  ratio_incl: number;
  agreement_mean: number;
  odo_daily_rate: number;
  pred_daily_rate: number;
  requires_wrap: boolean;
  entirely_beyond_day6: boolean;
  tz_flag: string;
  is_trip_participant: boolean;
  raw_vmt_odo: number;
}

interface IntervalRow extends OutputRow {
  user_id: string;
  interval_index: number;
  instrument: string;
  start_day_index: number;
  end_day_index: number;
  duration_days: number;
  n_days: number;
  vmt_odo: number;
  q11_pred: number;
  q11_pred_incl: number;
  diff: number;
  ratio: number;
  diff_incl: number;
  ratio_incl: number;
  agreement_mean: number;
  odo_daily_rate: number;
  pred_daily_rate: number;
  requires_wrap: boolean;
  entirely_beyond_day6: boolean;
  tz_flag: string;
  is_trip_participant: boolean;
  raw_vmt_odo: number;
}

interface Covariates {
  q6Vehicles: number | null;
  q8Drivers: number | null;
  q10Difficulty: number | null;
  q12Confidence: number | null;
  birthYear: number | null;
  gender: string | null;
  income: string | null;
  education: string | null;
}

export class AnalysisError extends Error {}

class RunLog {
  private readonly lines: string[];

  constructor(timestamp: DateTime) {
    this.lines = [
      "VMT analysis run",
      `run_timestamp_utc=${timestamp.toISO({ suppressMilliseconds: true })}`,
      "specification=analysis/docs/analysis-spec.md",
      "",
    ];
  }

  info(message: string): void {
    this.lines.push(message);
  }

  section(title: string): void {
    this.lines.push("", `[${title}]`);
  }

  check(name: string, actual: unknown, expected: unknown): void {
    if (stableStringify(actual) !== stableStringify(expected)) {
      throw new AnalysisError(
        `Expected-value check failed for ${name}: expected ${stableStringify(expected)}, got ${stableStringify(actual)}`,
      );
    }
    this.lines.push(`PASS ${name}: ${displayValue(actual)}`);
  }

  render(): string {
    return `${this.lines.join("\n").trimEnd()}\n`;
  }
}

function stableStringify(value: unknown): string {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return JSON.stringify(
      Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, child]) => [key, JSON.parse(stableStringify(child))]),
      ),
    );
  }
  return JSON.stringify(value);
}

function displayValue(value: unknown): string {
  if (typeof value === "string") return value;
  return stableStringify(value);
}

function requiredText(
  row: Record<string, unknown>,
  field: string,
  source: string,
): string {
  const value = row[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new AnalysisError(`${source}.${field} is missing or is not text`);
  }
  return value;
}

function requiredNumber(
  row: Record<string, unknown>,
  field: string,
  source: string,
): number {
  const value = row[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new AnalysisError(`${source}.${field} is missing or is not numeric`);
  }
  return value;
}

function normalizeCiphertext(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function parseUtc(
  value: unknown,
  field: string,
  nullable = false,
): DateTime | null {
  if (value === null || value === undefined || value === "") {
    if (nullable) return null;
    throw new AnalysisError(`${field} is missing`);
  }
  if (typeof value !== "string" || !value.endsWith("Z")) {
    throw new AnalysisError(
      `${field} is not an ISO 8601 UTC timestamp ending in Z`,
    );
  }
  const parsed = DateTime.fromISO(value, { setZone: true });
  if (!parsed.isValid || parsed.offset !== 0) {
    throw new AnalysisError(`${field} is not a valid UTC timestamp`);
  }
  return parsed;
}

function surveyNumber(
  value: unknown,
  field: string,
  nullable = false,
): number | null {
  if (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim().length === 0)
  ) {
    if (nullable) return null;
    throw new AnalysisError(`Survey field ${field} is empty`);
  }
  if (typeof value === "boolean") {
    throw new AnalysisError(`Survey field ${field} is not numeric`);
  }
  const number =
    typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(number)) {
    throw new AnalysisError(`Survey field ${field} is not finite`);
  }
  return number;
}

function surveyCategory(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const category = String(value).trim();
  return category.length === 0 ? null : category;
}

function isFinished(value: unknown): boolean {
  return (
    value === true ||
    value === 1 ||
    (typeof value === "string" &&
      ["1", "true"].includes(value.trim().toLowerCase()))
  );
}

function parseSurveyDateTime(value: unknown): {
  localParts: LocalDateTimeParts;
  pacific: DateTime;
} {
  if (typeof value !== "string") {
    throw new AnalysisError("RecordedDate is not text");
  }
  let denver = DateTime.fromISO(value.trim(), { zone: MOUNTAIN_ZONE });
  if (!denver.isValid || /(?:Z|[+-]\d\d:\d\d)$/.test(value.trim())) {
    denver = DateTime.fromFormat(value.trim(), "M/d/yyyy H:mm:ss", {
      locale: "en-US",
      zone: MOUNTAIN_ZONE,
    });
  }
  if (!denver.isValid) {
    throw new AnalysisError("RecordedDate has an unsupported timestamp format");
  }
  return {
    localParts: {
      year: denver.year,
      month: denver.month,
      day: denver.day,
      hour: denver.hour,
      minute: denver.minute,
      second: denver.second,
    },
    pacific: denver.setZone(PACIFIC_ZONE),
  };
}

function fromLocalParts(
  parts: LocalDateTimeParts,
  zone: string | Zone,
): DateTime {
  const value = DateTime.fromObject(parts, { zone });
  if (!value.isValid)
    throw new AnalysisError("A survey timestamp is invalid in its zone");
  return value;
}

function lagHours(
  parts: LocalDateTimeParts,
  activatedAt: DateTime,
  zone: string | Zone,
): number {
  return activatedAt.diff(fromLocalParts(parts, zone), "hours").hours;
}

function countBy<T>(values: Iterable<T>): Map<T, number> {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function isoOrThrow(value: DateTime): string {
  const iso = value.toISO({ suppressMilliseconds: true });
  if (iso === null) throw new AnalysisError("Could not serialize timestamp");
  return iso;
}

function loadUsers(sourcePath: string): UserRecord[] {
  const fields = new Set(["id", "email", "activatedAt"]);
  const users: UserRecord[] = [];
  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();
  try {
    let index = 0;
    for (const row of readSelectedJsonObjects(sourcePath, fields)) {
      index += 1;
      const source = `User row ${index}`;
      const userId = requiredText(row, "id", source);
      const encryptedEmail = normalizeCiphertext(row.email);
      if (!HEX_EMAIL.test(encryptedEmail)) {
        throw new AnalysisError(
          `${source}.email is not a 64-character hex ciphertext`,
        );
      }
      if (seenIds.has(userId) || seenEmails.has(encryptedEmail)) {
        throw new AnalysisError("User export contains a duplicate identifier");
      }
      seenIds.add(userId);
      seenEmails.add(encryptedEmail);
      users.push({
        userId,
        encryptedEmail,
        activatedAt: parseUtc(row.activatedAt, `${source}.activatedAt`, true),
      });
    }
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError("Cannot read User export", { cause: error });
  }
  return users;
}

function loadAndPreparePosts(
  sourcePath: string,
  knownUserIds: ReadonlySet<string>,
  log: RunLog,
): PostRecord[] {
  const fields = new Set([
    "id",
    "createdAt",
    "postStatusId",
    "postedById",
    "reading",
  ]);
  let sourceRows: Record<string, unknown>[];
  try {
    sourceRows = [...readSelectedJsonObjects(sourcePath, fields)];
  } catch (error) {
    throw new AnalysisError("Cannot read Post export", { cause: error });
  }

  log.section("submission preprocessing");
  log.check("source posts", sourceRows.length, 178);
  const filtered = sourceRows.filter(
    (row) => !TEAM_USER_IDS.has(String(row.postedById)),
  );
  log.check("posts after study-team exclusion", filtered.length, 173);
  const statuses = countBy(
    filtered.map((row) =>
      String(row.postStatusId ?? "")
        .trim()
        .toLowerCase(),
    ),
  );
  log.check(
    "approved posts after study-team exclusion",
    statuses.get("approved") ?? 0,
    170,
  );
  log.check(
    "rejected posts after study-team exclusion",
    statuses.get("rejected") ?? 0,
    2,
  );
  log.check(
    "submitted posts after study-team exclusion",
    statuses.get("submitted") ?? 0,
    1,
  );
  if ([...statuses.keys()].sort().join(",") !== "approved,rejected,submitted") {
    throw new AnalysisError("Post export contains an unexpected status");
  }
  log.check(
    "distinct posters after study-team exclusion",
    new Set(filtered.map((row) => requiredText(row, "postedById", "Post row")))
      .size,
    64,
  );

  const posts: PostRecord[] = [];
  const seenIds = new Set<string>();
  const correctionsSeen = new Set<string>();
  const fractionalIds = new Set<string>();
  filtered.forEach((row, index) => {
    const source = `filtered Post row ${index + 1}`;
    const postId = requiredText(row, "id", source);
    const userId = requiredText(row, "postedById", source);
    if (seenIds.has(postId))
      throw new AnalysisError("Post export contains a duplicate id");
    if (!knownUserIds.has(userId)) {
      throw new AnalysisError("Post export references a missing User row");
    }
    seenIds.add(postId);
    const rawReading = requiredNumber(row, "reading", source);
    if (!Number.isInteger(rawReading)) fractionalIds.add(postId);
    let reading = rawReading;
    const correction = READING_CORRECTIONS.get(postId);
    if (correction !== undefined) {
      const [expectedBefore, corrected] = correction;
      if (rawReading !== expectedBefore) {
        throw new AnalysisError(
          `Stored reading for required correction ${postId} changed`,
        );
      }
      reading = corrected;
      correctionsSeen.add(postId);
      log.info(
        `CORRECTION post=${postId} before=${rawReading} after=${reading}`,
      );
    }
    posts.push({
      postId,
      userId,
      createdAt: parseUtc(row.createdAt, `${source}.createdAt`)!,
      status: requiredText(row, "postStatusId", source).trim().toLowerCase(),
      reading,
      rawReading,
      instrument: TRIP_POST_IDS.has(postId) ? "trip" : "odometer",
    });
  });
  log.check("required reading corrections found", correctionsSeen.size, 3);
  log.check(
    "fractional-reading post ids",
    [...fractionalIds].sort(),
    [...TRIP_POST_IDS].sort(),
  );

  const approvedCounts = countBy(
    posts
      .filter((post) => post.status === "approved")
      .map((post) => post.userId),
  );
  const analysisUsers = [...approvedCounts].filter(([, count]) => count >= 2);
  log.check(
    "participants with at least two approved posts",
    analysisUsers.length,
    55,
  );
  log.check(
    "candidate approved-post intervals",
    analysisUsers.reduce((sum, [, count]) => sum + count - 1, 0),
    106,
  );

  const hourlyCounts = Array(24).fill(0) as number[];
  for (const post of posts)
    hourlyCounts[post.createdAt.setZone(PACIFIC_ZONE).hour] += 1;
  const peakCount = hourlyCounts
    .slice(15, 21)
    .reduce((sum, value) => sum + value, 0);
  const troughCount = hourlyCounts
    .slice(0, 6)
    .reduce((sum, value) => sum + value, 0);
  const modalHour = hourlyCounts.indexOf(Math.max(...hourlyCounts));
  if (modalHour < 15 || modalHour > 20 || peakCount <= troughCount) {
    throw new AnalysisError(
      "Pacific submission-time distribution did not reproduce",
    );
  }
  log.info(
    `PASS Pacific submission-time check: modal_hour=${String(modalHour).padStart(2, "0")}, ` +
      `peak_count=${peakCount}, trough_count=${troughCount}, ` +
      `hourly_counts=[${hourlyCounts.join(",")}]`,
  );
  log.check(
    "Pacific submission hourly distribution",
    hourlyCounts,
    [
      0, 2, 1, 1, 1, 0, 0, 8, 9, 12, 9, 8, 9, 6, 9, 18, 14, 15, 12, 11, 12, 8,
      4, 4,
    ],
  );
  return posts;
}

function buildDeidentifiedSurvey(
  sourcePath: string,
  destinationPath: string,
  users: readonly UserRecord[],
  analysisUserIds: ReadonlySet<string>,
): SurveyAudit {
  // This is the only function that selects or accesses the source longitude.
  const selectedFields = new Set<string>([
    "RecordedDate",
    "Finished",
    "Q13_1",
    ...SURVEY_VALUE_FIELDS,
    "LocationLongitude",
  ]);
  const usersByEmail = new Map(
    users.map((user) => [user.encryptedEmail, user]),
  );
  const rawRecords: PrivateSurveyRecord[] = [];
  let sourceRows = 0;
  let metadataRows = 0;
  let responseRowsStarted = false;

  try {
    for (const row of readSelectedJsonObjects(sourcePath, selectedFields)) {
      sourceRows += 1;
      let parsed: ReturnType<typeof parseSurveyDateTime>;
      try {
        parsed = parseSurveyDateTime(row.RecordedDate);
      } catch (error) {
        if (responseRowsStarted) {
          throw new AnalysisError(
            `Survey row ${sourceRows} has an invalid RecordedDate`,
            {
              cause: error,
            },
          );
        }
        metadataRows += 1;
        continue;
      }
      responseRowsStarted = true;
      const email = normalizeCiphertext(row.Q13_1);
      if (email.length === 0) continue;
      if (!HEX_EMAIL.test(email)) {
        throw new AnalysisError(
          "A survey email is not a 64-character hex ciphertext",
        );
      }
      if (!isFinished(row.Finished)) {
        throw new AnalysisError("A survey row with an email is unfinished");
      }

      const longitudeValue = row.LocationLongitude;
      delete row.LocationLongitude;
      let tzFlag: PrivateSurveyRecord["tzFlag"];
      if (
        longitudeValue === null ||
        longitudeValue === undefined ||
        (typeof longitudeValue === "string" &&
          longitudeValue.trim().length === 0)
      ) {
        tzFlag = "unknown";
      } else {
        const longitude = surveyNumber(longitudeValue, "coordinate")!;
        tzFlag = longitude < -114.05 ? "pacific" : "non_pacific";
      }
      const values = Object.fromEntries(
        SURVEY_VALUE_FIELDS.map((field) => [field, row[field]]),
      ) as SurveyValues;
      rawRecords.push({
        email,
        localParts: parsed.localParts,
        recordedAtPacific: isoOrThrow(parsed.pacific),
        tzFlag,
        ...values,
      });
    }
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    if (error instanceof SelectiveJsonError) {
      throw new AnalysisError("Cannot selectively read survey export", {
        cause: error,
      });
    }
    throw error;
  }

  const emailCounts = countBy(rawRecords.map((record) => record.email));
  if (rawRecords.length !== 145 || emailCounts.size !== 141) {
    throw new AnalysisError(
      `Survey expected-value check failed: nonempty=${rawRecords.length}, distinct=${emailCounts.size}`,
    );
  }
  const duplicateGroupSizes = [...emailCounts.values()]
    .filter((count) => count > 1)
    .sort((left, right) => left - right);
  if (stableStringify(duplicateGroupSizes) !== stableStringify([2, 2, 3])) {
    throw new AnalysisError(
      "Survey duplicate groups do not have sizes 2, 2, and 3",
    );
  }

  const interpretations: (string | Zone)[] = [
    MOUNTAIN_ZONE,
    FixedOffsetZone.instance(-7 * 60),
    PACIFIC_ZONE,
  ];
  const negativeCounts = interpretations.map(
    (interpretation) =>
      rawRecords.filter((record) => {
        const user = usersByEmail.get(record.email);
        return (
          user?.activatedAt !== null &&
          user?.activatedAt !== undefined &&
          lagHours(record.localParts, user.activatedAt, interpretation) < 0
        );
      }).length,
  );
  if (stableStringify(negativeCounts) !== stableStringify([4, 13, 42])) {
    throw new AnalysisError(
      `DST interpretation check failed: expected [4,13,42], got ${stableStringify(negativeCounts)}`,
    );
  }

  const grouped = new Map<string, PrivateSurveyRecord[]>();
  for (const record of rawRecords) {
    const records = grouped.get(record.email) ?? [];
    records.push(record);
    grouped.set(record.email, records);
  }
  const deduplicated: PrivateSurveyRecord[] = [];
  for (const records of grouped.values()) {
    records.sort(
      (left, right) =>
        fromLocalParts(left.localParts, MOUNTAIN_ZONE).toMillis() -
        fromLocalParts(right.localParts, MOUNTAIN_ZONE).toMillis(),
    );
    if (
      records.length > 1 &&
      fromLocalParts(records[0].localParts, MOUNTAIN_ZONE).toMillis() ===
        fromLocalParts(records[1].localParts, MOUNTAIN_ZONE).toMillis()
    ) {
      throw new AnalysisError(
        "Duplicate survey responses tie for earliest RecordedDate",
      );
    }
    deduplicated.push(records[0]);
  }

  const matchedUserIds = new Set(
    deduplicated
      .map((record) => usersByEmail.get(record.email)?.userId)
      .filter((userId): userId is string => userId !== undefined),
  );
  if (matchedUserIds.size !== 79 || matchedUserIds.size !== users.length) {
    throw new AnalysisError("Survey/User join did not match all 79 User rows");
  }
  if ([...analysisUserIds].some((userId) => !matchedUserIds.has(userId))) {
    throw new AnalysisError(
      "An analysis participant did not match a survey response",
    );
  }
  const negativeAfterDedup = deduplicated.filter((record) => {
    const user = usersByEmail.get(record.email);
    return (
      user?.activatedAt !== null &&
      user?.activatedAt !== undefined &&
      lagHours(record.localParts, user.activatedAt, MOUNTAIN_ZONE) < 0
    );
  }).length;
  if (negativeAfterDedup !== 0) {
    throw new AnalysisError(
      "Negative activation lags remain after deduplication",
    );
  }

  let excludedTeamRows = 0;
  const deidentified: DeidentifiedSurveyRecord[] = [];
  for (const record of deduplicated) {
    const userId = usersByEmail.get(record.email)?.userId ?? "";
    if (TEAM_USER_IDS.has(userId)) {
      excludedTeamRows += 1;
      continue;
    }
    const values = Object.fromEntries(
      SURVEY_VALUE_FIELDS.map((field) => [field, record[field]]),
    ) as SurveyValues;
    deidentified.push({
      user_id: userId,
      recorded_at_pacific: record.recordedAtPacific,
      tz_flag: record.tzFlag,
      ...values,
    });
  }
  if (excludedTeamRows !== 2 || deidentified.length !== 139) {
    throw new AnalysisError(
      "Study-team survey exclusion did not leave 139 respondents",
    );
  }
  const participantRows = deidentified.filter((record) =>
    analysisUserIds.has(record.user_id),
  );
  if (participantRows.length !== 55) {
    throw new AnalysisError(
      "Deidentified survey is missing analysis participants",
    );
  }
  if (participantRows.some((record) => record.tz_flag === "unknown")) {
    throw new AnalysisError("An analysis participant has no tz_flag");
  }
  const nonPacificCount = participantRows.filter(
    (record) => record.tz_flag === "non_pacific",
  ).length;
  if (nonPacificCount !== 3) {
    throw new AnalysisError(
      `Expected 3 non-Pacific participants, got ${nonPacificCount}`,
    );
  }

  deidentified.sort(
    (left, right) =>
      left.recorded_at_pacific.localeCompare(right.recorded_at_pacific) ||
      left.user_id.localeCompare(right.user_id),
  );
  fs.writeFileSync(
    destinationPath,
    `${JSON.stringify(deidentified, null, 2)}\n`,
    "utf8",
  );
  return {
    sourceRows,
    metadataRows,
    nonemptyEmailRows: rawRecords.length,
    distinctEmails: emailCounts.size,
    duplicateGroupSizes,
    respondentsAfterTeamExclusion: deidentified.length,
    matchedUsers: matchedUserIds.size,
    matchedAnalysisParticipants: participantRows.length,
    negativeLagsDenverBeforeDedup: negativeCounts[0],
    negativeLagsFixedUtc7BeforeDedup: negativeCounts[1],
    negativeLagsLosAngelesBeforeDedup: negativeCounts[2],
    negativeLagsAfterDedup: negativeAfterDedup,
    nonPacificAnalysisParticipants: nonPacificCount,
  };
}

function loadDeidentifiedSurvey(sourcePath: string): PreparedSurveyRecord[] {
  let records: unknown;
  try {
    records = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  } catch (error) {
    throw new AnalysisError("Cannot read deidentified survey dataset", {
      cause: error,
    });
  }
  if (!Array.isArray(records) || records.length !== 139) {
    throw new AnalysisError(
      "Deidentified survey dataset does not have 139 rows",
    );
  }
  return records.map((unknownRecord, index) => {
    if (unknownRecord === null || typeof unknownRecord !== "object") {
      throw new AnalysisError(
        `Deidentified survey row ${index + 1} is invalid`,
      );
    }
    const record = unknownRecord as Record<string, unknown>;
    const q9 = surveyNumber(record.Q9_6, "Q9_6")!;
    const q11 = Q11_FIELDS.map((field) => surveyNumber(record[field], field)!);
    if (q9 < 0 || q11.some((value) => value < 0)) {
      throw new AnalysisError("Survey mileage contains a negative value");
    }
    const recordedAtPacific = DateTime.fromISO(
      String(record.recorded_at_pacific),
      {
        setZone: true,
      },
    );
    if (!recordedAtPacific.isValid) {
      throw new AnalysisError("Deidentified RecordedDate is invalid");
    }
    const tzFlag = String(record.tz_flag);
    if (!(["pacific", "non_pacific", "unknown"] as string[]).includes(tzFlag)) {
      throw new AnalysisError("Deidentified tz_flag is invalid");
    }
    return {
      userId: String(record.user_id),
      recordedAtPacific,
      tzFlag: tzFlag as PreparedSurveyRecord["tzFlag"],
      q9,
      q11,
      q6Vehicles: surveyNumber(record.Q6_1, "Q6_1", true),
      q8Drivers: surveyNumber(record.Q8_1, "Q8_1", true),
      q10Difficulty: surveyNumber(record.Q10_1, "Q10_1", true),
      q12Confidence: surveyNumber(record.Q12_1, "Q12_1", true),
      birthYear: surveyNumber(record.Q1_1, "Q1_1", true),
      gender: surveyCategory(record.Q2),
      income: surveyCategory(record.Q3),
      education: surveyCategory(record.Q4),
    };
  });
}

export function prediction(
  q11Daily: readonly number[],
  start: number,
  end: number,
): number {
  if (start < 0 || end < start)
    throw new AnalysisError("Invalid Q11 day range");
  let total = 0;
  for (let day = start; day <= end; day += 1) total += q11Daily[day % 7];
  return total;
}

function safeRatio(numerator: number, denominator: number): number {
  return denominator === 0 ? Number.NaN : numerator / denominator;
}

function calendarOrdinal(value: DateTime): number {
  return Date.UTC(value.year, value.month - 1, value.day) / DAY_MILLISECONDS;
}

function buildComparisonRows(
  posts: readonly PostRecord[],
  survey: readonly PreparedSurveyRecord[],
  log: RunLog,
): {
  participants: ParticipantRow[];
  intervals: IntervalRow[];
  covariates: Map<string, Covariates>;
} {
  const grouped = new Map<string, PostRecord[]>();
  for (const post of posts.filter(
    (candidate) => candidate.status === "approved",
  )) {
    const userPosts = grouped.get(post.userId) ?? [];
    userPosts.push(post);
    grouped.set(post.userId, userPosts);
  }
  const eligible = new Map(
    [...grouped]
      .filter(([, userPosts]) => userPosts.length >= 2)
      .map(([userId, userPosts]) => [
        userId,
        userPosts.sort(
          (left, right) =>
            left.createdAt.toMillis() - right.createdAt.toMillis(),
        ),
      ]),
  );
  const surveyByUser = new Map(
    survey
      .filter((record) => record.userId !== "")
      .map((record) => [record.userId, record]),
  );
  if ([...eligible.keys()].some((userId) => !surveyByUser.has(userId))) {
    throw new AnalysisError(
      "An analysis participant is absent from survey data",
    );
  }
  const tripUsers = new Set(
    posts
      .filter((post) => TRIP_POST_IDS.has(post.postId))
      .map((post) => post.userId),
  );
  if (tripUsers.size !== 1) {
    throw new AnalysisError(
      "Trip-reading posts do not belong to one participant",
    );
  }
  const tripUserId = [...tripUsers][0];
  const participants: ParticipantRow[] = [];
  const intervals: IntervalRow[] = [];
  const covariates = new Map<string, Covariates>();
  const firstUploadLags: number[] = [];

  for (const [userId, userPosts] of [...eligible].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const surveyRecord = surveyByUser.get(userId)!;
    const instruments = new Set(userPosts.map((post) => post.instrument));
    if (instruments.size !== 1) {
      throw new AnalysisError(
        "An analysis participant mixes reading instruments",
      );
    }
    const instrument = [...instruments][0];
    const surveyOrdinal = calendarOrdinal(surveyRecord.recordedAtPacific);
    const dayIndices = userPosts.map(
      (post) =>
        calendarOrdinal(post.createdAt.setZone(PACIFIC_ZONE)) - surveyOrdinal,
    );
    if (dayIndices.some((day) => day < 0)) {
      throw new AnalysisError("An approved post precedes survey Day 0");
    }
    if (
      dayIndices.some((day, index) => index > 0 && day < dayIndices[index - 1])
    ) {
      throw new AnalysisError("Pacific post dates are not monotonic");
    }
    firstUploadLags.push(
      userPosts[0].createdAt.diff(surveyRecord.recordedAtPacific, "days").days,
    );
    const first = userPosts[0];
    const last = userPosts.at(-1)!;
    const startIndex = dayIndices[0];
    const endIndex = dayIndices.at(-1)!;
    const durationDays = last.createdAt.diff(first.createdAt, "days").days;
    if (durationDays <= 0)
      throw new AnalysisError("Observation duration is not positive");
    const vmt = last.reading - first.reading;
    const rawVmt = last.rawReading - first.rawReading;
    if (vmt < 0)
      throw new AnalysisError("A participant has negative odometer VMT");
    const predicted =
      endIndex > startIndex
        ? prediction(surveyRecord.q11, startIndex + 1, endIndex)
        : 0;
    const predictedInclusive = prediction(
      surveyRecord.q11,
      startIndex,
      endIndex,
    );
    const nDays = endIndex - startIndex;
    const requiresWrap = endIndex > 6;
    const entirelyBeyond = startIndex > 6;
    participants.push({
      user_id: userId,
      instrument,
      approved_post_count: userPosts.length,
      interval_count: userPosts.length - 1,
      start_day_index: startIndex,
      end_day_index: endIndex,
      duration_days: durationDays,
      n_days: nDays,
      vmt_odo_total: vmt,
      q11_pred_total: predicted,
      q11_pred_incl: predictedInclusive,
      diff: vmt - predicted,
      ratio: safeRatio(vmt, predicted),
      diff_incl: vmt - predictedInclusive,
      ratio_incl: safeRatio(vmt, predictedInclusive),
      agreement_mean: (vmt + predicted) / 2,
      odo_daily_rate: vmt / durationDays,
      pred_daily_rate: nDays > 0 ? predicted / nDays : Number.NaN,
      requires_wrap: requiresWrap,
      entirely_beyond_day6: entirelyBeyond,
      tz_flag: surveyRecord.tzFlag,
      is_trip_participant: userId === tripUserId,
      raw_vmt_odo: rawVmt,
    });
    covariates.set(userId, {
      q6Vehicles: surveyRecord.q6Vehicles,
      q8Drivers: surveyRecord.q8Drivers,
      q10Difficulty: surveyRecord.q10Difficulty,
      q12Confidence: surveyRecord.q12Confidence,
      birthYear: surveyRecord.birthYear,
      gender: surveyRecord.gender,
      income: surveyRecord.income,
      education: surveyRecord.education,
    });

    for (let index = 0; index < userPosts.length - 1; index += 1) {
      const intervalStart = userPosts[index];
      const intervalEnd = userPosts[index + 1];
      if (intervalStart.instrument !== intervalEnd.instrument) continue;
      const firstDay = dayIndices[index];
      const secondDay = dayIndices[index + 1];
      const duration = intervalEnd.createdAt.diff(
        intervalStart.createdAt,
        "days",
      ).days;
      if (duration <= 0)
        throw new AnalysisError("An interval duration is not positive");
      const intervalVmt = intervalEnd.reading - intervalStart.reading;
      const intervalRawVmt = intervalEnd.rawReading - intervalStart.rawReading;
      if (intervalVmt < 0)
        throw new AnalysisError("An interval has negative odometer VMT");
      const intervalPrediction =
        secondDay > firstDay
          ? prediction(surveyRecord.q11, firstDay + 1, secondDay)
          : 0;
      const intervalPredictionInclusive = prediction(
        surveyRecord.q11,
        firstDay,
        secondDay,
      );
      const intervalDays = secondDay - firstDay;
      intervals.push({
        user_id: userId,
        interval_index: index + 1,
        instrument: intervalStart.instrument,
        start_day_index: firstDay,
        end_day_index: secondDay,
        duration_days: duration,
        n_days: intervalDays,
        vmt_odo: intervalVmt,
        q11_pred: intervalPrediction,
        q11_pred_incl: intervalPredictionInclusive,
        diff: intervalVmt - intervalPrediction,
        ratio: safeRatio(intervalVmt, intervalPrediction),
        diff_incl: intervalVmt - intervalPredictionInclusive,
        ratio_incl: safeRatio(intervalVmt, intervalPredictionInclusive),
        agreement_mean: (intervalVmt + intervalPrediction) / 2,
        odo_daily_rate: intervalVmt / duration,
        pred_daily_rate:
          intervalDays > 0 ? intervalPrediction / intervalDays : Number.NaN,
        requires_wrap: requiresWrap,
        entirely_beyond_day6: entirelyBeyond,
        tz_flag: surveyRecord.tzFlag,
        is_trip_participant: userId === tripUserId,
        raw_vmt_odo: intervalRawVmt,
      });
    }
  }

  log.section("comparison construction");
  log.check("per-participant rows", participants.length, 55);
  log.check("valid per-interval rows", intervals.length, 106);
  log.check(
    "zero-VMT intervals",
    intervals.filter((row) => row.vmt_odo === 0).length,
    4,
  );
  log.check(
    "zero-prediction intervals",
    intervals.filter((row) => row.q11_pred === 0).length,
    15,
  );
  const inclusiveDays = participants.reduce(
    (sum, row) => sum + row.end_day_index - row.start_day_index + 1,
    0,
  );
  const beyondDay6 = participants.reduce(
    (sum, row) =>
      sum +
      Math.max(0, row.end_day_index - Math.max(row.start_day_index, 7) + 1),
    0,
  );
  log.check("inclusive observation-days", inclusiveDays, 311);
  log.check("inclusive observation-days beyond Day 6", beyondDay6, 58);
  log.check(
    "participants requiring weekday wrap",
    participants.filter((row) => row.requires_wrap).length,
    18,
  );
  log.check(
    "participants not requiring weekday wrap",
    participants.filter((row) => !row.requires_wrap).length,
    37,
  );
  log.check(
    "participants entirely beyond Day 6",
    participants.filter((row) => row.entirely_beyond_day6).length,
    3,
  );
  log.info(
    `primary exclusive prediction-days=${participants.reduce((sum, row) => sum + row.n_days, 0)}; ` +
      "inclusive burden count is used for the 311-day specification check",
  );
  if (Math.min(...firstUploadLags) < 0) {
    throw new AnalysisError("A participant's first upload precedes the survey");
  }
  const [p25, p75] = tukeyHinges(firstUploadLags);
  log.check(
    "first-upload lag summary (days)",
    {
      median: round(median(firstUploadLags), 2),
      p25: round(p25, 2),
      p75: round(p75, 2),
      maximum: round(Math.max(...firstUploadLags), 2),
    },
    { median: 0.8, p25: 0.08, p75: 2.34, maximum: 10.73 },
  );
  log.info("first-upload lag quartiles use Tukey hinges");
  return { participants, intervals, covariates };
}

function round(value: number, places: number): number {
  const multiplier = 10 ** places;
  return Math.round((value + Number.EPSILON) * multiplier) / multiplier;
}

function isRoundedMultiple(value: number, divisor: number): boolean {
  if (value === 0) return false;
  const quotient = value / divisor;
  return Math.abs(quotient - Math.round(quotient)) < 1e-10;
}

function buildRoundingOutput(
  survey: readonly PreparedSurveyRecord[],
  log: RunLog,
): OutputRow[] {
  const q9 = survey.map((record) => record.q9);
  const q11Totals = survey.map((record) =>
    record.q11.reduce((sum, value) => sum + value, 0),
  );
  const q11Daily = survey.flatMap((record) => record.q11);
  const rows: OutputRow[] = [];
  const add = (
    section: string,
    variable: string,
    metric: string,
    values: Partial<OutputRow> = {},
  ): void => {
    rows.push({
      section,
      variable,
      metric,
      rank: null,
      value: null,
      count: null,
      n: null,
      percentage: null,
      ...values,
    });
  };
  const variables = new Map<string, number[]>([
    ["q9_total", q9],
    ["q11_total", q11Totals],
    ["q11_daily", q11Daily],
  ]);
  const expected = new Map<string, Map<number, number>>([
    [
      "q9_total",
      new Map([
        [5, 89.2],
        [10, 78.4],
        [25, 54],
        [50, 48.9],
        [100, 27.3],
      ]),
    ],
    [
      "q11_total",
      new Map([
        [5, 58.3],
        [10, 41.7],
        [25, 12.9],
        [50, 10.8],
        [100, 5],
      ]),
    ],
    [
      "q11_daily",
      new Map([
        [5, 57.7],
        [10, 41],
        [25, 8.5],
        [50, 6.6],
      ]),
    ],
  ]);

  log.section("survey rounding");
  log.check("rounding-analysis respondents", survey.length, 139);
  log.info(
    "rounding convention: zero is tabulated separately and is not counted as a " +
      "rounded multiple; percentages retain all observations in the denominator",
  );
  for (const [variable, values] of variables) {
    for (const divisor of [5, 10, 25, 50, 100]) {
      const count = values.filter((value) =>
        isRoundedMultiple(value, divisor),
      ).length;
      const percentage = round((count / values.length) * 100, 1);
      add("multiples", variable, `multiple_of_${divisor}`, {
        count,
        n: values.length,
        percentage,
      });
      const expectedPercentage = expected.get(variable)?.get(divisor);
      if (expectedPercentage !== undefined) {
        log.check(
          `${variable} percentage multiple of ${divisor}`,
          percentage,
          expectedPercentage,
        );
      }
    }
    const frequencies = [...countBy(values)].sort(
      ([leftValue, leftCount], [rightValue, rightCount]) =>
        rightCount - leftCount || leftValue - rightValue,
    );
    frequencies.slice(0, 20).forEach(([value, count], index) => {
      add("most_frequent", variable, "value_frequency", {
        rank: index + 1,
        value,
        count,
        n: values.length,
        percentage: round((count / values.length) * 100, 1),
      });
    });
  }

  const zeroCount = q11Daily.filter((value) => value === 0).length;
  const zeroPercentage = round((zeroCount / q11Daily.length) * 100, 1);
  log.check("zero q11_daily values", zeroCount, 212);
  log.check("zero q11_daily percentage", zeroPercentage, 21.8);
  add("zeros", "q11_daily", "zero", {
    count: zeroCount,
    n: q11Daily.length,
    percentage: zeroPercentage,
  });

  const differences = q9.map((value, index) => value - q11Totals[index]);
  for (const [metric, predicate] of [
    ["equal", (value: number) => value === 0],
    ["q9_greater", (value: number) => value > 0],
    ["q9_less", (value: number) => value < 0],
  ] as const) {
    const count = differences.filter(predicate).length;
    add("within_respondent", "q9_total_vs_q11_total", metric, {
      count,
      n: q9.length,
      percentage: round((count / q9.length) * 100, 1),
    });
  }
  const summaryValues = new Map<string, number>([
    ["mean_q9_total", mean(q9)],
    ["mean_q11_total", mean(q11Totals)],
    ["mean_q9_minus_q11", mean(differences)],
    ["median_q9_minus_q11", median(differences)],
    ["pearson_correlation", pearson(q9, q11Totals)],
    ["spearman_correlation", spearman(q9, q11Totals)],
  ]);
  for (const [metric, value] of summaryValues) {
    add("within_respondent", "q9_total_vs_q11_total", metric, {
      n: q9.length,
      value,
    });
  }
  return rows;
}

interface SummarySource {
  userId: string;
  vmt: number;
  predicted: number;
}

function summaryRow(
  source: readonly SummarySource[],
  condition: string,
  unit: "participant" | "interval",
): OutputRow {
  const vmt = source.map((row) => row.vmt);
  const predicted = source.map((row) => row.predicted);
  const differences = vmt.map((value, index) => value - predicted[index]);
  const ratioRows = source.filter((row) => row.predicted !== 0);
  const ratios = ratioRows.map((row) => row.vmt / row.predicted);
  const vmtTotal = source.reduce((sum, row) => sum + row.vmt, 0);
  const predictionTotal = source.reduce((sum, row) => sum + row.predicted, 0);
  return {
    condition,
    unit,
    n_observations: source.length,
    n_participants: new Set(source.map((row) => row.userId)).size,
    n_ratio: ratioRows.length,
    mean_vmt_odo: mean(vmt),
    median_vmt_odo: median(vmt),
    mean_q11_pred: mean(predicted),
    median_q11_pred: median(predicted),
    mean_diff: mean(differences),
    median_diff: median(differences),
    mean_ratio: mean(ratios),
    median_ratio: median(ratios),
    ratio_of_sums:
      predictionTotal === 0 ? Number.NaN : vmtTotal / predictionTotal,
    mae: mean(differences.map(Math.abs)),
    rmse: Math.sqrt(mean(differences.map((value) => value ** 2))),
    pearson: pearson(vmt, predicted),
    spearman: spearman(vmt, predicted),
  };
}

export function summarizeForTest(source: readonly SummarySource[]): OutputRow {
  return summaryRow(source, "test", "interval");
}

function participantSummarySource(
  rows: readonly ParticipantRow[],
  inclusive = false,
  raw = false,
): SummarySource[] {
  return rows.map((row) => ({
    userId: row.user_id,
    vmt: raw ? row.raw_vmt_odo : row.vmt_odo_total,
    predicted: inclusive ? row.q11_pred_incl : row.q11_pred_total,
  }));
}

function intervalSummarySource(
  rows: readonly IntervalRow[],
  inclusive = false,
  raw = false,
): SummarySource[] {
  return rows.map((row) => ({
    userId: row.user_id,
    vmt: raw ? row.raw_vmt_odo : row.vmt_odo,
    predicted: inclusive ? row.q11_pred_incl : row.q11_pred,
  }));
}

function formatLogNumber(value: OutputValue): string {
  if (typeof value !== "number") return String(value);
  if (!Number.isFinite(value)) return "undefined";
  return Number(value.toPrecision(6)).toString();
}

function buildSensitivityOutput(
  participants: readonly ParticipantRow[],
  intervals: readonly IntervalRow[],
  log: RunLog,
): OutputRow[] {
  const scenarios: {
    condition: string;
    participantFilter: (row: ParticipantRow) => boolean;
    intervalFilter: (row: IntervalRow) => boolean;
    inclusive: boolean;
  }[] = [
    {
      condition: "primary",
      participantFilter: () => true,
      intervalFilter: () => true,
      inclusive: false,
    },
    {
      condition: "exclude_wrap_beyond_day6",
      participantFilter: (row) => !row.requires_wrap,
      intervalFilter: (row) => !row.requires_wrap,
      inclusive: false,
    },
    {
      condition: "exclude_entirely_beyond_day6",
      participantFilter: (row) => !row.entirely_beyond_day6,
      intervalFilter: (row) => !row.entirely_beyond_day6,
      inclusive: false,
    },
    {
      condition: "include_start_day",
      participantFilter: () => true,
      intervalFilter: () => true,
      inclusive: true,
    },
    {
      condition: "exclude_trip_instrument",
      participantFilter: (row) => !row.is_trip_participant,
      intervalFilter: (row) => !row.is_trip_participant,
      inclusive: false,
    },
    {
      condition: "exclude_non_pacific",
      participantFilter: (row) => row.tz_flag !== "non_pacific",
      intervalFilter: (row) => row.tz_flag !== "non_pacific",
      inclusive: false,
    },
  ];
  const rows: OutputRow[] = [];
  for (const scenario of scenarios) {
    const selectedParticipants = participants.filter(
      scenario.participantFilter,
    );
    const selectedIntervals = intervals.filter(scenario.intervalFilter);
    rows.push(
      summaryRow(
        participantSummarySource(selectedParticipants, scenario.inclusive),
        scenario.condition,
        "participant",
      ),
      summaryRow(
        intervalSummarySource(selectedIntervals, scenario.inclusive),
        scenario.condition,
        "interval",
      ),
    );
  }

  log.section("ratio exclusions");
  const zeroPredictionIntervals = intervals.filter(
    (candidate) => candidate.q11_pred === 0,
  );
  const zeroPredictionCounts = {
    all_days_predicted_zero: zeroPredictionIntervals.filter(
      (row) => row.n_days > 0,
    ).length,
    same_calendar_day_n_days_zero: zeroPredictionIntervals.filter(
      (row) => row.n_days === 0,
    ).length,
  };
  log.check("zero-prediction interval flags", zeroPredictionCounts, {
    all_days_predicted_zero: 13,
    same_calendar_day_n_days_zero: 2,
  });
  for (const row of zeroPredictionIntervals) {
    const zeroPredictionFlag =
      row.n_days === 0
        ? "same_calendar_day_n_days_zero"
        : "all_days_predicted_zero";
    log.info(
      `RATIO_EXCLUDED unit=interval user_id=${row.user_id} ` +
        `interval_index=${row.interval_index} vmt_odo=${row.vmt_odo} ` +
        `n_days=${row.n_days} zero_prediction_flag=${zeroPredictionFlag}`,
    );
  }
  log.check(
    "interval ratios retained",
    intervals.filter((row) => row.q11_pred !== 0).length,
    91,
  );
  const zeroParticipants = participants.filter(
    (row) => row.q11_pred_total === 0,
  );
  log.info(`participant ratios excluded=${zeroParticipants.length}`);
  for (const row of zeroParticipants) {
    log.info(
      `RATIO_EXCLUDED unit=participant user_id=${row.user_id} vmt_odo=${row.vmt_odo_total}`,
    );
  }

  log.section("sensitivity analyses");
  for (const row of rows) {
    log.info(
      `SENSITIVITY condition=${row.condition} unit=${row.unit} ` +
        `n=${row.n_observations} n_ratio=${row.n_ratio} ` +
        `mean_diff=${formatLogNumber(row.mean_diff)} ` +
        `mean_ratio=${formatLogNumber(row.mean_ratio)} ` +
        `pearson=${formatLogNumber(row.pearson)} ` +
        `spearman=${formatLogNumber(row.spearman)}`,
    );
  }
  for (const [unit, corrected, uncorrected] of [
    [
      "participant",
      summaryRow(
        participantSummarySource(participants),
        "with_required_correction",
        "participant",
      ),
      summaryRow(
        participantSummarySource(participants, false, true),
        "without_required_correction",
        "participant",
      ),
    ],
    [
      "interval",
      summaryRow(
        intervalSummarySource(intervals),
        "with_required_correction",
        "interval",
      ),
      summaryRow(
        intervalSummarySource(intervals, false, true),
        "without_required_correction",
        "interval",
      ),
    ],
  ] as const) {
    for (const summary of [corrected, uncorrected]) {
      const metrics = Object.entries(summary)
        .filter(([key]) => !["condition", "unit"].includes(key))
        .map(([key, value]) => `${key}=${formatLogNumber(value)}`)
        .join(" ");
      log.info(
        `CORRECTION_SENSITIVITY unit=${unit} condition=${summary.condition} ${metrics}`,
      );
    }
  }
  return rows;
}

interface ModelSource {
  userId: string;
  vmt: number;
  predicted: number;
  covariates: Covariates;
}

interface ModelDesign {
  rows: ModelSource[];
  terms: string[];
  matrix: number[][];
  formula: string;
}

function buildModelDesign(
  source: readonly ModelSource[],
  adjusted: boolean,
  singleVehicle: boolean,
): ModelDesign {
  if (!adjusted) {
    return {
      rows: [...source],
      terms: ["Intercept", "q11_pred"],
      matrix: source.map((row) => [1, row.predicted]),
      formula: "vmt_odo ~ q11_pred",
    };
  }
  const numeric: [keyof Covariates, string][] = [
    ...(singleVehicle
      ? []
      : ([["q6Vehicles", "q6_vehicles"]] as [keyof Covariates, string][])),
    ["q8Drivers", "q8_drivers"],
    ["q10Difficulty", "q10_difficulty"],
    ["q12Confidence", "q12_confidence"],
    ["birthYear", "birth_year"],
  ];
  const categorical: [keyof Covariates, string][] = [
    ["gender", "gender"],
    ["income", "income"],
    ["education", "education"],
  ];
  const complete = source.filter((row) =>
    [...numeric, ...categorical].every(([key]) => row.covariates[key] !== null),
  );
  const levels = new Map<keyof Covariates, string[]>();
  for (const [key] of categorical) {
    levels.set(
      key,
      [...new Set(complete.map((row) => String(row.covariates[key])))].sort(
        (left, right) => left.localeCompare(right),
      ),
    );
  }
  const terms = ["Intercept", "q11_pred", ...numeric.map(([, name]) => name)];
  for (const [key, name] of categorical) {
    for (const level of levels.get(key)!.slice(1)) {
      terms.push(`C(${name})[T.${level}]`);
    }
  }
  const matrix = complete.map((row) => {
    const values = [
      1,
      row.predicted,
      ...numeric.map(([key]) => Number(row.covariates[key])),
    ];
    for (const [key] of categorical) {
      const value = String(row.covariates[key]);
      for (const level of levels.get(key)!.slice(1)) {
        values.push(value === level ? 1 : 0);
      }
    }
    return values;
  });
  const formulaTerms = [
    "q11_pred",
    ...numeric.map(([, name]) => name),
    ...categorical.map(([, name]) => `C(${name})`),
  ];
  return {
    rows: complete,
    terms,
    matrix,
    formula: `vmt_odo ~ ${formulaTerms.join(" + ")}`,
  };
}

function fitModel(
  source: readonly ModelSource[],
  unit: "participant" | "interval",
  sample: "all" | "single_vehicle",
  modelName: "unadjusted" | "adjusted",
): OutputRow[] {
  const design = buildModelDesign(
    source,
    modelName === "adjusted",
    sample === "single_vehicle",
  );
  if (design.rows.length === 0) {
    throw new AnalysisError(
      `${unit}/${sample}/${modelName} regression has no rows`,
    );
  }
  let fitted: ReturnType<typeof fitOls>;
  try {
    fitted = fitOls(
      design.matrix,
      design.rows.map((row) => row.vmt),
      unit === "interval" ? design.rows.map((row) => row.userId) : undefined,
    );
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "unknown numerical error";
    throw new AnalysisError(
      `Cannot fit ${unit}/${sample}/${modelName} regression: ${detail}`,
      { cause: error },
    );
  }
  return fitted.coefficients.map((coefficient, index) => ({
    unit,
    sample,
    model: modelName,
    term: design.terms[index],
    estimate: coefficient.estimate,
    std_error: coefficient.stdError,
    ci_low: coefficient.ciLow,
    ci_high: coefficient.ciHigh,
    p_value: coefficient.pValue,
    n_observations: fitted.n,
    n_participants: new Set(design.rows.map((row) => row.userId)).size,
    r_squared: fitted.rSquared,
    covariance: fitted.covariance,
    formula: design.formula,
  }));
}

function buildCovariateOutput(
  participants: readonly ParticipantRow[],
  intervals: readonly IntervalRow[],
  covariates: ReadonlyMap<string, Covariates>,
  log: RunLog,
): OutputRow[] {
  const sources: ["participant" | "interval", ModelSource[]][] = [
    [
      "participant",
      participants.map((row) => ({
        userId: row.user_id,
        vmt: row.vmt_odo_total,
        predicted: row.q11_pred_total,
        covariates: covariates.get(row.user_id)!,
      })),
    ],
    [
      "interval",
      intervals.map((row) => ({
        userId: row.user_id,
        vmt: row.vmt_odo,
        predicted: row.q11_pred,
        covariates: covariates.get(row.user_id)!,
      })),
    ],
  ];
  const results: OutputRow[] = [];
  for (const [unit, source] of sources) {
    for (const sample of ["all", "single_vehicle"] as const) {
      const selected =
        sample === "all"
          ? source
          : source.filter((row) => row.covariates.q6Vehicles === 1);
      for (const modelName of ["unadjusted", "adjusted"] as const) {
        results.push(...fitModel(selected, unit, sample, modelName));
      }
    }
  }
  log.section("covariate models");
  log.info(
    "model estimand: OLS vmt_odo on q11_pred; adjusted models add the " +
      "prespecified covariates; categorical covariates use treatment coding",
  );
  log.info(
    "participant models use OLS standard errors; interval models use standard " +
      "errors clustered by participant; missing covariates are handled by complete case",
  );
  const modelGroups = new Map<string, OutputRow>();
  for (const row of results) {
    const key = `${row.unit}/${row.sample}/${row.model}`;
    if (!modelGroups.has(key)) modelGroups.set(key, row);
  }
  for (const key of [...modelGroups.keys()].sort()) {
    const row = modelGroups.get(key)!;
    log.info(
      `MODEL unit=${row.unit} sample=${row.sample} model=${row.model} ` +
        `n=${row.n_observations} participants=${row.n_participants} ` +
        `covariance=${row.covariance}`,
    );
  }
  return results;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function svgDocument(
  xValues: readonly number[],
  yValues: readonly number[],
  options: {
    title: string;
    xLabel: string;
    yLabel: string;
    identity?: boolean;
    horizontalLines?: readonly { value: number; dashed: boolean }[];
  },
): string {
  const width = 640;
  const height = 520;
  const margin = { top: 50, right: 24, bottom: 70, left: 82 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  let xMinimum = options.identity ? 0 : Math.min(...xValues);
  const identityMaximum = Math.max(...xValues, ...yValues, 1);
  let xMaximum = options.identity ? identityMaximum : Math.max(...xValues);
  let yMinimum = options.identity ? 0 : Math.min(...yValues);
  let yMaximum = options.identity ? identityMaximum : Math.max(...yValues);
  for (const line of options.horizontalLines ?? []) {
    yMinimum = Math.min(yMinimum, line.value);
    yMaximum = Math.max(yMaximum, line.value);
  }
  if (xMinimum === xMaximum) xMaximum = xMinimum + 1;
  if (yMinimum === yMaximum) yMaximum = yMinimum + 1;
  const xPadding = options.identity ? 0 : (xMaximum - xMinimum) * 0.04;
  const yPadding = options.identity ? 0 : (yMaximum - yMinimum) * 0.08;
  xMinimum -= xPadding;
  xMaximum += xPadding;
  yMinimum -= yPadding;
  yMaximum += yPadding;
  const xScale = (value: number): number =>
    margin.left + ((value - xMinimum) / (xMaximum - xMinimum)) * plotWidth;
  const yScale = (value: number): number =>
    margin.top +
    plotHeight -
    ((value - yMinimum) / (yMaximum - yMinimum)) * plotHeight;

  const marks = xValues
    .map(
      (value, index) =>
        `<circle cx="${xScale(value).toFixed(2)}" cy="${yScale(yValues[index]).toFixed(2)}" ` +
        'r="3.5" fill="#155e75" fill-opacity="0.72"/>',
    )
    .join("");
  const identity = options.identity
    ? `<line x1="${xScale(0)}" y1="${yScale(0)}" x2="${xScale(xMaximum)}" ` +
      `y2="${yScale(xMaximum)}" stroke="#9f1239" stroke-width="1.3" stroke-dasharray="6 5"/>`
    : "";
  const horizontal = (options.horizontalLines ?? [])
    .map(
      (line) =>
        `<line x1="${margin.left}" y1="${yScale(line.value)}" ` +
        `x2="${margin.left + plotWidth}" y2="${yScale(line.value)}" ` +
        `stroke="${line.dashed ? "#9f1239" : "#171717"}" stroke-width="1.2" ` +
        `${line.dashed ? 'stroke-dasharray="6 5"' : ""}/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="white"/>
  <text x="${width / 2}" y="28" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#171717">${escapeXml(options.title)}</text>
  <rect x="${margin.left}" y="${margin.top}" width="${plotWidth}" height="${plotHeight}" fill="none" stroke="#a3a3a3"/>
  ${identity}${horizontal}${marks}
  <text x="${margin.left + plotWidth / 2}" y="${height - 22}" text-anchor="middle" font-family="sans-serif" font-size="14">${escapeXml(options.xLabel)}</text>
  <text x="22" y="${margin.top + plotHeight / 2}" text-anchor="middle" font-family="sans-serif" font-size="14" transform="rotate(-90 22 ${margin.top + plotHeight / 2})">${escapeXml(options.yLabel)}</text>
</svg>
`;
}

function writeComparisonPlot(
  destination: string,
  predicted: readonly number[],
  observed: readonly number[],
  unit: string,
): void {
  fs.writeFileSync(
    destination,
    svgDocument(predicted, observed, {
      title: `${unit} window totals`,
      xLabel: "Q11 predicted VMT (miles)",
      yLabel: "Odometer-derived VMT (miles)",
      identity: true,
    }),
    "utf8",
  );
}

function writeBlandAltmanPlot(
  destination: string,
  predicted: readonly number[],
  observed: readonly number[],
  unit: string,
): void {
  const means = observed.map((value, index) => (value + predicted[index]) / 2);
  const differences = observed.map((value, index) => value - predicted[index]);
  const differenceMean = mean(differences);
  const differenceSd = sampleStandardDeviation(differences);
  fs.writeFileSync(
    destination,
    svgDocument(means, differences, {
      title: `${unit} agreement`,
      xLabel: "Mean of odometer and Q11 VMT (miles)",
      yLabel: "Odometer minus Q11 VMT (miles)",
      horizontalLines: [
        { value: differenceMean, dashed: false },
        { value: differenceMean + 1.96 * differenceSd, dashed: true },
        { value: differenceMean - 1.96 * differenceSd, dashed: true },
      ],
    }),
    "utf8",
  );
}

function formatCsvValue(value: OutputValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    return Number(value.toPrecision(10)).toString();
  }
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function writeCsv(
  destination: string,
  rows: readonly OutputRow[],
  columns?: readonly string[],
): void {
  const headers = columns ?? (rows.length > 0 ? Object.keys(rows[0]) : []);
  const lines = [
    headers.map((header) => formatCsvValue(header)).join(","),
    ...rows.map((row) =>
      headers.map((header) => formatCsvValue(row[header])).join(","),
    ),
  ];
  fs.writeFileSync(destination, `${lines.join("\n")}\n`, "utf8");
}

function collectJsonKeys(
  value: unknown,
  keys = new Set<string>(),
): Set<string> {
  if (Array.isArray(value)) {
    for (const child of value) collectJsonKeys(child, keys);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(
      value as Record<string, unknown>,
    )) {
      keys.add(key);
      collectJsonKeys(child, keys);
    }
  }
  return keys;
}

function verifyPublicOutputs(
  outputDirectory: string,
  encryptedEmails: Iterable<string>,
): void {
  const forbiddenColumns = new Set([
    "IPAddress",
    "RecipientLastName",
    "RecipientFirstName",
    "RecipientEmail",
    "ExternalReference",
    "LocationLatitude",
    "LocationLongitude",
    "Q13_1",
  ]);
  const emailTokens = new Set(encryptedEmails);
  for (const name of fs.readdirSync(outputDirectory)) {
    const extension = path.extname(name).toLowerCase();
    if (![".csv", ".json", ".txt", ".svg"].includes(extension)) continue;
    const outputPath = path.join(outputDirectory, name);
    if (extension === ".json") {
      let keys: Set<string>;
      try {
        keys = readJsonObjectKeys(outputPath);
      } catch (error) {
        throw new AnalysisError(
          `Generated JSON cannot be scanned safely: ${name}`,
          {
            cause: error,
          },
        );
      }
      if ([...keys].some((key) => forbiddenColumns.has(key))) {
        throw new AnalysisError(`Forbidden source property found in ${name}`);
      }
    }
    const text = fs.readFileSync(outputPath, "utf8");
    if (extension === ".csv") {
      const headers = text.split(/\r?\n/, 1)[0].split(",");
      if (headers.some((header) => forbiddenColumns.has(header))) {
        throw new AnalysisError(`Forbidden source column found in ${name}`);
      }
    } else if (extension === ".json") {
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (error) {
        throw new AnalysisError(`Generated JSON is invalid: ${name}`, {
          cause: error,
        });
      }
      if (
        [...collectJsonKeys(value)].some((key) => forbiddenColumns.has(key))
      ) {
        throw new AnalysisError(`Forbidden source property found in ${name}`);
      }
    }
    if ([...emailTokens].some((token) => text.includes(token))) {
      throw new AnalysisError(`Encrypted email found in ${name}`);
    }
    if (/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(text)) {
      throw new AnalysisError(`Ciphertext-like value found in ${name}`);
    }
    if (text.includes("@")) {
      throw new AnalysisError(`Plaintext email found in ${name}`);
    }
    const ipv4Candidates =
      text.match(/(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)/g) ?? [];
    const ipv6Candidates = text.match(/[0-9A-Fa-f:]*:[0-9A-Fa-f:]+/g) ?? [];
    if (
      ipv4Candidates.some((candidate) => net.isIP(candidate) === 4) ||
      ipv6Candidates.some((candidate) => net.isIP(candidate) === 6)
    ) {
      throw new AnalysisError(`IP address found in ${name}`);
    }
  }
}

function logSurveyAudit(audit: SurveyAudit, log: RunLog): void {
  log.section("survey preprocessing and join");
  log.info(
    `survey source rows=${audit.sourceRows}; metadata rows skipped=${audit.metadataRows}`,
  );
  log.check("survey rows with non-empty Q13_1", audit.nonemptyEmailRows, 145);
  log.check("distinct survey email ciphertexts", audit.distinctEmails, 141);
  log.check(
    "duplicate response group sizes",
    audit.duplicateGroupSizes,
    [2, 2, 3],
  );
  log.check(
    "survey respondents after study-team exclusion",
    audit.respondentsAfterTeamExclusion,
    139,
  );
  log.check("User rows matched to survey", audit.matchedUsers, 79);
  log.check(
    "analysis participants matched to survey",
    audit.matchedAnalysisParticipants,
    55,
  );
  log.check(
    "negative lags under America/Denver before deduplication",
    audit.negativeLagsDenverBeforeDedup,
    4,
  );
  log.check(
    "negative lags under fixed UTC-7 before deduplication",
    audit.negativeLagsFixedUtc7BeforeDedup,
    13,
  );
  log.check(
    "negative lags under America/Los_Angeles before deduplication",
    audit.negativeLagsLosAngelesBeforeDedup,
    42,
  );
  log.check(
    "negative lags after first-response rule",
    audit.negativeLagsAfterDedup,
    0,
  );
  log.check(
    "non-Pacific analysis participants",
    audit.nonPacificAnalysisParticipants,
    3,
  );
  log.info(
    "PASS deidentification boundary: coordinate values were dropped before the " +
      "intermediate dataset was written; subsequent processing read only that dataset",
  );
}

const PARTICIPANT_COLUMNS = [
  "user_id",
  "instrument",
  "approved_post_count",
  "interval_count",
  "start_day_index",
  "end_day_index",
  "duration_days",
  "n_days",
  "vmt_odo_total",
  "q11_pred_total",
  "q11_pred_incl",
  "diff",
  "ratio",
  "diff_incl",
  "ratio_incl",
  "agreement_mean",
  "odo_daily_rate",
  "pred_daily_rate",
  "requires_wrap",
  "entirely_beyond_day6",
  "tz_flag",
] as const;
const INTERVAL_COLUMNS = [
  "user_id",
  "interval_index",
  "instrument",
  "start_day_index",
  "end_day_index",
  "duration_days",
  "n_days",
  "vmt_odo",
  "q11_pred",
  "q11_pred_incl",
  "diff",
  "ratio",
  "diff_incl",
  "ratio_incl",
  "agreement_mean",
  "odo_daily_rate",
  "pred_daily_rate",
  "requires_wrap",
  "entirely_beyond_day6",
  "tz_flag",
] as const;

function runPipeline(inputDirectory: string, outputDirectory: string): void {
  const timestamp = DateTime.utc().set({ millisecond: 0 });
  const log = new RunLog(timestamp);
  const inputPaths = {
    posts: path.join(inputDirectory, POSTS_FILENAME),
    users: path.join(inputDirectory, USERS_FILENAME),
    survey: path.join(inputDirectory, SURVEY_FILENAME),
  };
  const missing = Object.entries(inputPaths)
    .filter(([, value]) => !fs.existsSync(value))
    .map(([name]) => name);
  if (missing.length > 0) {
    throw new AnalysisError(
      `Missing required input file(s): ${missing.join(", ")}`,
    );
  }
  const users = loadUsers(inputPaths.users);
  log.section("inputs");
  log.check("User source rows", users.length, 79);
  const posts = loadAndPreparePosts(
    inputPaths.posts,
    new Set(users.map((user) => user.userId)),
    log,
  );
  const approvedCounts = countBy(
    posts
      .filter((post) => post.status === "approved")
      .map((post) => post.userId),
  );
  const analysisUserIds = new Set(
    [...approvedCounts]
      .filter(([, count]) => count >= 2)
      .map(([userId]) => userId),
  );
  const intermediatePath = path.join(
    outputDirectory,
    "survey_deidentified.json",
  );
  const surveyAudit = buildDeidentifiedSurvey(
    inputPaths.survey,
    intermediatePath,
    users,
    analysisUserIds,
  );
  logSurveyAudit(surveyAudit, log);

  // No raw survey object is passed to any analysis step after this boundary.
  const survey = loadDeidentifiedSurvey(intermediatePath);
  const rounding = buildRoundingOutput(survey, log);
  const { participants, intervals, covariates } = buildComparisonRows(
    posts,
    survey,
    log,
  );
  const sensitivity = buildSensitivityOutput(participants, intervals, log);
  const covariateResults = buildCovariateOutput(
    participants,
    intervals,
    covariates,
    log,
  );

  writeCsv(
    path.join(outputDirectory, "participants.csv"),
    participants,
    PARTICIPANT_COLUMNS,
  );
  writeCsv(
    path.join(outputDirectory, "intervals.csv"),
    intervals,
    INTERVAL_COLUMNS,
  );
  writeCsv(path.join(outputDirectory, "survey_rounding.csv"), rounding);
  writeCsv(path.join(outputDirectory, "sensitivity.csv"), sensitivity);
  writeCsv(path.join(outputDirectory, "covariates.csv"), covariateResults);
  writeComparisonPlot(
    path.join(outputDirectory, "participants_comparison.svg"),
    participants.map((row) => row.q11_pred_total),
    participants.map((row) => row.vmt_odo_total),
    "Participant",
  );
  writeBlandAltmanPlot(
    path.join(outputDirectory, "participants_bland_altman.svg"),
    participants.map((row) => row.q11_pred_total),
    participants.map((row) => row.vmt_odo_total),
    "Participant",
  );
  writeComparisonPlot(
    path.join(outputDirectory, "intervals_comparison.svg"),
    intervals.map((row) => row.q11_pred),
    intervals.map((row) => row.vmt_odo),
    "Interval",
  );
  writeBlandAltmanPlot(
    path.join(outputDirectory, "intervals_bland_altman.svg"),
    intervals.map((row) => row.q11_pred),
    intervals.map((row) => row.vmt_odo),
    "Interval",
  );
  log.section("outputs");
  log.info("participants.csv rows=55");
  log.info("intervals.csv rows=106");
  log.info(`survey_rounding.csv rows=${rounding.length}`);
  log.info(`sensitivity.csv rows=${sensitivity.length}`);
  log.info(`covariates.csv rows=${covariateResults.length}`);
  log.info(
    "comparison and Bland-Altman figures written for both aggregation units",
  );
  log.info("all expected-value checks passed");
  fs.writeFileSync(
    path.join(outputDirectory, "run_log.txt"),
    log.render(),
    "utf8",
  );
  fs.writeFileSync(
    path.join(outputDirectory, ".analysis-output"),
    "Generated by npm run analysis.\n",
    "ascii",
  );
  verifyPublicOutputs(
    outputDirectory,
    users.map((user) => user.encryptedEmail),
  );
}

function isWithin(candidate: string, parent: string): boolean {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function checkOutputTarget(outputDirectory: string): void {
  const backup = path.join(
    path.dirname(outputDirectory),
    `.${path.basename(outputDirectory)}.backup`,
  );
  if (fs.existsSync(backup)) {
    if (!fs.existsSync(path.join(backup, ".analysis-output"))) {
      throw new AnalysisError(
        `Refusing to use unmarked output backup: ${backup}`,
      );
    }
    if (fs.existsSync(outputDirectory)) {
      if (!fs.existsSync(path.join(outputDirectory, ".analysis-output"))) {
        throw new AnalysisError(
          "Marked output backup and unmarked output directory both exist; refusing to delete either",
        );
      }
      fs.rmSync(backup, { recursive: true });
    } else {
      fs.renameSync(backup, outputDirectory);
    }
  }
  if (
    fs.existsSync(outputDirectory) &&
    !fs.existsSync(path.join(outputDirectory, ".analysis-output"))
  ) {
    throw new AnalysisError(
      `Refusing to replace unmarked output directory: ${outputDirectory}`,
    );
  }
}

function publish(stage: string, outputDirectory: string): void {
  const backup = path.join(
    path.dirname(outputDirectory),
    `.${path.basename(outputDirectory)}.backup`,
  );
  if (fs.existsSync(backup))
    throw new AnalysisError(`Stale output backup exists: ${backup}`);
  if (fs.existsSync(outputDirectory)) fs.renameSync(outputDirectory, backup);
  try {
    fs.renameSync(stage, outputDirectory);
  } catch (error) {
    if (fs.existsSync(backup) && !fs.existsSync(outputDirectory)) {
      fs.renameSync(backup, outputDirectory);
    }
    throw error;
  }
  if (fs.existsSync(backup)) {
    try {
      fs.rmSync(backup, { recursive: true });
    } catch {
      // The new output is valid; the marked backup is safely recovered next run.
    }
  }
}

export function runAtomic(
  inputDirectory: string,
  outputDirectory: string,
): void {
  const resolvedInput = path.resolve(inputDirectory);
  const resolvedOutput = path.resolve(outputDirectory);
  if (!fs.statSync(resolvedInput, { throwIfNoEntry: false })?.isDirectory()) {
    throw new AnalysisError(`Input directory does not exist: ${resolvedInput}`);
  }
  const outputParent = path.dirname(resolvedOutput);
  if (!fs.statSync(outputParent, { throwIfNoEntry: false })?.isDirectory()) {
    throw new AnalysisError(`Output parent does not exist: ${outputParent}`);
  }
  if (
    isWithin(resolvedInput, resolvedOutput) ||
    isWithin(resolvedOutput, resolvedInput)
  ) {
    throw new AnalysisError("Input and output directories must not overlap");
  }
  checkOutputTarget(resolvedOutput);
  const temporaryRoot = fs.mkdtempSync(
    path.join(outputParent, ".vmt-analysis-"),
  );
  const stage = path.join(temporaryRoot, path.basename(resolvedOutput));
  fs.mkdirSync(stage);
  try {
    runPipeline(resolvedInput, stage);
    publish(stage, resolvedOutput);
  } finally {
    if (fs.existsSync(temporaryRoot)) {
      try {
        fs.rmSync(temporaryRoot, { recursive: true });
      } catch {
        // A cleanup failure must not alter or invalidate a published output.
      }
    }
  }
}

export const testInternals = {
  checkOutputTarget,
  parseSurveyDateTime,
  publish,
  surveyNumber,
  verifyPublicOutputs,
};
