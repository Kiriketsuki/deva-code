import {
  AuthSettingsWriteScope,
  DecisionRoutingMode,
  DekideProviderKind,
  type DecisionEngineTier,
  type DecisionEngineSettingsPatch,
  type DecisionEngineStatusResult,
  type EnvironmentId,
} from "@deva/contracts";
import {
  routingCascade,
  moveRoutingTier,
  routingLimits,
  routingNumberPatch,
} from "@deva/client-runtime/routing";
import { useEffect, useEffectEvent, useState } from "react";
import { useEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { useScopedSettings } from "./useScopedSettings";
import { SettingsSection, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function DecisionEngineSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { scope, environment } = useSettingsScope();
  if (scope.kind !== "environment" || !environment?.serverConfig)
    return (
      <SettingsSection {...setting("decision-engine")}>
        <SettingsScopeNotice target="environment">{gt`Choose one environment to configure thread routing.`}</SettingsScopeNotice>
      </SettingsSection>
    );
  return <RoutingForm key={environment.environmentId} environmentId={environment.environmentId} />;
}

function RoutingForm({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const saved = useScopedSettings((s) => s.decisionEngine);
  const sources = useSecretSources(environmentId);
  const canRead = useAtomValue(
    serverEnvironment.decisionEngineStatus.permissionAtom(environmentId),
  );
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManage = useAtomValue(
    serverEnvironment.decisionEngineTestConnection.permissionAtom(environmentId),
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: true });
  const [draft, setDraft] = useState<DecisionEngineSettingsPatch>({});
  const [saving, setSaving] = useState(false);
  const values = { ...saved, ...draft };
  const dirty = Object.keys(draft).length > 0;
  const patch = (change: DecisionEngineSettingsPatch) =>
    setDraft((prev) => ({ ...prev, ...change }));
  const [status, setStatus] = useState<DecisionEngineStatusResult | null>(null);
  const [request, refresh] = useState({ environmentId, input: undefined });
  const [result, setResult] = useState("");
  const [testing, setTesting] = useState(false);
  const read = useAtomCommand(serverEnvironment.decisionEngineStatus, { reportFailure: false });
  const test = useAtomCommand(serverEnvironment.decisionEngineTestConnection, {
    reportFailure: false,
  });
  const requestStatus = useEffectEvent((target: typeof request, signal: AbortSignal) =>
    read(target, { signal }),
  );
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- refresh the remote calibration snapshot after saves and connection tests
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    void requestStatus(request, controller.signal).then((response) => {
      if (!controller.signal.aborted)
        setStatus(response._tag === "Success" ? response.value : null);
    });
    return () => controller.abort();
  }, [canRead, request]);
  const check = async (tier: DecisionEngineTier) => {
    if (!canManage || testing) return;
    setTesting(true);
    const response = await test({ environmentId, input: { tier } });
    setTesting(false);
    const name = tiers[tier];
    if (response._tag === "Failure") setResult(gt`Connection test failed`);
    else {
      const message = response.value.ok
        ? gt`Connection succeeded`
        : response.value.message === "Tier is not configured."
          ? gt`Not configured`
          : gt`Connection failed`;
      setResult(gt`${{ name }} · ${{ message }} · ${{ ms: response.value.latencyMs }} ms`);
    }
    refresh({ environmentId, input: undefined });
  };
  const tiers = {
    dekide: gt`deKide`,
    localLlm: gt`Local LLM`,
    textGeneration: gt`Text generation`,
    deterministic: gt`Deterministic`,
  };
  const order = routingCascade(values.cascadeOrder);
  const modes = { off: gt`Off`, suggest: gt`Suggest only`, auto: gt`Auto-route` };
  const providers = { gemini: gt`Gemini Decision 1`, typesafe: gt`TypeSafe Jev` };
  const numbers = {
    confidenceThreshold: gt`Confidence threshold (%)`,
    scopeThreshold: gt`Companion scope threshold (%)`,
    timeoutMs: gt`Fail-open timeout (ms)`,
    cooldownSeconds: gt`Circuit breaker cooldown (s)`,
  };
  const privacy = gt`On the Gemini free tier, private and unverified repositories skip deKide and use the next tier. Enable only for a paid account.`;
  const stats = status?.stats;
  const summary =
    stats &&
    gt`Decisions ${{ total: stats.total }} · Accepted ${{ accepted: stats.accepted }} · Overridden ${{ overridden: stats.overridden }} · Dismissed ${{ dismissed: stats.dismissed }} · Undone ${{ undone: stats.undone }} · Accept rate ${{ rate: Math.round(stats.acceptRate * 100) }}%`;
  const save = async () => {
    if ((!canWrite && !canManage) || saving || !dirty) return;
    setSaving(true);
    const response = await update({ environmentId, input: { patch: { decisionEngine: draft } } });
    setSaving(false);
    if (response._tag === "Success") {
      setDraft({});
      setResult("");
      refresh({ environmentId, input: undefined });
    }
  };
  const secret = (key: "dekideApiKey" | "localApiKey", title: string) => {
    const existing = saved[key];
    return (
      <SettingsRow
        title={title}
        control={
          <div className="flex items-center gap-2">
            <SecretSourceInput
              disabled={!canManage}
              size="sm"
              aria-label={title}
              environmentId={environmentId}
              sources={sources}
              configured={
                Boolean(existing) && typeof existing === "string" && draft[key] === undefined
              }
              value={draft[key] ?? (typeof existing === "string" ? "" : existing)}
              onChange={(e) => patch({ [key]: e.target.value })}
              onSecretChange={(value) => patch({ [key]: value ?? "" })}
            />
            {existing && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => patch({ [key]: "" })}
                disabled={!canManage}
              >{gt`Clear`}</Button>
            )}
          </div>
        }
      />
    );
  };
  const field = (
    key: "dekideModel" | "localModel" | "localEndpointUrl" | "dekideEndpoint",
    title: string,
  ) => (
    <SettingsRow
      title={title}
      control={
        <Input
          disabled={!canManage}
          aria-label={title}
          size="sm"
          spellCheck={false}
          value={values[key]}
          onChange={(e) => patch({ [key]: e.target.value })}
        />
      }
    />
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={saving || testing} className="grid min-w-0 gap-5">
        <SettingsSection {...setting("decision-engine")}>
          <SettingsRow
            title={gt`Routing mode`}
            description={gt`Routing evaluates unsent prompts. Only calibrated decisions can route automatically.`}
            control={
              <div className="flex flex-wrap gap-1">
                {DecisionRoutingMode.literals.map((mode) => (
                  <Button
                    key={mode}
                    disabled={!canWrite}
                    type="button"
                    size="xs"
                    variant={values.mode === mode ? "default" : "outline"}
                    aria-pressed={values.mode === mode}
                    onClick={() => patch({ mode })}
                  >
                    {modes[mode]}
                  </Button>
                ))}
              </div>
            }
          />
          {order.map((tier, i) => {
            const state = canRead && status?.tiers.find((t) => t.tier === tier);
            const detail = !state
              ? ""
              : state.cooldownRemainingMs > 0
                ? gt`Cooldown ${{ seconds: Math.ceil(state.cooldownRemainingMs / 1000) }} s`
                : state.configured
                  ? gt`Configured`
                  : gt`Not configured`;
            const name = tiers[tier];
            return (
              <SettingsRow
                key={tier}
                title={name}
                description={detail}
                control={
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!canManage || dirty}
                      onClick={() => void check(tier)}
                    >{gt`Test connection`}</Button>
                    {([-1, 1] as const).map((offset) => (
                      <Button
                        key={offset}
                        type="button"
                        size="xs"
                        variant="outline"
                        aria-label={
                          offset === -1
                            ? gt`Move ${{ name }} up in cascade order`
                            : gt`Move ${{ name }} down in cascade order`
                        }
                        disabled={!canManage || !order[i + offset]}
                        onClick={() => patch({ cascadeOrder: moveRoutingTier(order, i, offset) })}
                      >
                        {offset === -1 ? "↑" : "↓"}
                      </Button>
                    ))}
                  </div>
                }
              />
            );
          })}
          <div role="status" className="grid gap-1 px-4 py-3 text-xs text-muted-foreground">
            {canRead && (summary ?? gt`Status unavailable`)}
            {result && <p>{result}</p>}
          </div>
        </SettingsSection>
        <SettingsSection title={tiers.dekide}>
          <SettingsRow
            title={gt`Routing provider`}
            control={
              <div className="flex flex-wrap gap-1">
                {DekideProviderKind.literals.map((dekideProvider) => (
                  <Button
                    type="button"
                    size="xs"
                    key={dekideProvider}
                    disabled={!canManage}
                    variant={values.dekideProvider === dekideProvider ? "default" : "outline"}
                    aria-pressed={values.dekideProvider === dekideProvider}
                    onClick={() => patch({ dekideProvider })}
                  >
                    {providers[dekideProvider]}
                  </Button>
                ))}
              </div>
            }
          />
          {field("dekideModel", gt`deKide model`)}
          {field("dekideEndpoint", gt`Custom endpoint (optional)`)}
          {secret("dekideApiKey", gt`deKide API key`)}
          <SettingsRow
            title={gt`Google AI Ultra / Paid Tier`}
            description={privacy}
            control={
              <Switch
                disabled={!canManage}
                aria-label={gt`Google AI Ultra / Paid Tier`}
                checked={values.dekidePaidTier}
                onCheckedChange={(dekidePaidTier) => patch({ dekidePaidTier })}
              />
            }
          />
        </SettingsSection>
        <SettingsSection title={gt`Local LLM (OpenAI compatible)`}>
          {field("localEndpointUrl", gt`Endpoint URL`)}
          {field("localModel", gt`Local model`)}
          {secret("localApiKey", gt`Local API key (optional)`)}
          <SettingsRow
            title={gt`Use logprobs`}
            control={
              <Switch
                disabled={!canManage}
                aria-label={gt`Use logprobs`}
                checked={values.localUseLogprobs}
                onCheckedChange={(localUseLogprobs) => patch({ localUseLogprobs })}
              />
            }
          />
        </SettingsSection>
        <SettingsSection {...setting("routing-safety")}>
          {Object.entries(routingLimits).map(([field, [min, max, scale]]) => {
            const key = field as keyof typeof routingLimits;
            const title = numbers[key];
            const value = Math.round(values[key] * scale);
            return (
              <SettingsRow
                key={key}
                title={title}
                control={
                  <label className="flex items-center gap-3 text-xs tabular-nums">
                    {value}
                    <input
                      type="range"
                      disabled={!canWrite}
                      aria-label={title}
                      min={min}
                      max={max}
                      value={value}
                      onChange={(e) => patch(routingNumberPatch(key, e.target.value) ?? {})}
                    />
                  </label>
                }
              />
            );
          })}
        </SettingsSection>
        <div className="flex items-center justify-end gap-2">
          {dirty && (
            <span className="text-xs text-muted-foreground">{gt`Save changes before testing.`}</span>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={!dirty}
            onClick={() => setDraft({})}
          >{gt`Cancel`}</Button>
          <Button type="submit" disabled={!dirty}>{gt`Save changes`}</Button>
        </div>
      </fieldset>
    </form>
  );
}
