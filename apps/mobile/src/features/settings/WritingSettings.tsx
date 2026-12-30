import {
  DEFAULT_SERVER_SETTINGS,
  isProviderCheckoutInvestigationCapable,
  type ModelSelection,
  type ProjectId,
  type ServerConfig,
  type SourceControlWritingStyleMode,
  type ProviderInstanceId,
  type TextGeneratorModel,
} from "@deva/contracts";
import { createModelSelection, pickModelSelection } from "@deva/shared/model";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ComputerSettings,
  ComputerText,
  SettingStatus,
  type SettingsComputer,
} from "./ComputerSettings";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useComputerSetting } from "./useComputerSetting";

type ModelKey =
  | "textGenerationModelSelection"
  | "sourceControlWriterModelSelection"
  | "reviewGuideModelSelection";

export function WritingSettings({ page }: { readonly page: "threads" | "source-control" }) {
  const gt = useGT();
  return (
    <ComputerSettings
      title={page === "threads" ? gt`Text generation` : gt`Commits & pull requests`}
    >
      {(computer) =>
        page === "threads" ? (
          <ModelSetting computer={computer} field="textGenerationModelSelection" />
        ) : (
          <WritingStyle computer={computer} />
        )
      }
    </ComputerSettings>
  );
}

function WritingStyle({ computer }: { readonly computer: SettingsComputer }) {
  const gt = useGT();
  const settings = computer.config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const style = settings.sourceControlWritingStyle;
  const mode = useComputerSetting(
    computer,
    ["sourceControlWritingStyle.mode"],
    style.mode,
    computer.denial,
  );
  const templates = useComputerSetting(
    computer,
    ["sourceControlWritingStyle.followChangeRequestTemplates"],
    style.followChangeRequestTemplates,
    computer.denial,
  );
  const guides = useComputerSetting(
    computer,
    ["reviewGuidesEnabled"],
    settings.reviewGuidesEnabled,
    computer.denial,
  );
  const modes: Record<SourceControlWritingStyleMode, readonly [string, string]> = {
    repo_conventions: [
      gt`Repository conventions`,
      gt`Commit messages and pull request titles and descriptions match each project's history.`,
    ],
    conventional_commits: [
      gt`Conventional Commits`,
      gt`Conventional Commit prefixes, with short pull request titles and descriptions.`,
    ],
    custom: [
      gt`Custom instructions`,
      gt`Your instructions shape commit messages and pull request titles and descriptions.`,
    ],
  };
  return (
    <>
      <Text className="px-4 pt-3 text-base font-t3-medium text-foreground">{gt`Commit and pull request writing`}</Text>
      {(["repo_conventions", "conventional_commits", "custom"] as const).map((next) => (
        <ListChoiceRow
          key={next}
          label={modes[next][0]}
          description={style.mode === next ? modes[next][1] : undefined}
          selected={style.mode === next}
          disabled={mode.disabled}
          onPress={() => void mode.submit(next, { sourceControlWritingStyle: { mode: next } })}
        />
      ))}
      <SettingStatus text={mode.status} />
      {style.mode === "custom" ? (
        <ComputerText
          computer={computer}
          title={gt`Custom commit and pull request instructions`}
          help={gt`Clear to reset.`}
          placeholder={gt`Keep commit subjects under 60 characters. Keep pull request descriptions short and plain.`}
          path="sourceControlWritingStyle.customInstructions"
          value={style.customInstructions}
          patch={(customInstructions) => ({ sourceControlWritingStyle: { customInstructions } })}
        />
      ) : null}
      <SettingsSwitchRow
        label={gt`Follow pull request templates`}
        subtitle={gt`Use the repository's pull request template when it has one.`}
        value={style.followChangeRequestTemplates}
        disabled={templates.disabled}
        onValueChange={(next) =>
          void templates.submit(next, {
            sourceControlWritingStyle: { followChangeRequestTemplates: next },
          })
        }
      />
      <SettingStatus text={templates.status} />
      <ModelSetting computer={computer} field="sourceControlWriterModelSelection" />
      <SettingsSwitchRow
        label={gt`Review guides (beta)`}
        subtitle={gt`Add a Guide tab to pull requests. An agent explains the changes and points out decisions that need review.`}
        value={settings.reviewGuidesEnabled}
        disabled={guides.disabled}
        onValueChange={(next) => void guides.submit(next, { reviewGuidesEnabled: next })}
      />
      <SettingStatus text={guides.status} />
      {settings.reviewGuidesEnabled ? (
        <>
          <ModelSetting computer={computer} field="reviewGuideModelSelection" />
          <ComputerText
            computer={computer}
            title={gt`Review guide instructions`}
            help={gt`Your preferences for review guides: what to show first, dwell on, or skip. The guide's format and coverage stay the same.`}
            path="reviewGuideInstructions"
            value={settings.reviewGuideInstructions}
            patch={(reviewGuideInstructions) => ({ reviewGuideInstructions })}
          />
        </>
      ) : null}
    </>
  );
}

function ModelSetting({
  computer,
  field,
}: {
  readonly computer: SettingsComputer;
  readonly field: ModelKey;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const settings = computer.config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const selection = settings[field];
  const { disabled, status, submit } = useComputerSetting(
    computer,
    [field],
    selection,
    computer.denial,
  );
  const general = field === "textGenerationModelSelection";
  const review = field === "reviewGuideModelSelection";
  const label = general
    ? gt`Text generation model`
    : review
      ? gt`Review guide model`
      : gt`Source control writer model`;
  const help = general
    ? gt`For thread titles and other generated text. Source control has its own setting. Text generators from Providers also appear here.`
    : review
      ? gt`Must be a coding agent: it reads the pull request over many steps. Off uses the writer model, or Codex or Claude if that model is a text generator.`
      : gt`Model for commit messages, pull request text, and branch or bookmark names. When disabled, use the text generation model configured for this environment.`;
  function choose(next: ModelSelection | null) {
    if (disabled) return;
    setOpen(false);
    if (field === "textGenerationModelSelection") {
      const value = next ?? DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;
      void submit(value, { textGenerationModelSelection: value });
    } else if (field === "reviewGuideModelSelection")
      void submit(next, { reviewGuideModelSelection: next });
    else void submit(next, { sourceControlWriterModelSelection: next });
  }
  const provider = computer.config?.providers?.find((p) => p.instanceId === selection?.instanceId);
  const generator = selection && settings.textGenerators[selection.instanceId];
  const name = provider?.displayName ?? generator?.label ?? selection?.instanceId ?? "";
  return (
    <View className="border-t border-border-subtle">
      <ListActionRow
        label={label}
        description={
          selection ? gt`${{ provider: name }} · ${{ model: selection.model }}` : gt`Off`
        }
        disabled={disabled}
        onPress={() => setOpen(!open)}
      />
      {open && !disabled && computer.config ? (
        <>
          <SettingStatus text={help} />
          <ModelChoices
            config={computer.config}
            selection={selection}
            review={review}
            choose={choose}
          />
          <View className="flex-row flex-wrap justify-end gap-2 px-4 py-3">
            <Button label={gt`Cancel`} onPress={() => setOpen(false)} />
            {selection ? (
              <Button
                label={general ? gt`Reset to default` : gt`Turn off`}
                onPress={() => choose(null)}
              />
            ) : null}
          </View>
        </>
      ) : null}
      <SettingStatus text={status} />
    </View>
  );
}

type ThreadModelSource = { readonly config: ServerConfig; readonly projectId: ProjectId | null };
function sharedThreadModels(targets: readonly ThreadModelSource[]) {
  const [first = [], ...others] = targets.map(({ config, projectId }) =>
    buildModelOptions(config, null, undefined, projectId).filter(
      (option) =>
        !option.providerUpdateRequired?.updateRequiredModels?.some(
          ({ slug }) => slug === option.slug,
        ),
    ),
  );
  const available = others.map((options) => new Set(options.map((option) => option.key)));
  return first.filter((option) => available.every((keys) => keys.has(option.key)));
}

export function ModelChoices({
  threadTargets,
  config,
  selection,
  review,
  choose,
}: {
  readonly config: ServerConfig;
  readonly selection: ModelSelection | null;
  readonly review: boolean;
  readonly threadTargets?: readonly ThreadModelSource[];
  readonly choose: (next: ModelSelection) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);
  const eligible = new Set(
    config.providers
      .filter(
        (provider) =>
          provider.supportsTextGeneration !== false &&
          (!review || isProviderCheckoutInvestigationCapable(provider)),
      )
      .map((p) => p.instanceId),
  );
  const models = threadTargets
    ? sharedThreadModels(threadTargets)
    : buildModelOptions(config, null, undefined, null).filter((m) =>
        eligible.has(m.selection.instanceId),
      );
  const generators =
    review || threadTargets
      ? []
      : Object.entries(config.settings.textGenerators).filter(([, g]) => g.enabled);
  const current = models.find(
    (m) =>
      m.selection.instanceId === selection?.instanceId && m.selection.model === selection.model,
  );
  const descriptors = resolveProviderOptionDescriptors({
    capabilities: current?.capabilities,
    selections: selection?.options,
  });
  function change(id: string, value: string | boolean) {
    const options = applyProviderOptionSelection(descriptors, { id, value });
    if (options && selection)
      choose(createModelSelection(selection.instanceId, selection.model, options));
  }
  const query = filter.trim().toLowerCase();
  return (
    <>
      {(!threadTargets || threadTargets.length === 1) &&
        descriptors.map((d) =>
          d.type === "boolean" ? (
            <SettingsSwitchRow
              key={d.id}
              label={d.label}
              value={d.currentValue ?? false}
              onValueChange={(v) => change(d.id, v)}
            />
          ) : (
            <View key={d.id}>
              <ListActionRow
                label={d.label}
                detail={d.options.find((o) => o.id === d.currentValue)?.label}
                onPress={() => setExpanded(expanded === d.id ? null : d.id)}
              />
              {expanded === d.id
                ? d.options
                    .filter((o) => !d.promptInjectedValues?.includes(o.id))
                    .map((o) => (
                      <ListChoiceRow
                        key={o.id}
                        label={o.label}
                        selected={o.id === d.currentValue}
                        onPress={() => change(d.id, o.id)}
                      />
                    ))
                : null}
            </View>
          ),
        )}
      {!models.length && !generators.length ? (
        <SettingStatus
          text={
            threadTargets
              ? gt`No model is available across this selection.`
              : gt`No text generation providers available.`
          }
        />
      ) : null}
      {models.length > 8 || generators.length ? (
        <AppTextInput
          accessibilityLabel={gt`Search models`}
          placeholder={gt`Search models`}
          value={filter}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setFilter}
          className="mx-4 min-h-12 rounded-xl bg-subtle px-3 text-base text-foreground"
        />
      ) : null}
      {groupByProvider(
        models.filter((m) =>
          [m.label, m.slug, m.providerLabel].some((text) => text.toLowerCase().includes(query)),
        ),
      ).map((group) => (
        <View key={group.providerKey}>
          <ListActionRow
            label={group.providerLabel}
            onPress={() => setExpanded(expanded === group.providerKey ? null : group.providerKey)}
          />
          {expanded === group.providerKey || query
            ? group.models
                .slice(0, limit)
                .map((m) => (
                  <ListChoiceRow
                    key={m.key}
                    label={m.label}
                    selected={current === m}
                    onPress={() =>
                      choose(pickModelSelection(selection, m.selection.instanceId, m.slug))
                    }
                  />
                ))
            : null}
          {(expanded === group.providerKey || query) && group.models.length > limit ? (
            <ListActionRow label={gt`Show more`} onPress={() => setLimit(limit + 50)} />
          ) : null}
        </View>
      ))}
      {generators.map(([id, g]) => (
        <View key={id}>
          <ListActionRow
            label={g.label ?? g.baseUrl}
            onPress={() => setExpanded(expanded === id ? null : id)}
          />
          {expanded === id ? (
            <GeneratorModels
              config={config}
              id={id as ProviderInstanceId}
              query={query}
              selection={selection}
              choose={choose}
            />
          ) : null}
        </View>
      ))}
    </>
  );
}

function GeneratorModels({
  config,
  id,
  query,
  selection,
  choose,
}: {
  readonly config: ServerConfig;
  readonly id: ProviderInstanceId;
  readonly query: string;
  readonly selection: ModelSelection | null;
  readonly choose: (next: ModelSelection) => void;
}) {
  const gt = useGT();
  const environmentId = config.environment.environmentId;
  const list = useAtomCommand(serverEnvironment.listTextGeneratorModels, {
    reportFailure: false,
    reportDefect: false,
  });
  const permitted = useAtomValue(
    serverEnvironment.listTextGeneratorModels.permissionAtom(environmentId),
  );
  const [models, setModels] = useState<readonly TextGeneratorModel[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(50);
  const filtered =
    models?.filter(
      (m) => m.name.toLowerCase().includes(query) || m.id.toLowerCase().includes(query),
    ) ?? [];
  async function load() {
    setBusy(true);
    const result = await list({ environmentId, input: { id, refresh: true } });
    setModels(result._tag === "Success" ? result.value.models : []);
    setBusy(false);
  }
  return (
    <>
      <ListActionRow
        label={models === null ? gt`Show models` : gt`Refresh`}
        loading={busy}
        disabled={!permitted}
        onPress={() => void load()}
      />
      {models?.length === 0 ? (
        <SettingStatus text={gt`No models available. Check the generator and try again.`} />
      ) : null}
      {filtered.slice(0, limit).map((m) => (
        <ListChoiceRow
          key={m.id}
          label={m.name}
          selected={selection?.instanceId === id && selection.model === m.id}
          onPress={() => choose(pickModelSelection(selection, id, m.id))}
        />
      ))}
      {filtered.length > limit ? (
        <ListActionRow label={gt`Show more`} onPress={() => setLimit(limit + 50)} />
      ) : null}
    </>
  );
}
