import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  HierarchyPolicyRevisionConflict,
  utf8ByteLength,
  type EnvironmentId,
  type HierarchyPolicyTarget,
  type ThreadId,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useState } from "react";
import { hierarchyEnvironment } from "../state/hierarchy";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

const isConflict = Schema.is(HierarchyPolicyRevisionConflict);

export function InheritedPolicyBanner({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    hierarchyEnvironment.inherited({ environmentId, input: { threadId } }),
  );
  if (query.error)
    return (
      <Button
        variant="outline"
        onClick={query.refresh}
      >{gt`Could not load inherited instructions. Retry`}</Button>
    );
  if (!query.data?.entries.length) return null;
  return (
    <section className="grid gap-2 rounded-lg bg-muted p-3 text-sm">
      <h3 className="font-medium">{gt`Inherited instructions`}</h3>
      {query.data.entries.map(({ source, sourceTitle, text }) => (
        <div
          key={source.kind === "group" ? "group:" + source.groupId : "thread:" + source.threadId}
        >
          <div className="text-xs text-muted-foreground">
            {source.kind === "group"
              ? gt`Group · ${{ name: sourceTitle }}`
              : gt`Parent · ${{ name: sourceTitle }}`}
          </div>
          <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
        </div>
      ))}
      {query.data.truncated && (
        <p>{gt`This list shows only the inherited instructions that fit in the size limit.`}</p>
      )}
    </section>
  );
}

export function HierarchyPolicyEditor({
  environmentId,
  target,
  environment = hierarchyEnvironment,
}: {
  environment?: typeof hierarchyEnvironment;
  environmentId: EnvironmentId;
  target: HierarchyPolicyTarget;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(environment.read({ environmentId, input: { target } }));
  const canSet = useAtomValue(environment.set.permissionAtom(environmentId));
  const canClear = useAtomValue(environment.clear.permissionAtom(environmentId));
  const save = useAtomCommand(environment.set, { reportFailure: false });
  const clear = useAtomCommand(environment.clear, { reportFailure: false });
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = query.data;
  const text = draft?.text ?? current?.policy?.text ?? "";
  const bytes = utf8ByteLength(text);
  const disabled = busy || query.isPending || !current || !!query.error;
  const change = async (remove: boolean) => {
    if (!current || disabled) return;
    setBusy(true);
    setError(null);
    const input = { target, expectedRevision: draft?.revision ?? current.revision };
    const result = remove
      ? await clear({ environmentId, input })
      : await save({ environmentId, input: { ...input, text: text.trim() } });
    setBusy(false);
    if (result._tag === "Success") {
      setDraft(null);
      query.refresh();
      return;
    }
    setError(
      isConflict(squashAtomCommandFailure(result))
        ? gt`These child instructions changed elsewhere. Reload the latest version before saving.`
        : gt`Could not update the child instructions. Please try again.`,
    );
  };
  const heading = gt`Child instructions`;
  const label =
    target.kind === "group"
      ? gt`Child instructions for this group`
      : gt`Child instructions for this thread`;
  return (
    <section className="grid gap-2 text-sm">
      <div className="flex justify-between">
        <h3 className="font-medium">{heading}</h3>
        <span
          className="text-xs tabular-nums"
          aria-live="polite"
        >{gt`${{ bytes }} / 600 bytes`}</span>
      </div>
      <Textarea
        aria-label={label}
        rows={3}
        value={text}
        disabled={disabled || !canSet}
        onChange={(e) => {
          if (current)
            setDraft({ text: e.target.value, revision: draft?.revision ?? current.revision });
        }}
      />
      {bytes > 600 && (
        <p role="alert">{gt`Shorten the child instructions to 600 bytes or fewer.`}</p>
      )}
      {(error || query.error) && (
        <div role="alert">
          {error ?? gt`Could not load the child instructions.`}{" "}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setDraft(null);
              setError(null);
              query.refresh();
            }}
          >{gt`Reload child instructions`}</Button>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || !canClear || !current?.policy}
          onClick={() => void change(true)}
        >{gt`Clear child instructions`}</Button>
        <Button
          size="sm"
          disabled={
            disabled ||
            !canSet ||
            !text.trim() ||
            bytes > 600 ||
            text.trim() === current?.policy?.text
          }
          onClick={() => void change(false)}
        >{gt`Save child instructions`}</Button>
      </div>
    </section>
  );
}
