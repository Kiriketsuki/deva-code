import {
  ProviderFallbackChain,
  QuotaCrunchPolicy,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@deva/contracts";
import { listEnvironmentTemplates } from "@deva/shared/environmentTemplates";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { priorities } from "./priorityQuota.ts";

const isPolicy = Schema.is(QuotaCrunchPolicy);
const isChain = Schema.is(ProviderFallbackChain);
type Settings = Pick<ServerSettings, "quotaCrunchPolicy" | "providerFallbackChains">;
export function quotaDraft(settings: Settings) {
  const policy = settings.quotaCrunchPolicy;
  return {
    enabled: policy.enabled,
    threshold: String(policy.thresholdPct),
    limit: String(policy.maxParallelResumesPerTick),
    allowed: policy.allowedPriorities,
    chains: settings.providerFallbackChains.map((chain) => ({
      id: chain.id,
      label: chain.label,
      role: chain.role ?? "default",
      templateId: chain.templateId ?? "",
      mode: chain.mode,
      wait: String(chain.maxWaitMinutes),
      hops: chain.hops.map((hop) => ({
        provider: String(hop.providerInstanceId),
        model: hop.model ?? "",
      })),
    })),
  };
}
export type QuotaDraft = ReturnType<typeof quotaDraft>;
export function quotaPatch(draft: QuotaDraft): ServerSettingsPatch | null {
  const policy = {
    enabled: draft.enabled,
    thresholdPct: Number(draft.threshold),
    maxParallelResumesPerTick: Number(draft.limit),
    allowedPriorities: draft.allowed,
  };
  if (!draft.threshold.trim() || !isPolicy(policy)) return null;
  const chains: ProviderFallbackChain[] = [];
  for (const item of draft.chains) {
    const chain = {
      id: item.id,
      label: item.label.trim(),
      mode: item.mode,
      maxWaitMinutes: Number(item.wait),
      ...(item.templateId ? { templateId: item.templateId } : { role: item.role }),
      hops: item.hops.map((hop) => ({
        providerInstanceId: hop.provider,
        ...(hop.model.trim() ? { model: hop.model.trim() } : {}),
      })),
    };
    if (!isChain(chain)) return null;
    chains.push(chain);
  }
  return { quotaCrunchPolicy: policy, providerFallbackChains: chains };
}

type Control =
  | { kind: "action"; label: string; run: () => void; disabled?: boolean }
  | { kind: "toggle"; label: string; selected: boolean; run: () => void }
  | {
      kind: "text";
      label: string;
      value: string;
      change: (value: string) => void;
      numeric?: boolean;
    }
  | {
      kind: "choices";
      label: string;
      choices: readonly { value: string; label: string; selected: boolean; run: () => void }[];
    };
type Section = { key: string; title: string; controls: Control[] };

function choice<T extends string>(
  label: string,
  values: readonly T[],
  selected: T,
  change: (value: T) => void,
  labels?: Partial<Record<T, string>>,
): Control {
  return {
    kind: "choices",
    label,
    choices: values.map((value) => ({
      value,
      label: labels?.[value] ?? value,
      selected: value === selected,
      run: () => change(value),
    })),
  };
}

export function quotaSections(
  draft: QuotaDraft,
  change: (draft: QuotaDraft) => void,
  settings: ServerSettings,
  providers: readonly string[],
  newId: () => string,
  profileLabel: string = msg("Constitution"),
): Section[] {
  const update = (patch: Partial<QuotaDraft>) => change({ ...draft, ...patch });
  const sections: Section[] = [
    {
      key: "policy",
      title: msg("Crunch mode"),
      controls: [
        {
          kind: "toggle",
          label: msg("Enable crunch mode"),
          selected: draft.enabled,
          run: () => update({ enabled: !draft.enabled }),
        },
        {
          kind: "text",
          numeric: true,
          label: msg("Remaining quota threshold (%)"),
          value: draft.threshold,
          change: (threshold) => update({ threshold }),
        },
        {
          kind: "text",
          numeric: true,
          label: msg("Max resumes per tick"),
          value: draft.limit,
          change: (limit) => update({ limit }),
        },
        {
          kind: "choices",
          label: msg("Allowed priorities"),
          choices: priorities
            .filter((value) => value !== "hold")
            .map((value) => ({
              label: value,
              value,
              selected: draft.allowed.includes(value),
              run: () =>
                update({
                  allowed: draft.allowed.includes(value)
                    ? draft.allowed.filter((other) => other !== value)
                    : [...draft.allowed, value],
                }),
            })),
        },
      ],
    },
  ];
  const templates = listEnvironmentTemplates(settings);
  const roles = {
    default: msg("Default"),
    implementation: msg("Implementation"),
    research: msg("Research"),
    review: msg("Review"),
    design: msg("Design"),
    test: msg("Test"),
    general: msg("General"),
  };
  for (const [index, chain] of draft.chains.entries()) {
    const replace = (patch: Partial<typeof chain>) =>
      update({
        chains: draft.chains.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
      });
    const controls: Control[] = [
      {
        kind: "text",
        label: msg("Chain label"),
        value: chain.label,
        change: (label) => replace({ label }),
      },
      choice(
        profileLabel,
        Array.from(new Set(["", ...templates.map((template) => template.id), chain.templateId])),
        chain.templateId,
        (templateId) => replace({ templateId }),
        {
          "": msg("Match by role"),
          ...Object.fromEntries(templates.map((template) => [template.id, template.name])),
        },
      ),
    ];
    if (!chain.templateId)
      controls.push(
        choice(
          msg("Role"),
          ["default", "implementation", "research", "review", "design", "test", "general"] as const,
          chain.role,
          (role) => replace({ role }),
          roles,
        ),
      );
    controls.push(
      choice(
        msg("Fallback mode"),
        ["auto", "suggest", "off"] as const,
        chain.mode,
        (mode) => replace({ mode }),
        { auto: msg("Automatic"), suggest: msg("Suggest"), off: msg("Off") },
      ),
      {
        kind: "text",
        numeric: true,
        label: msg("Max wait (minutes)"),
        value: chain.wait,
        change: (wait) => replace({ wait }),
      },
    );
    sections.push({ key: "chain:" + chain.id, title: msg("Fallback chain"), controls });
    for (const [i, hop] of chain.hops.entries()) {
      const edit = (patch: Partial<typeof hop>) =>
        replace({ hops: chain.hops.map((entry, j) => (j === i ? { ...entry, ...patch } : entry)) });
      const move = (offset: number) => {
        const hops = [...chain.hops];
        hops.splice(i, 1);
        hops.splice(i + offset, 0, hop);
        replace({ hops });
      };
      sections.push({
        key: "hop:" + chain.id + ":" + i,
        title: msg("Fallback hop"),
        controls: [
          choice(
            msg("Provider"),
            Array.from(new Set([...providers, hop.provider].filter(Boolean))),
            hop.provider,
            (provider) => edit({ provider }),
          ),
          {
            kind: "text",
            label: msg("Model (optional)"),
            value: hop.model,
            change: (model) => edit({ model }),
          },
          { kind: "action", label: msg("Move up"), disabled: i === 0, run: () => move(-1) },
          {
            kind: "action",
            label: msg("Move down"),
            disabled: i === chain.hops.length - 1,
            run: () => move(1),
          },
          {
            kind: "action",
            label: msg("Remove hop"),
            run: () => replace({ hops: chain.hops.filter((_, j) => j !== i) }),
          },
        ],
      });
    }
    sections.push({
      key: "actions:" + chain.id,
      title: "",
      controls: [
        {
          kind: "action",
          label: msg("Add hop"),
          disabled: !providers.length,
          run: () =>
            replace({ hops: [...chain.hops, { provider: providers[0] ?? "", model: "" }] }),
        },
        {
          kind: "action",
          label: msg("Remove chain"),
          run: () => update({ chains: draft.chains.filter((_, i) => i !== index) }),
        },
      ],
    });
  }
  sections.push({
    key: "add",
    title: "",
    controls: [
      {
        kind: "action",
        label: msg("Add fallback chain"),
        run: () =>
          update({
            chains: [
              ...draft.chains,
              {
                id: newId(),
                label: "",
                role: "default",
                templateId: "",
                wait: "30",
                mode: "suggest",
                hops: [],
              },
            ],
          }),
      },
    ],
  });
  return sections;
}
