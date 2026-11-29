import { createTool } from "@mastra/core/tools";
import { z } from "zod";

/**
 * Read-only planning tools.
 *
 * Every answer is derived from the planner context the runtime already built:
 * registered check identifiers and the changed field names each check reads.
 * The tools cannot fetch, write or reveal anything else, so a prompt injection
 * in an upstream field name has nothing to reach for.
 */

type PlannerInput = {
  id: string;
  removedReads: string[];
  addedReads: string[];
};

function parseInputs(raw: string): PlannerInput[] {
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (entry): entry is PlannerInput =>
        entry !== null &&
        typeof entry === "object" &&
        typeof entry.id === "string" &&
        Array.isArray(entry.removedReads) &&
        Array.isArray(entry.addedReads),
    );
  } catch {
    return [];
  }
}

export function createPlannerTools(raw: string) {
  const inputs = parseInputs(raw);
  const removed = [
    ...new Set(inputs.flatMap(({ removedReads }) => removedReads)),
  ].sort();
  const added = [
    ...new Set(inputs.flatMap(({ addedReads }) => addedReads)),
  ].sort();
  const calls: { name: string; input: unknown }[] = [];

  function track<T>(name: string, input: unknown, value: T): T {
    calls.push({ name, input });
    return value;
  }

  const inspectChangedFields = createTool({
    id: "inspect_changed_fields",
    description:
      "List the response field names the current provider release removed and added for the tracked operation.",
    inputSchema: z.object({}),
    outputSchema: z.object({
      removed: z.array(z.string()),
      added: z.array(z.string()),
    }),
    execute: async () =>
      track("inspect_changed_fields", {}, { removed, added }),
  });

  const inspectConsumerChecks = createTool({
    id: "inspect_consumer_checks",
    description:
      "List every registered consumer check with the response fields it reads and which of those fields changed.",
    inputSchema: z.object({}),
    outputSchema: z.object({
      checks: z.array(
        z.object({
          id: z.string(),
          reads: z.array(z.string()),
          removedReads: z.array(z.string()),
          addedReads: z.array(z.string()),
        }),
      ),
    }),
    execute: async () =>
      track(
        "inspect_consumer_checks",
        {},
        {
          checks: inputs.map((input) => ({
            id: input.id,
            reads: [...input.removedReads, ...input.addedReads],
            removedReads: input.removedReads,
            addedReads: input.addedReads,
          })),
        },
      ),
  });

  const inspectCheck = createTool({
    id: "inspect_check",
    description:
      "Return one registered consumer check by identifier, or found=false when the identifier is not registered.",
    inputSchema: z.object({ id: z.string().max(64) }),
    outputSchema: z.object({
      found: z.boolean(),
      check: z
        .object({
          id: z.string(),
          removedReads: z.array(z.string()),
          addedReads: z.array(z.string()),
        })
        .optional(),
    }),
    execute: async ({ id }) => {
      const check = inputs.find((input) => input.id === id);
      return track(
        "inspect_check",
        { id },
        check
          ? {
              found: true,
              check: {
                id: check.id,
                removedReads: check.removedReads,
                addedReads: check.addedReads,
              },
            }
          : { found: false },
      );
    },
  });

  const inspectField = createTool({
    id: "inspect_field",
    description:
      "Return whether a changed response field was removed or added, and which registered checks read it. Unregistered field names return tracked=false.",
    inputSchema: z.object({ name: z.string().max(120) }),
    outputSchema: z.object({
      tracked: z.boolean(),
      removed: z.boolean(),
      added: z.boolean(),
      readBy: z.array(z.string()),
    }),
    execute: async ({ name }) => {
      const isRemoved = removed.includes(name);
      const isAdded = added.includes(name);
      return track(
        "inspect_field",
        { name },
        {
          tracked: isRemoved || isAdded,
          removed: isRemoved,
          added: isAdded,
          readBy: inputs
            .filter(
              ({ removedReads, addedReads }) =>
                removedReads.includes(name) || addedReads.includes(name),
            )
            .map(({ id }) => id),
        },
      );
    },
  });

  return {
    tools: {
      inspect_changed_fields: inspectChangedFields,
      inspect_consumer_checks: inspectConsumerChecks,
      inspect_check: inspectCheck,
      inspect_field: inspectField,
    },
    takeCalls: () => calls.splice(0, calls.length),
  };
}
