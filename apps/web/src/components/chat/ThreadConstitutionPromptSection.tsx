import { T, useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { Textarea } from "../ui/textarea";
import { PromptLineDiff } from "./PromptLineDiff";
import { ConstitutionDisclosureTrigger } from "./ThreadConstitutionAuthoritySection";

export interface ThreadConstitutionPromptSectionProps {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly promptRevision: number;
  /** The prompt the next save renders when the draft picks another role. */
  readonly pendingRolePrompt: string | null;
  readonly currentDefault: string;
  readonly defaultChanged: boolean;
  readonly canEdit: boolean;
  readonly canSync: boolean;
  /** Sync replaces the saved snapshot, so local prompt edits must be saved or reverted first. */
  readonly syncBlocked: boolean;
  readonly busy: boolean;
  /** Settles after each result. The drawer behind the dialog shows a failure. */
  readonly onSync: () => Promise<void>;
}

export function ThreadConstitutionPromptSection({
  value,
  onChange,
  promptRevision,
  pendingRolePrompt,
  currentDefault,
  defaultChanged,
  canEdit,
  canSync,
  syncBlocked,
  busy,
  onSync,
}: ThreadConstitutionPromptSectionProps) {
  const gt = useGT();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const handleConfirm = async () => {
    setSyncing(true);
    await onSync();
    setSyncing(false);
    setConfirmOpen(false);
  };

  return (
    <section data-constitution-prompt-section>
      <Collapsible>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ConstitutionDisclosureTrigger>
              <T>Role prompt</T>
            </ConstitutionDisclosureTrigger>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant="outline">
                {gt`prompt rev ${{ revision: String(promptRevision) }}`}
              </Badge>
              {defaultChanged ? (
                <Badge size="sm" variant="warning" data-default-changed>
                  <T>Default changed</T>
                </Badge>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={!canSync || syncBlocked || busy || pendingRolePrompt !== null}
                onClick={() => setConfirmOpen(true)}
              >
                <RefreshCwIcon aria-hidden />
                <T>Sync from default</T>
              </Button>
            </div>
          </div>
          <CollapsiblePanel>
            <div className="flex flex-col gap-2">
              {pendingRolePrompt !== null ? (
                <p
                  data-pending-role-prompt
                  className="whitespace-pre-wrap wrap-anywhere rounded-lg border border-border/70 bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground"
                >
                  {pendingRolePrompt}
                </p>
              ) : (
                <Textarea
                  id="thread-constitution-prompt"
                  aria-label={gt`Role prompt`}
                  rows={5}
                  value={value}
                  disabled={!canEdit || busy}
                  placeholder={gt`This role has no prompt.`}
                  onChange={(event) => onChange(event.target.value)}
                />
              )}
              <p className="text-xs text-muted-foreground">
                <T>
                  The thread keeps its own copy of the role prompt. A later change to the default
                  reaches it only when you sync.
                </T>
              </p>
            </div>
          </CollapsiblePanel>
        </div>
      </Collapsible>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => setConfirmOpen(open)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Sync the role prompt from its default?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>This replaces the thread&apos;s Role prompt. The next turn uses the new text.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6">
            <PromptLineDiff before={value} after={currentDefault} className="max-h-72" />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button size="sm" disabled={syncing} onClick={() => void handleConfirm()}>
              {syncing ? <T>Syncing…</T> : <T context="verb, confirms the prompt sync">Sync</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
