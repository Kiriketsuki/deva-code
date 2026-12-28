import {
  countRoleThreads,
  listOwnRoles,
  planRoleDelete,
  type OwnRole,
} from "@deva/client-runtime/state/constitution-settings";
import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  isBuiltInEnvironmentTemplateId,
  type EnvironmentId,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { useContext, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { DialogFooter, DialogHeader, DialogPanel, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

/** Takes the place of the role in its dialog. It says who uses the role and what they lose. */
export function DeleteRoleQuestion({
  environmentId,
  role: opened,
  onCancel,
  onDeleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly role: OwnRole;
  readonly onCancel: () => void;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const settingsAtom = serverEnvironment.settingsValueAtom(environmentId);
  const settings = useAtomValue(settingsAtom);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const threadsLoaded = useEnvironmentShellHasSnapshot(environmentId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Another client can add or delete a half while the question is open, so it shows the live role.
  const live = settings ? listOwnRoles(settings).find((entry) => entry.id === opened.id) : opened;
  const role = live ?? opened;
  const gone = live === undefined && !busy;
  const count =
    settings !== null && threadsLoaded
      ? countRoleThreads(threads, environmentId, settings, role.id)
      : null;
  const builtInTools =
    role.tools && isBuiltInEnvironmentTemplateId(role.id)
      ? BUILTIN_ENVIRONMENT_TEMPLATES[role.id].name
      : null;
  const inProjects = Object.values(settings?.projectSettingsOverrides ?? {}).some(
    (project) => project.defaultEnvironmentTemplateId === role.id,
  );
  const defaultNote = !role.tools
    ? null
    : settings?.defaultEnvironmentTemplateId === role.id
      ? gt`New threads start with this role now. They then start as Default.`
      : inProjects
        ? gt`New threads of a project start with this role now. They then start with the role of the machine.`
        : null;

  const confirm = async () => {
    const plan = planRoleDelete(registry.get(settingsAtom), role);
    if ("refused" in plan) {
      setFailure(
        plan.refused === "changed"
          ? gt`Somebody changed this role just now. Read the question again. Nothing was deleted.`
          : gt`The settings of this machine are not loaded yet. Nothing was deleted.`,
      );
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = await save({ environmentId, input: { patch: plan.patch } });
    setBusy(false);
    if (result._tag === "Failure") {
      setFailure(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    onDeleted();
    toastManager.add({ type: "success", title: gt`Deleted role ${{ name: role.name }}` });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Delete ${{ name: role.name }}?`}</DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <p className="text-sm font-medium" data-role-thread-count>
          {gone
            ? gt`Somebody already deleted this role.`
            : count === null
              ? gt`The threads of this machine are not loaded yet, so their number is not known.`
              : count.total === 0
                ? gt`No thread uses this role.`
                : gt`${plural(
                    { total: count.total },
                    {
                      one: part`${{ total: count.total }} thread uses this role.`,
                      other: part`${{ total: count.total }} threads use this role.`,
                    },
                  )} ${plural(
                    { open: count.open },
                    {
                      "=0": "None of them is open.",
                      one: part`${{ open: count.open }} of them is open.`,
                      other: part`${{ open: count.open }} of them are open.`,
                    },
                  )}`}
        </p>
        {gone || count?.total === 0 ? null : (
          <ul className="list-disc space-y-1 ps-5 text-sm text-muted-foreground">
            {role.permissions && count?.withPermissions !== 0 ? (
              <li>
                {count === null
                  ? gt`A thread without its role may not write, merge or start threads. Somebody must give it another role first.`
                  : gt`${plural(
                      { threads: count.withPermissions },
                      {
                        one: part`${{ threads: count.withPermissions }} thread may then not write, merge or start threads. Somebody must give it another role first.`,
                        other: part`${{ threads: count.withPermissions }} threads may then not write, merge or start threads. Somebody must give them another role first.`,
                      },
                    )}`}
              </li>
            ) : null}
            {role.tools && count?.withTools !== 0 ? (
              <li>
                {count === null
                  ? gt`The threads lose the tools and skills of this role.`
                  : gt`${plural(
                      { threads: count.withTools },
                      {
                        one: part`${{ threads: count.withTools }} thread loses the tools and skills of this role.`,
                        other: part`${{ threads: count.withTools }} threads lose the tools and skills of this role.`,
                      },
                    )}`}{" "}
                {builtInTools === null
                  ? gt`The default ones take their place.`
                  : gt`The default ones or those of the built-in role ${{ name: builtInTools }} take their place.`}
              </li>
            ) : null}
          </ul>
        )}
        {gone ? null : (
          <p className="text-sm text-muted-foreground">
            {defaultNote} <T>You cannot undo the deletion.</T>
          </p>
        )}
        {failure ? (
          <p role="alert" className="text-xs text-destructive">
            {failure}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter className="flex-row">
        <Button variant="outline" className="max-sm:flex-1" disabled={busy} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button
          variant="destructive"
          className="max-sm:flex-1"
          disabled={busy || gone}
          onClick={() => void confirm()}
        >
          {busy && <Spinner size="sm" />}
          <T>Delete role</T>
        </Button>
      </DialogFooter>
    </>
  );
}
