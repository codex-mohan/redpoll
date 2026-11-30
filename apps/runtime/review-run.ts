import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type OperationDefinition,
  operations,
  type ProviderId,
} from "../../fixtures/catalog.ts";
import { type ProviderResolver, versionFor } from "../../fixtures/resolver.ts";
import type { Scenario } from "../../fixtures/scenarios.ts";
import { verifyCorrection } from "../../packages/contracts/correction.ts";
import { fieldDelta, responseFields } from "../../packages/contracts/http.ts";
import {
  type DeclaredProfile,
  type ProfileComparison,
  type ProfileObservation,
  type ProfileReport,
  replayProfile,
} from "../../packages/contracts/profile.ts";
import type { CorrectionEvidence, FixEvidence, Run } from "./replay.ts";

export type ReviewReplayResult = {
  run: Run;
  report: ProfileReport;
};

function specEvidence(read: {
  hash: string;
  source: "fixture" | "snapshot";
  snapshot?: string;
  fetchedAt: string;
}): NonNullable<Run["specs"]>["previous"] {
  return {
    hash: read.hash,
    source: read.source,
    snapshot: read.snapshot,
    fetchedAt: read.fetchedAt,
  };
}

function payloadRef(payload: Record<string, unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex")
    .slice(0, 16);
}

function lineOf(source: string, expression: string): number {
  return (
    source
      .split(/\r?\n/)
      .findIndex((line) => line.includes(`=> ${expression},`)) + 1
  );
}

/**
 * Replay a watched repository's declared checks through the same provider
 * resolver the sandbox uses.
 *
 * The resolver owns the spec URLs: a pinned snapshot has to answer the exact
 * provider, operation, scenario and side it was registered for, not whichever
 * release happened to run first. The payloads keep coming from the provider
 * itself, and the observed values plus the corrected-consumer verdict are
 * recorded as evidence on the run rather than inferred from field names.
 */
export async function replayReview(options: {
  id: string;
  repo: string;
  declared: DeclaredProfile;
  scenario: Scenario;
  resolver: ProviderResolver;
  signal: AbortSignal;
  at?: string;
}): Promise<ReviewReplayResult> {
  const { id, repo, declared, scenario, resolver, signal } = options;
  const definition: OperationDefinition | undefined = Object.values(
    operations,
  ).find((entry) => entry.operation === declared.operation);
  if (!definition) throw new Error(`No sandbox serves ${declared.operation}.`);
  const provider: ProviderId = definition.provider;
  const resolved = resolver.resolve(provider, scenario, definition.key);
  const [previousSpec, currentSpec] = await Promise.all([
    resolver.readSpec(provider, "previous", scenario, signal, definition.key),
    resolver.readSpec(provider, "current", scenario, signal, definition.key),
  ]);
  const previousFields = responseFields(
    previousSpec.spec,
    definition.operation,
  );
  const currentFields = responseFields(currentSpec.spec, definition.operation);
  const comparison: ProfileComparison = {
    changes: fieldDelta(previousFields, currentFields),
    signature: JSON.stringify([
      Object.keys(previousFields).sort(),
      Object.keys(currentFields).sort(),
    ]),
  };
  const { report, previous, current, observations } = await replayProfile(
    {
      ...declared,
      previous: {
        spec: resolved.previous.spec,
        request: resolved.previous.payload,
      },
      current: {
        spec: resolved.current.spec,
        request: resolved.current.payload,
      },
    },
    signal,
    comparison,
  );
  const at = options.at ?? new Date().toISOString();
  const corrected = definition.corrected;
  const correctedSource = readFileSync(definition.correctedSource, "utf8");
  const fixRevision = createHash("sha256")
    .update(correctedSource)
    .digest("hex");
  const legacyCheck =
    report.checks.find(
      ({ previousField }) => previousField === definition.removedField,
    ) ?? report.checks[0];
  const previousActual = Object.hasOwn(previous, definition.removedField)
    ? previous[definition.removedField]
    : null;
  const currentActual = Object.hasOwn(current, definition.removedField)
    ? current[definition.removedField]
    : null;
  const correctedBefore = corrected.read(previous) ?? null;
  const correctedAfter = corrected.read(current) ?? null;
  const previousEvidence: CorrectionEvidence = {
    field: definition.removedField,
    expected: definition.expected,
    actual: previousActual,
    passed: legacyCheck.before,
    payloadRef: payloadRef(previous),
    at,
  };
  const brokenCurrent: CorrectionEvidence = {
    field: definition.removedField,
    expected: definition.expected,
    actual: currentActual,
    passed: legacyCheck.after,
    payloadRef: payloadRef(current),
    at,
  };
  const fixedCurrent: CorrectionEvidence = {
    field: corrected.field,
    expected: corrected.expected,
    actual: correctedAfter,
    passed: correctedAfter === corrected.expected,
    payloadRef: payloadRef(current),
    at,
  };
  const verdict = verifyCorrection({
    legacy: {
      field: definition.removedField,
      expected: definition.expected,
      before: {
        payload: previous,
        actual: previousActual,
        passed: legacyCheck.before,
      },
      after: {
        payload: current,
        actual: currentActual,
        passed: legacyCheck.after,
      },
    },
    corrected: {
      field: corrected.field,
      expected: corrected.expected,
      before: {
        payload: previous,
        actual: correctedBefore,
        passed: correctedBefore === corrected.expected,
      },
      after: {
        payload: current,
        actual: correctedAfter,
        passed: correctedAfter === corrected.expected,
      },
    },
    changes: report.changes,
  });
  const fix: FixEvidence = {
    status: verdict.status,
    reason: verdict.reason,
    consumer: {
      id: corrected.id,
      name: corrected.name,
      expression: corrected.expression,
      source: `fixtures/corrected-consumers.ts:${lineOf(correctedSource, corrected.expression)} · ${corrected.expression}`,
      revision: fixRevision,
      link: "/source/corrected-consumers.ts",
    },
    expected: corrected.expected,
    previous: previousEvidence,
    brokenCurrent,
    fixedCurrent,
    payloads: {
      previous: {
        ref: payloadRef(previous),
        version: versionFor("previous", scenario),
        link: resolved.previous.payload,
      },
      current: {
        ref: payloadRef(current),
        version: versionFor("current", scenario),
        link: resolved.current.payload,
      },
    },
    ...(verdict.status === "Fix verified"
      ? { verifiedAt: verdict.verifiedAt }
      : {}),
  };
  const run = reviewRun({
    id,
    repo,
    scenario,
    definition,
    revision: createHash("sha256")
      .update(JSON.stringify(declared))
      .digest("hex"),
    declared,
    report,
    observed: observations,
    at,
    specs: {
      previous: specEvidence(previousSpec),
      current: specEvidence(currentSpec),
    },
    fix,
    fixRevision,
  });
  return { run, report };
}

/**
 * A watched repository's pull request review replayed through its own declared
 * profile. The verdict is the repository's, so the run it produces has to say
 * so: `repo` is what lets the ledger, the charts and the watched list attribute
 * a result to the repository instead of collapsing every replay into one
 * unlabelled series.
 *
 * The profile engine reports pass/fail per declared check and the observed
 * value on each side. The probes carry those values, never the field names, so
 * a check that fails because the provider returned a different value is
 * distinguishable from one whose field disappeared.
 */
export function reviewRun(options: {
  id: string;
  repo: string;
  scenario: Scenario;
  definition: OperationDefinition;
  /** Revision of the declared checks that ran. */
  revision: string;
  declared: {
    name: string;
    checks: readonly { name: string; equals: unknown }[];
  };
  report: ProfileReport;
  /** The values each check observed, so a probe carries the value. */
  observed?: readonly ProfileObservation[];
  at: string;
  specs?: Run["specs"];
  fix?: FixEvidence;
  fixRevision?: string;
}): Run {
  const { repo, declared, report, at } = options;
  const checks = report.checks.length === 1 ? "check" : "checks";
  return {
    id: options.id,
    origin: "review",
    repo,
    profile: declared.name,
    scenario: options.scenario,
    provider: options.definition.provider,
    operationKey: options.definition.key,
    operation: report.operation,
    revision: options.revision,
    fixRevision: options.fixRevision ?? "",
    status: report.status as Run["status"],
    changes: report.changes,
    specs: options.specs,
    fix: options.fix,
    events: [
      {
        at,
        stage: "compare",
        message: `Compared provider OpenAPI snapshots for ${repo}. Removed: ${report.changes.removed.join(", ") || "none"}. Added: ${report.changes.added.join(", ") || "none"}.`,
      },
      {
        at,
        stage: "before",
        message: `Replayed ${report.checks.length} declared ${checks} from ${declared.name} against the previous provider.`,
      },
      {
        at,
        stage: "after",
        message: `Replayed ${report.checks.length} declared ${checks} from ${declared.name} against the current provider.`,
      },
      ...(options.fix
        ? [
            {
              at,
              message: `${options.fix.status}: ${options.fix.reason}`,
            },
          ]
        : []),
      {
        at,
        stage: "verdict",
        message: `Verdict for ${repo}: ${report.status}.`,
      },
    ],
    probes: report.checks.map((check) => {
      const observed = options.observed?.find(
        (observation) => observation.name === check.name,
      );
      return {
        id: check.name,
        name: check.name,
        source: `${repo} · ${declared.name} · reads ${check.previousField ?? check.currentField ?? "none"}`,
        expected: declared.checks.find(({ name }) => name === check.name)
          ?.equals,
        before: { actual: observed?.previous ?? null, passed: check.before },
        after: { actual: observed?.current ?? null, passed: check.after },
      };
    }),
  };
}
