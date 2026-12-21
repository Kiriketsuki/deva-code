import { atomCommandFailureMessage } from "@deva/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderImportApplyResult,
  ProviderImportPreview,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useMessages, Var } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { ProviderImportPanel, type ProviderImportSelection } from "./ProviderImportPanel";

/** Reads the T3 Code data directory on the server host and imports the rows the user selects. */
export function ImportFromT3CodeDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const m = useMessages();
  const canManage = useAtomValue(
    serverEnvironment.providerImportApply.permissionAtom(environmentId),
  );
  // The panel reports a failed call itself, so the command does not toast it.
  const scan = useAtomCommand(serverEnvironment.providerImportPreview, { reportFailure: false });
  const importSelected = useAtomCommand(serverEnvironment.providerImportApply, {
    reportFailure: false,
  });
  const [preview, setPreview] = useState<ProviderImportPreview | null>(null);
  const [result, setResult] = useState<ProviderImportApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"scan" | "apply" | null>(null);
  const [scanCount, setScanCount] = useState(0);

  const runScan = async () => {
    setPending("scan");
    setError(null);
    const settled = await scan({ environmentId, input: {} });
    setPending(null);
    if (settled._tag === "Success") {
      setPreview(settled.value);
      setResult(null);
      setScanCount((count) => count + 1);
    } else {
      setError(atomCommandFailureMessage(settled, m));
    }
  };

  const runApply = async (selection: ProviderImportSelection) => {
    setPending("apply");
    setError(null);
    const settled = await importSelected({
      environmentId,
      input: {
        providerInstanceIds: [...selection.providerInstanceIds],
        usageLimitSourceIds: [...selection.usageLimitSourceIds],
      },
    });
    setPending(null);
    if (settled._tag === "Success") setResult(settled.value);
    else setError(atomCommandFailureMessage(settled, m));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Import from T3 Code</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Copy provider instances and usage limit sources from the T3 Code data directory on{" "}
              <Var>{environmentLabel}</Var>. Secrets move to the secret store of that server and
              never show here.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ProviderImportPanel
            key={scanCount}
            preview={preview}
            result={result}
            error={error}
            pending={pending}
            canManage={canManage}
            onScan={() => void runScan()}
            onApply={(selection) => void runApply(selection)}
          />
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
