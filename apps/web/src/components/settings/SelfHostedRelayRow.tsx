import { useAtomValue } from "@effect/atom-react";
import { ManagedRelay, managedRelaySessionAtom } from "@deva/client-runtime/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { normalizeSecureRelayUrl } from "@deva/shared/relayUrl";
import * as Effect from "effect/Effect";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { runtime } from "../../lib/runtime";
import { relayEnvironmentDiscovery } from "../../state/relay";
import {
  disconnectSelfHostedRelaySession,
  hydrateSelfHostedRelaySession,
  readSelfHostedRelayConfig,
  saveSelfHostedRelayConfig,
} from "../../cloud/selfHostedRelay";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SelfHostedRelayRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const refreshRelayDiscovery = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const removeRelayEnvironments = useAtomCommand(environmentCatalog.removeRelayEnvironments, {
    reportFailure: false,
  });

  const savedConfig = readSelfHostedRelayConfig();
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [isUpdating, setIsUpdating] = useState(false);

  const relayUrlValue = urlDraft ?? savedConfig?.relayUrl ?? "";
  const isConnected = savedConfig !== null && relaySession !== null;

  const handleConnect = async () => {
    const normalizedUrl = normalizeSecureRelayUrl(relayUrlValue);
    const trimmedToken = tokenInput.trim() || savedConfig?.token || "";
    if (!normalizedUrl) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Invalid relay URL`,
          description: gt`Relay URL must use HTTPS (or HTTP on localhost).`,
        }),
      );
      return;
    }
    if (!trimmedToken) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Missing access token`,
          description: gt`Paste a bearer token minted from your self-hosted relay.`,
        }),
      );
      return;
    }
    setIsUpdating(true);
    try {
      const saved = saveSelfHostedRelayConfig({
        relayUrl: normalizedUrl,
        token: trimmedToken,
      });
      if (!saved) {
        setIsUpdating(false);
        return;
      }
      await runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      );
      hydrateSelfHostedRelaySession();
      setUrlDraft(null);
      setTokenInput("");
      void refreshRelayDiscovery(undefined);
    } catch (error) {
      setIsUpdating(false);
      throw error;
    }
    setIsUpdating(false);
  };

  const handleDisconnect = async () => {
    setIsUpdating(true);
    try {
      disconnectSelfHostedRelaySession();
      await Promise.all([
        removeRelayEnvironments(undefined),
        runtime.runPromiseExit(
          ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
        ),
      ]);
      setUrlDraft(null);
      setTokenInput("");
    } catch (error) {
      setIsUpdating(false);
      throw error;
    }
    setIsUpdating(false);
  };

  return (
    <SettingsRow
      {...searchableSetting("self-hosted-relay")}
      title={searchableSetting("self-hosted-relay").title}
      description={gt`Connect to your own Deva Connect VPS relay without a managed account.`}
      status={
        isConnected ? (
          <Badge variant="success">
            <T>Connected</T>
          </Badge>
        ) : (
          <Badge variant="secondary">
            <T>Not configured</T>
          </Badge>
        )
      }
    >
      <div className="space-y-3">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground">
              <T>Relay URL</T>
            </label>
            <Input
              type="url"
              value={relayUrlValue}
              placeholder="https://relay.example.com"
              onChange={(event) => setUrlDraft(event.target.value)}
              disabled={isUpdating}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground">
              <T>Access token</T>
            </label>
            <Input
              type="password"
              value={tokenInput}
              placeholder={
                savedConfig ? gt`Saved (enter a new token to replace)` : gt`Paste bearer JWT`
              }
              onChange={(event) => setTokenInput(event.target.value)}
              disabled={isUpdating}
            />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          {savedConfig ? (
            <Button
              variant="outline"
              size="compact"
              disabled={isUpdating}
              onClick={() => void handleDisconnect()}
            >
              <T>Disconnect</T>
            </Button>
          ) : null}
          <Button
            size="compact"
            disabled={isUpdating || relayUrlValue.trim().length === 0}
            onClick={() => void handleConnect()}
          >
            <T>Connect</T>
          </Button>
        </div>
      </div>
    </SettingsRow>
  );
}
