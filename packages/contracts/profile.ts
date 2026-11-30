import { readFile } from "node:fs/promises";
import { fieldDelta, object, readJsonObject, responseFields } from "./http.ts";

export type Scalar = string | number | boolean | null;
export type ProfileStatus = "Break verified" | "No break" | "Inconclusive";
export type Target = { spec: string; request: string };
export type Check = { name: string; fields: string[]; equals: Scalar };
export type Profile = {
  name: string;
  operation: string;
  previous: Target;
  current: Target;
  checks: Check[];
};
export type DeclaredProfile = Omit<Profile, "previous" | "current">;

/** One declared check replayed against both provider sides. */
export type ProfileCheckResult = {
  name: string;
  previousField: string | null;
  currentField: string | null;
  before: boolean;
  after: boolean;
  confirmed: boolean;
};

/** The verdict a declared profile produced, with per-check evidence. */
export type ProfileReport = {
  name: string;
  operation: string;
  status: ProfileStatus;
  changes: { removed: string[]; added: string[] };
  checks: ProfileCheckResult[];
};

/** The value one declared check observed on each side. */
export type ProfileObservation = {
  name: string;
  previous: unknown;
  current: unknown;
};

/** A replayed profile with the payloads and values it actually observed. */
export type ProfileReplay = {
  report: ProfileReport;
  previous: Record<string, unknown>;
  current: Record<string, unknown>;
  observations: ProfileObservation[];
};

/** The schema diff a replay compares, reusable when specs are already read. */
export type ProfileComparison = {
  changes: { removed: string[]; added: string[] };
  signature: string;
};

function endpoint(value: unknown): URL {
  if (typeof value !== "string")
    throw new Error("Endpoint must be a URL string.");
  const url = new URL(value);
  const loopback = ["127.0.0.1", "::1", "[::1]", "localhost"].includes(
    url.hostname,
  );
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Use HTTPS, or loopback HTTP, without credentials, queries, or fragments.",
    );
  }
  return url;
}

function target(value: unknown, label: string): Target {
  const input = object(value);
  if (!input) throw new Error(`${label} must define spec and request URLs.`);
  const spec = endpoint(input.spec);
  const request = endpoint(input.request);
  if (spec.origin !== request.origin)
    throw new Error(`${label} URLs must share an origin.`);
  return { spec: spec.href, request: request.href };
}

/**
 * A repository declares what it reads in `redpoll.profile.json`: the operation
 * and the ordered field fallbacks with the value it expects. Those declarations
 * drive the verdict for a pull request review, so the watched repository — not
 * a Redpoll fixture — owns the assertion.
 */
export function parseDeclaredProfile(data: unknown): DeclaredProfile {
  const input = object(data);
  if (!input || typeof input.name !== "string" || !input.name.trim())
    throw new Error("Profile name is required.");
  if (typeof input.operation !== "string" || !input.operation.startsWith("/"))
    throw new Error(
      "Operation must be an OpenAPI path such as /shipments/{id}.",
    );
  if (
    !Array.isArray(input.checks) ||
    !input.checks.length ||
    input.checks.length > 20
  )
    throw new Error("Define between one and 20 checks.");
  const checks = input.checks.map((value, index) => {
    const check = object(value);
    if (
      !check ||
      typeof check.name !== "string" ||
      !check.name.trim() ||
      !Array.isArray(check.fields) ||
      !check.fields.length ||
      check.fields.length > 10 ||
      !check.fields.every(
        (field) => typeof field === "string" && field.length > 0,
      ) ||
      !("equals" in check) ||
      !(
        check.equals === null ||
        ["string", "number", "boolean"].includes(typeof check.equals)
      )
    ) {
      throw new Error(
        `Check ${index + 1} needs a name, ordered fields and a scalar equals value.`,
      );
    }
    return {
      name: check.name,
      fields: check.fields as string[],
      equals: check.equals as Scalar,
    };
  });
  if (new Set(checks.map(({ name }) => name)).size !== checks.length)
    throw new Error("Check names must be unique.");
  return { name: input.name, operation: input.operation, checks };
}

export async function loadProfile(path: string): Promise<Profile> {
  const data = object(JSON.parse(await readFile(path, "utf8")));
  if (!data) throw new Error("Profile must be a JSON object.");
  const declared = parseDeclaredProfile(data);
  return {
    ...declared,
    previous: target(data.previous, "Previous release"),
    current: target(data.current, "Current release"),
  };
}

/** Point a declared profile at the provider versions the runtime is replaying. */
export function profileTargets(
  base: string,
  scenario: string,
  sample = "shipments/demo",
): Pick<Profile, "previous" | "current"> {
  const spec = (version: string) => `${base}/${version}/openapi.json`;
  return {
    previous: {
      spec: spec("previous"),
      request: `${base}/previous/${sample}`,
    },
    current: {
      spec: spec(scenario),
      request: `${base}/${scenario}/${sample}`,
    },
  };
}

export async function compareProfile(
  profile: Profile,
  signal: AbortSignal,
): Promise<ProfileComparison> {
  const [oldSpec, newSpec] = await Promise.all([
    readJsonObject(profile.previous.spec, signal),
    readJsonObject(profile.current.spec, signal),
  ]);
  const oldFields = responseFields(oldSpec, profile.operation);
  const newFields = responseFields(newSpec, profile.operation);
  return {
    changes: fieldDelta(oldFields, newFields),
    signature: JSON.stringify([
      Object.keys(oldFields).sort(),
      Object.keys(newFields).sort(),
    ]),
  };
}

/**
 * Replay every declared check and keep the payloads that were actually read.
 *
 * Observations are returned separately from the report: CLI output and GitHub
 * comments consume the report, while the run console and PR evidence need the
 * values the provider returned rather than the names of the fields it read.
 */
export async function replayProfile(
  profile: Profile,
  signal: AbortSignal,
  comparison?: ProfileComparison,
): Promise<ProfileReplay> {
  const [{ changes }, previous, current] = await Promise.all([
    comparison ?? compareProfile(profile, signal),
    readJsonObject(profile.previous.request, signal),
    readJsonObject(profile.current.request, signal),
  ]);
  const played = profile.checks.map(({ name, fields, equals }) => {
    const previousField = fields.find((field) =>
      Object.hasOwn(previous, field),
    );
    const currentField = fields.find((field) => Object.hasOwn(current, field));
    const before =
      previousField !== undefined && previous[previousField] === equals;
    const after =
      currentField !== undefined && current[currentField] === equals;
    const confirmed =
      before &&
      !after &&
      previousField !== undefined &&
      changes.removed.includes(previousField) &&
      !Object.hasOwn(current, previousField);
    return {
      check: {
        name,
        previousField: previousField ?? null,
        currentField: currentField ?? null,
        before,
        after,
        confirmed,
      },
      observation: {
        name,
        previous: previousField === undefined ? null : previous[previousField],
        current: currentField === undefined ? null : current[currentField],
      },
    };
  });
  const checks = played.map(({ check }) => check);
  const status = checks.some(({ confirmed }) => confirmed)
    ? "Break verified"
    : checks.every(({ before, after }) => before && after)
      ? "No break"
      : "Inconclusive";
  return {
    report: {
      name: profile.name,
      operation: profile.operation,
      status,
      changes,
      checks,
    },
    previous,
    current,
    observations: played.map(({ observation }) => observation),
  };
}

export async function checkProfile(
  profile: Profile,
  signal: AbortSignal,
  comparison?: ProfileComparison,
): Promise<ProfileReport> {
  return (await replayProfile(profile, signal, comparison)).report;
}
