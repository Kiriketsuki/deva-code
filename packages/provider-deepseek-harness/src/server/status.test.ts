import { ProviderDriverKind, ProviderInstanceId, type ServerProviderModel } from "@deva/contracts";
import { createModelCapabilities } from "@deva/shared/model";
import { expect, it } from "vite-plus/test";
import { harnessSnapshot } from "./status.ts";

const empty = createModelCapabilities({ optionDescriptors: [] });
const effort = createModelCapabilities({
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Effort",
      type: "select",
      options: [{ id: "high", label: "High" }],
    },
  ],
});

function model(slug: string, capabilities = empty) {
  return { slug, name: slug, isCustom: false, capabilities };
}

function catalog(...models: ServerProviderModel[]) {
  return harnessSnapshot({
    instanceId: ProviderInstanceId.make("deepseekHarness"),
    driver: ProviderDriverKind.make("deepseekHarness"),
    enabled: true,
    installed: true,
    version: "1.2.3",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-04-11T00:00:00.000Z",
    models,
    slashCommands: [],
    skills: [],
  }).models;
}

it("keeps an exact model match and uses default options for the missing built-in", () => {
  const chat = model("deepseek-chat", effort);
  expect(catalog(chat, model("default"))).toEqual([
    chat,
    expect.objectContaining({ slug: "deepseek-reasoner", capabilities: empty }),
  ]);
});

it("keeps the probed route once and shares its effort options with the missing reasoner", () => {
  const chat = model('["deepseek-official","deepseek-chat"]', effort);
  expect(catalog(chat)).toEqual([
    chat,
    expect.objectContaining({ slug: "deepseek-reasoner", capabilities: effort }),
  ]);
});

it("adds both built-ins without options when the probe returns no models", () => {
  expect(catalog()).toMatchObject([
    { slug: "deepseek-reasoner", capabilities: empty },
    { slug: "deepseek-chat", capabilities: empty },
  ]);
});

it("copies options only from a probed DeepSeek model with descriptors", () => {
  const models = catalog(
    model("other-model", effort),
    { ...model("deepseek-custom", effort), isCustom: true },
    model("deepseek-v3"),
  );
  expect(models.slice(-2).map((entry) => entry.capabilities)).toEqual([empty, empty]);
});
