import {
  findCustomRoleDefinition,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import type { StandingAuthority } from "@deva/contracts";
import { msg, T, useGT, useMessages, type M, type Msg } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
  keptValueKey,
  type ConstitutionField,
  type KeptConstitutionValue,
} from "@deva/client-runtime/state/kept-constitution-edits";
import { UnsavedTextAlert } from "./ThreadConstitutionDraftAlerts";
import { ORCH_MERGE_MODE_COPY, OWNER_SCOPE_KIND_COPY } from "./ThreadGovernanceFields";
import { resolveThreadRoleLabel } from "./ThreadRolePicker";

const FIELD_COPY: Readonly<Record<ConstitutionField, string | Msg>> = {
  role: msg("Role"),
  threadDoc: msg("Instructions (THREAD.md)"),
  standingAuthority: msg("Decision authority"),
  ownerScope: msg("Owner scope"),
  stakeholders: msg("Stakeholder Owners"),
  promptSnapshot: msg("Role prompt"),
};

const AUTHORITY_COPY: Readonly<Record<StandingAuthority, string | Msg>> = {
  "ask-first": msg("Ask first"),
  "act-and-log": msg("Act on routine and log"),
  autonomous: msg("Decide within limits"),
};

/** The value as text, so the user can read and copy a value that is no free text too. */
function describeKeptValue(
  { field, draft }: KeptConstitutionValue,
  settings: ThreadRoleSettings | null,
  m: M,
): string {
  switch (field) {
    case "role":
      return resolveThreadRoleLabel(
        draft.threadRole,
        m,
        findCustomRoleDefinition(settings, draft.customRoleId)?.name ?? draft.customRoleId,
      );
    case "standingAuthority":
      return m(AUTHORITY_COPY[draft.standingAuthority]);
    case "ownerScope":
      return draft.ownerScope === null
        ? ""
        : [
            `${m(OWNER_SCOPE_KIND_COPY[draft.ownerScope.kind])}: ${draft.ownerScope.target}`,
            ...(draft.ownerScope.paths ?? []),
          ].join("\n");
    case "stakeholders":
      return draft.stakeholders
        .map((edge) => `${edge.ownerThreadId}: ${m(ORCH_MERGE_MODE_COPY[edge.orchMergeMode])}`)
        .join("\n");
    case "threadDoc":
    case "promptSnapshot":
      return draft[field];
  }
}

export interface KeptValueAlertsProps {
  readonly values: ReadonlyArray<KeptConstitutionValue>;
  /** True when the fields are off, so no field holds a newer value. */
  readonly fieldsOff: boolean;
  readonly settings: ThreadRoleSettings | null;
  readonly onDismiss: (value: KeptConstitutionValue) => void;
}

export function KeptValueAlerts({ values, fieldsOff, settings, onDismiss }: KeptValueAlertsProps) {
  const gt = useGT();
  const m = useMessages();
  return values.map((value) => {
    const field = m(FIELD_COPY[value.field]);
    const text = describeKeptValue(value, settings, m);
    return (
      <UnsavedTextAlert
        key={keptValueKey(value)}
        data-kept-constitution-value={value.field}
        title={gt`Earlier edit of ${{ field }}`}
        reason={
          fieldsOff ? (
            <T>This value is not confirmed as saved. You cannot edit the field now.</T>
          ) : (
            <T>This value is not confirmed as saved. The field keeps the newer value.</T>
          )
        }
        hint={
          text.length > 0 ? (
            <T>Copy it if you still need it.</T>
          ) : (
            <T>The earlier edit cleared the field.</T>
          )
        }
        text={text}
        textLabel={gt`Earlier edit of ${{ field }}`}
        copyLabel={gt`Copy the earlier edit of ${{ field }}`}
        dismissLabel={gt`Dismiss the earlier edit of ${{ field }}`}
        onDismiss={() => onDismiss(value)}
      />
    );
  });
}

export function SaveUnconfirmedAlert() {
  return (
    <Alert variant="warning" size="compact">
      <AlertTriangleIcon aria-hidden />
      <AlertTitle>
        <T>Save not confirmed</T>
      </AlertTitle>
      <AlertDescription>
        <T>
          The reply to the last Save did not arrive, and the latest revision that this drawer has
          does not hold your edit. Your edit is still here. Save it again if you still need it.
        </T>
      </AlertDescription>
    </Alert>
  );
}
