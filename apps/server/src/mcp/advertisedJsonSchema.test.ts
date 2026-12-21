import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { McpSchema, Tool } from "effect/ai";

import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";

it("drops JSON noise, merges tagged unions, and keeps null where it is required", () => {
  const Every = Schema.Struct({ ms: Schema.Int });
  const tool = Tool.make("example", {
    parameters: Schema.Struct({
      threadId: Schema.optional(Schema.NullOr(Schema.String)),
      nested: Schema.optional(
        Schema.Struct({
          parentGroupId: Schema.optional(Schema.NullOr(Schema.String)),
          clear: Schema.optional(Schema.NullOr(Schema.String)).annotateKey({ advertiseNull: true }),
        }),
      ),
      beforeRunId: Schema.NullOr(Schema.String),
      limit: Schema.optional(Schema.Int),
      every: Schema.Union([Every, Schema.fromJsonString(Every)]),
      target: Schema.optional(
        Schema.NullOr(
          Schema.Union([
            Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
            Schema.Struct({ kind: Schema.Literal("number"), number: Schema.Int }),
          ]),
        ),
      ),
    }),
  });

  expect(advertisedJsonSchema(tool)).toEqual({
    type: "object",
    properties: {
      threadId: { type: "string" },
      nested: {
        type: "object",
        properties: {
          parentGroupId: { type: "string" },
          clear: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
      },
      beforeRunId: { anyOf: [{ type: "string" }, { type: "null" }] },
      limit: { type: "integer" },
      every: { type: "object", properties: { ms: { type: "integer" } }, required: ["ms"] },
      target: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["url", "number"] },
          url: { type: "string" },
          number: { type: "integer" },
        },
        required: ["kind"],
      },
    },
    required: ["beforeRunId", "every"],
  });
});

it("advertises only string enum values, which Gemini requires", () => {
  const enumValues: Array<unknown> = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "enum" && Array.isArray(value)) enumValues.push(...value);
      else collect(value);
    }
  };
  collect(advertisedJsonSchema(ProjectToolkit.tools.deva_thread_launch));
  collect(advertisedJsonSchema(ThreadToolkit.tools.deva_thread_group));
  collect(advertisedJsonSchema(ThemeToolkit.tools.deva_theme_set));

  expect(enumValues.filter((value) => typeof value !== "string")).toEqual([]);
});

const advertisedOptions = (
  tool: Parameters<typeof advertisedJsonSchema>[0],
  path: ReadonlyArray<string>,
) => {
  let node: unknown = advertisedJsonSchema(tool);
  for (const key of path) {
    node =
      typeof node === "object" && node !== null && "properties" in node
        ? (node as { properties?: Record<string, unknown> }).properties?.[key]
        : undefined;
  }
  return node;
};

const optionObjectMap = {
  type: "object",
  additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }] },
};

it("advertises target.options and modelSelection.options as an object map, not an array-or-object union", () => {
  const delegate = advertisedOptions(OrchestratorToolkit.tools.delegate_task, [
    "target",
    "options",
  ]);
  expect(delegate).toEqual({
    description:
      "Ids vary by provider; see `orchestrator_capabilities`. Given values override inherited. [] or {} clears.",
    ...optionObjectMap,
  });
  expect(delegate).not.toHaveProperty("anyOf");

  for (const tool of [
    ProjectToolkit.tools.deva_thread_launch,
    ThreadToolkit.tools.deva_thread_configure,
  ]) {
    const options = advertisedOptions(tool, ["modelSelection", "options"]);
    expect(options, tool.name).toMatchObject({ type: "object" });
    expect(options, tool.name).not.toHaveProperty("anyOf");
    expect(options, tool.name).not.toHaveProperty("items");
  }
});

it("advertises instanceId as a required string wherever an agent picks a model", () => {
  for (const [tool, key] of [
    [ProjectToolkit.tools.deva_thread_launch, "modelSelection"],
    [ThreadToolkit.tools.deva_thread_configure, "modelSelection"],
    [ProjectToolkit.tools.deva_project_create, "defaultModelSelection"],
    [ProjectToolkit.tools.deva_project_update, "defaultModelSelection"],
  ] as const) {
    const selection = advertisedOptions(tool, [key]);
    expect(selection, tool.name).toMatchObject({
      properties: { instanceId: { type: "string" }, model: { type: "string" } },
      required: ["instanceId", "model"],
    });
    expect(selection, tool.name).not.toHaveProperty("properties.provider");

    const fields: Record<string, Schema.Codec<unknown, unknown>> = tool.parametersSchema.fields;
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(fields[key]!));
    expect(decode({ provider: "codex", model: "gpt-6-astra" }), tool.name).toEqual({
      instanceId: "codex",
      model: "gpt-6-astra",
    });
  }
});

it("advertises null for deva_queue beforeRunId, which moves a queued message to the end", () => {
  const schema = advertisedJsonSchema(ThreadToolkit.tools.deva_queue) as {
    properties: Record<string, unknown>;
  };
  expect(schema.properties.beforeRunId).toEqual({
    anyOf: [{ type: "string" }, { type: "null" }],
  });
});

it("keeps deva_thread_constitution_read and deva_thread_constitution_update symmetric on environmentId and EnabledWhen", () => {
  const readTool = ThreadToolkit.tools.deva_thread_constitution_read;
  const updateTool = ThreadToolkit.tools.deva_thread_constitution_update;
  const readSchema = advertisedJsonSchema(readTool) as { properties: Record<string, unknown> };
  const updateSchema = advertisedJsonSchema(updateTool) as { properties: Record<string, unknown> };

  expect(readSchema.properties.environmentId).toEqual(updateSchema.properties.environmentId);
  expect(Context.getOrUndefined(readTool.annotations, McpSchema.EnabledWhen)).toBe(
    Context.getOrUndefined(updateTool.annotations, McpSchema.EnabledWhen),
  );
});

it("advertises null for topology detach parameters on deva_thread_launch and deva_thread_organize", () => {
  const launchSchema = advertisedJsonSchema(ProjectToolkit.tools.deva_thread_launch) as {
    properties: Record<string, unknown>;
  };
  const group = {
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      parentGroupId: { anyOf: [{ type: "string" }, { type: "null" }] },
      pinned: { type: "boolean" },
      nestUnderCurrentGroup: { type: "boolean" },
    },
    required: ["name"],
  };
  expect(launchSchema.properties.group).toMatchObject(group);
  expect(advertisedOptions(ThreadToolkit.tools.deva_thread_group, ["group"])).toMatchObject(group);
  expect(launchSchema.properties.parentThreadId).toMatchObject({
    anyOf: [{ type: "string" }, { type: "null" }],
  });

  const organizeSchema = advertisedJsonSchema(ThreadToolkit.tools.deva_thread_organize) as {
    properties: Record<string, unknown>;
  };
  expect(organizeSchema.properties.parentThreadId).toEqual({
    anyOf: [{ type: "string" }, { type: "null" }],
  });
  expect(organizeSchema.properties.hierarchyRole).toMatchObject({
    anyOf: [{ type: "string" }, { type: "null" }],
  });
});

it("advertises compact launch icons and item groups but decodes the full group schema", () => {
  const tool = ProjectToolkit.tools.deva_thread_launch;
  expect(advertisedOptions(tool, ["group", "icon"])).toEqual({ type: "object" });
  expect(advertisedOptions(tool, ["threads"])).toHaveProperty("items.properties.group", {
    type: "object",
  });
  expect(
    advertisedOptions(ThreadToolkit.tools.deva_thread_group, ["group", "icon", "color"]),
  ).toMatchObject({
    enum: expect.arrayContaining(["sky", "red"]),
  });
  const decode = Schema.decodeUnknownSync(Schema.toCodecJson(tool.parametersSchema));
  for (const icon of [
    { kind: "emoji", emoji: "🚀" },
    { kind: "lucide", name: "rocket", color: "sky" },
    { kind: "monogram", text: "QA", color: "red" },
  ]) {
    const group = { id: "qa", name: "Tests", icon, parentGroupId: null, pinned: true };
    const args = { group, threads: [{ group }] };
    expect(decode(args)).toMatchObject(args);
  }
  const invalid = { name: "Tests", icon: { kind: "lucide", name: "rocket", color: "invalid" } };
  expect(() => decode({ group: invalid })).toThrow();
  expect(() => decode({ threads: [{ group: invalid }] })).toThrow();
  expect(() => decode({ threads: [{ group: { id: "qa" } }] })).toThrow();
});

it("keeps linked launch metadata compact and validates its required fields", () => {
  const tool = ProjectToolkit.tools.deva_thread_launch;
  const decode = Schema.decodeUnknownSync(Schema.toCodecJson(tool.parametersSchema));
  const environmentId = "laptop";
  for (const [field, value] of [
    ["delegatedFrom", { environmentId, threadId: "parent", title: "Parent" }],
    ["workflowRun", { environmentId, runId: "run", workflow: "build", step: "test" }],
  ] as const) {
    expect(advertisedOptions(tool, [field])).toEqual({ type: "object" });
    expect(decode({ [field]: value })).toMatchObject({ [field]: value });
    expect(() => decode({ [field]: { environmentId } })).toThrow();
  }
});
