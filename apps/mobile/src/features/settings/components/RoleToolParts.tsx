import {
  CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS,
  estimateTemplateStartupBudget,
  listEnvironmentTemplates,
  resolveTemplateTitlePreview,
} from "@deva/shared/environmentTemplates";
import {
  changeDraftMode,
  DEVA_TOOLKIT_META,
  parseTokenList,
  PROVIDER_SUPPRESSION_ORDER,
  TEMPLATE_HIERARCHY_ROLE_OPTIONS,
  TEMPLATE_ROLE_OPTIONS,
  templateFromDraft,
  type TemplateEditorDraft,
} from "@deva/client-runtime/state/role-draft";
import {
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  McpServerName,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  type DevaToolkitVisibility,
  type ServerSettings,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import {
  SUPPRESSION_SUPPORT_LABELS,
  TOOLKIT_VISIBILITY_LABELS,
} from "../environment-template-helpers";
import { RoleChoiceRow, RoleFoldedPart, RoleInputRow, RoleNote } from "./RoleFormRows";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

const isValidMcpServerName = Schema.is(McpServerName);
const NO_CHOICE = "__none__";

interface RolePartProps {
  readonly draft: TemplateEditorDraft;
  readonly disabled: boolean;
  readonly settings: ServerSettings;
  readonly onChange: (change: Partial<TemplateEditorDraft>) => void;
}

const toggled = (list: ReadonlyArray<string>, entry: string, on: boolean) =>
  on ? [...list.filter((item) => item !== entry), entry] : list.filter((item) => item !== entry);

/** The tools half of a role: its tools, its skills and its other fields. */
export function RoleToolParts(
  props: RolePartProps & { readonly knownSkillCount: number; readonly roleId: string | null },
) {
  return (
    <SettingsSection>
      <ToolsPart {...props} />
      <SkillsPart {...props} />
      <MorePart {...props} />
    </SettingsSection>
  );
}

function ToolsPart(props: RolePartProps & { readonly knownSkillCount: number }) {
  const { draft, disabled, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const configured = Object.keys(props.settings.mcpServers);
  const budget = estimateTemplateStartupBudget({
    template: templateFromDraft(draft),
    configuredMcpServerNames: configured,
    knownSkillCount: props.knownSkillCount,
  });
  const total = budget.eagerToolkitCount + budget.deferredToolkitCount + budget.hiddenToolkitCount;
  const tokens = Number(budget.totalTokens.toPrecision(2)).toLocaleString();
  const visibilities = (["eager", "deferred", "hidden"] as const).map((value) => ({
    value,
    label: m(TOOLKIT_VISIBILITY_LABELS[value]),
  }));
  return (
    <RoleFoldedPart
      title={gt`Tools`}
      summary={gt`${{ count: total - budget.hiddenToolkitCount }} of ${{ total }} groups, about ${{ tokens }} tokens`}
    >
      <RoleChoiceRow
        label={gt`Capability mode`}
        value={draft.mode}
        options={[
          { value: "allowlist", label: gt`Allowlist` },
          { value: "inherit", label: gt`Inherit` },
        ]}
        disabled={disabled}
        onSelect={(mode) => onChange(changeDraftMode(draft, mode))}
      />
      <RoleNote>
        {draft.mode === "allowlist"
          ? gt`Default-deny: only the toolkits, MCP servers, and skills explicitly listed below are exposed.`
          : gt`Inherits all configured MCP servers, deferred Deva toolkits, and native skills.`}
      </RoleNote>
      {draft.mode === "inherit" ? null : (
        <>
          <PartHeading label={gt`Deva toolkits`} />
          {DEVA_TOOLKIT_META.map((toolkit) => (
            <RoleChoiceRow<DevaToolkitVisibility>
              key={toolkit.id}
              label={gt`${{ toolkit: m(toolkit.label) }} (${{ count: toolkit.toolCount }})`}
              value={draft.devaToolkits[toolkit.id]}
              options={visibilities}
              disabled={disabled}
              onSelect={(visibility) =>
                onChange({ devaToolkits: { ...draft.devaToolkits, [toolkit.id]: visibility } })
              }
            />
          ))}
          <PartHeading label={gt`Allowed MCP servers`} />
          <McpServers {...props} configured={configured} />
        </>
      )}
    </RoleFoldedPart>
  );
}

function PartHeading({ label }: { readonly label: string }) {
  return (
    <Text accessibilityRole="header" className="px-4 pb-1 pt-3 font-t3-semibold text-foreground">
      {label}
    </Text>
  );
}

function McpServers({
  draft,
  disabled,
  onChange,
  configured,
}: RolePartProps & { readonly configured: ReadonlyArray<string> }) {
  const gt = useGT();
  const [name, setName] = useState("");
  const names = [...new Set([...configured, ...draft.mcpServers])];
  const add = () => {
    const server = name.trim();
    if (!isValidMcpServerName(server)) {
      Dialog.alert(
        gt`Invalid MCP server name`,
        gt`Use lowercase letters, digits, hyphens, or underscores starting with a letter (deva-code is reserved).`,
      );
      return;
    }
    onChange({ mcpServers: toggled(draft.mcpServers, server, true) });
    setName("");
  };
  return (
    <>
      {names.map((server) => (
        <SettingsSwitchRow
          key={server}
          label={server}
          value={draft.mcpServers.includes(server)}
          disabled={disabled}
          onValueChange={(on) => onChange({ mcpServers: toggled(draft.mcpServers, server, on) })}
        />
      ))}
      {disabled ? null : (
        <>
          <RoleInputRow
            label={gt`Custom MCP server name`}
            placeholder={gt`Add custom MCP server name`}
            value={name}
            literal
            disabled={false}
            onChangeText={setName}
          />
          <View className="px-4 pb-3">
            <Button label={gt`Add`} icon="plus" disabled={name.trim() === ""} onPress={add} />
          </View>
        </>
      )}
    </>
  );
}

function SkillsPart({ draft, disabled, onChange }: RolePartProps) {
  const gt = useGT();
  const skillCount = parseTokenList(draft.skillAllowlistText).length;
  const tagCount = parseTokenList(draft.skillTagsText).length;
  const chosen = [
    skillCount > 0
      ? gt`${plural({ skillCount }, { one: part`${{ skillCount }} skill`, other: part`${{ skillCount }} skills` })}`
      : null,
    tagCount > 0
      ? gt`${plural({ tagCount }, { one: part`${{ tagCount }} tag`, other: part`${{ tagCount }} tags` })}`
      : null,
  ].filter((entry) => entry !== null);
  return (
    <RoleFoldedPart
      title={gt`Skills`}
      summary={
        draft.mode === "inherit" || draft.includeNativeSkills
          ? gt`All skills`
          : chosen.join(", ") || gt`No skills`
      }
    >
      <SettingsSwitchRow
        label={gt`Include native provider skills`}
        subtitle={gt`When off, user and workspace skills discovered by the provider CLI are suppressed where supported.`}
        value={draft.includeNativeSkills}
        disabled={disabled}
        onValueChange={(includeNativeSkills) => onChange({ includeNativeSkills })}
      />
      <RoleInputRow
        label={gt`Allowed skill names`}
        placeholder="test-t3-app, agent-browser"
        value={draft.skillAllowlistText}
        literal
        disabled={disabled}
        onChangeText={(skillAllowlistText) => onChange({ skillAllowlistText })}
      />
      <RoleInputRow
        label={gt`Allowed skill tags`}
        placeholder={gt`coding, testing`}
        value={draft.skillTagsText}
        literal
        disabled={disabled}
        onChangeText={(skillTagsText) => onChange({ skillTagsText })}
      />
    </RoleFoldedPart>
  );
}

function MorePart(props: RolePartProps & { readonly roleId: string | null }) {
  const { draft, disabled, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const naming = resolveTemplateTitlePreview({ template: templateFromDraft(draft) });
  const titles = draft.hierarchyRole
    ? CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS[draft.hierarchyRole]
    : undefined;
  const none = { value: NO_CHOICE, label: gt`None` };
  const count = draft.starterPrompt.trim().length.toLocaleString();
  const max = ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS.toLocaleString();
  return (
    <RoleFoldedPart
      title={gt({ context: "heading of the other fields of a role" })`More`}
      summary={gt`Description, starter prompt, titles, child roles`}
    >
      <RoleInputRow
        label={gt`Description`}
        placeholder={gt`What kind of work this role is for`}
        value={draft.description}
        multiline
        disabled={disabled}
        onChangeText={(description) => onChange({ description })}
      />
      <RoleInputRow
        label={gt`Starter prompt`}
        counter={gt`${{ count }} / ${{ max }}`}
        placeholder={gt`Optional guidance for how threads using this role should begin`}
        value={draft.starterPrompt}
        multiline
        disabled={disabled}
        onChangeText={(starterPrompt) => onChange({ starterPrompt })}
      />
      <RoleNote>
        <T>
          Advisory context added to the first turn of a thread. It never changes tools, skills, or
          permissions.
        </T>
      </RoleNote>
      <PartHeading label={gt`Thread naming`} />
      <RoleChoiceRow
        label={gt`Default hierarchy role`}
        value={draft.hierarchyRole ?? NO_CHOICE}
        options={[
          none,
          ...TEMPLATE_HIERARCHY_ROLE_OPTIONS.map(({ value, label }) => ({
            value,
            label: m(label),
          })),
        ]}
        disabled={disabled}
        onSelect={(role) =>
          onChange({
            hierarchyRole:
              TEMPLATE_HIERARCHY_ROLE_OPTIONS.find(({ value }) => value === role)?.value ?? null,
          })
        }
      />
      <RoleNote>
        <T>Gives a thread its title prefix and pattern while these two fields are empty.</T>
      </RoleNote>
      <RoleInputRow
        label={gt`Title prefix`}
        placeholder={titles?.titlePrefix}
        value={draft.titlePrefix}
        disabled={disabled}
        onChangeText={(titlePrefix) => onChange({ titlePrefix })}
      />
      <RoleInputRow
        label={gt`Title pattern`}
        placeholder={
          titles?.titlePattern ?? CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.build?.titlePattern
        }
        value={draft.titlePattern}
        disabled={disabled}
        onChangeText={(titlePattern) => onChange({ titlePattern })}
      />
      {naming.preview ? (
        <RoleNote>{gt`Title preview: ${{ title: naming.preview }}`}</RoleNote>
      ) : null}
      <SettingsSwitchRow
        label={gt`Suppress native provider MCP servers`}
        subtitle={gt`Block MCP servers configured outside Deva Code (such as ~/.claude or config.toml) where the provider supports suppression.`}
        value={draft.suppressNativeMcps}
        disabled={disabled}
        onValueChange={(suppressNativeMcps) => onChange({ suppressNativeMcps })}
      />
      {draft.suppressNativeMcps || !draft.includeNativeSkills ? <ProviderSuppression /> : null}
      <SettingsSwitchRow
        label={gt`Extended workspace tools`}
        subtitle={gt`Show tools for project create and delete, theme, environment preferences, MCP server settings, and attachment upload. Only toolkits this role enables show them. Project and environment changes still require full access.`}
        value={draft.extendedTools}
        disabled={disabled}
        onValueChange={(extendedTools) => onChange({ extendedTools })}
      />
      <RoleChoiceRow
        label={gt`Child role spawning`}
        value={draft.childPolicyKind}
        options={[
          { value: "attenuated", label: gt`Attenuated only (same or narrower)` },
          { value: "all", label: gt`All roles` },
          { value: "explicit", label: gt`Explicit role list` },
        ]}
        disabled={disabled}
        onSelect={(childPolicyKind) => onChange({ childPolicyKind })}
      />
      {draft.childPolicyKind === "explicit" ? (
        <>
          <PartHeading label={gt`Allowed child roles`} />
          {listEnvironmentTemplates(props.settings).map((role) => (
            <SettingsSwitchRow
              key={role.id}
              label={role.name}
              value={draft.explicitChildTemplateIds.includes(role.id)}
              disabled={disabled}
              onValueChange={(on) =>
                onChange({
                  explicitChildTemplateIds: toggled(draft.explicitChildTemplateIds, role.id, on),
                })
              }
            />
          ))}
        </>
      ) : null}
      <RoleChoiceRow
        label={gt`Default role`}
        value={draft.defaultRole ?? NO_CHOICE}
        options={[
          none,
          ...TEMPLATE_ROLE_OPTIONS.map(({ value, label }) => ({ value, label: m(label) })),
        ]}
        disabled={disabled}
        onSelect={(role) =>
          onChange({
            defaultRole: TEMPLATE_ROLE_OPTIONS.find(({ value }) => value === role)?.value ?? null,
          })
        }
      />
      <RoleNote>
        <T>The kind of work of a delegated task. The fallback after a full quota uses it too.</T>
      </RoleNote>
      {props.roleId ? <RoleNote>{gt`Role ID: ${{ id: props.roleId }}`}</RoleNote> : null}
    </RoleFoldedPart>
  );
}

function ProviderSuppression() {
  const gt = useGT();
  const m = useMessages();
  return (
    <>
      <PartHeading label={gt`Provider native suppression parity`} />
      <RoleNote>
        <T>
          Deva toolkits and Deva-managed MCP servers are always enforced server-side. Native CLI
          suppression varies by provider:
        </T>
      </RoleNote>
      {PROVIDER_SUPPRESSION_ORDER.map((driver) => {
        const entry = PROVIDER_TEMPLATE_SUPPRESSION_MATRIX[driver];
        const mcps = m(SUPPRESSION_SUPPORT_LABELS[entry.nativeMcps]);
        const skills = m(SUPPRESSION_SUPPORT_LABELS[entry.nativeSkills]);
        return (
          <View key={driver} accessible className="gap-1 px-4 pb-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground">
              {entry.label}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`MCPs: ${{ status: mcps }}`} · {gt`Skills: ${{ status: skills }}`}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {entry.summary}
            </Text>
          </View>
        );
      })}
    </>
  );
}
