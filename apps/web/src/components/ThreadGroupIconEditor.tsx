import type { ProjectIconOverride } from "@deva/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ThreadGroupIcon } from "./ProjectFavicon";
import {
  initialProjectIconDraft,
  ProjectIconPicker,
  projectIconFromDraft,
} from "./settings/ProjectIconPickerDialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { textDirection } from "~/textDirection";

export interface ThreadGroupParentOption {
  readonly id: string;
  readonly label: string;
}

const NO_PARENT_VALUE = "__none__";

/** The Edit group fields. `onIconChange` gets null while the draft is not a valid icon. */
export default function ThreadGroupIconEditor(props: {
  name: string;
  onNameChange: (name: string) => void;
  fallbackName: string;
  icon: ProjectIconOverride | null | undefined;
  onIconChange: (icon: ProjectIconOverride | null | undefined) => void;
  parentGroupId?: string | null | undefined;
  onParentGroupIdChange?: ((parentGroupId: string | null) => void) | undefined;
  parentOptions?: ReadonlyArray<ThreadGroupParentOption> | undefined;
  count: number;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(() => initialProjectIconDraft(props.icon, props.fallbackName));
  const previewName = props.name.trim() || props.fallbackName;
  const parentOptions = props.parentOptions ?? [];
  const selectedParentValue = props.parentGroupId ?? NO_PARENT_VALUE;
  const selectedParentLabel =
    props.parentGroupId != null
      ? (parentOptions.find((option) => option.id === props.parentGroupId)?.label ??
        gt`None (top-level)`)
      : gt`None (top-level)`;
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="thread-group-name">
          <T>Name</T>
        </Label>
        <Input
          id="thread-group-name"
          autoFocus
          value={props.name}
          maxLength={80}
          autoComplete="off"
          aria-invalid={props.name.trim() === ""}
          onChange={(event) => props.onNameChange(event.currentTarget.value)}
        />
      </div>
      {props.onParentGroupIdChange !== undefined ? (
        <div className="space-y-1.5">
          <Label htmlFor="thread-group-parent">
            <T>Parent group</T>
          </Label>
          <div className="w-full">
            <Select
              value={selectedParentValue}
              onValueChange={(value) => {
                props.onParentGroupIdChange?.(
                  value === null || value === NO_PARENT_VALUE ? null : value,
                );
              }}
            >
              <SelectTrigger id="thread-group-parent" size="sm" aria-label={gt`Parent group`}>
                <SelectValue>{selectedParentLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                <SelectItem value={NO_PARENT_VALUE}>{gt`None (top-level)`}</SelectItem>
                {parentOptions.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      ) : null}
      <ProjectIconPicker
        draft={draft}
        savedIcon={props.icon?.kind === "lucide" ? props.icon.name : null}
        onDraftChange={(next) => {
          setDraft(next);
          props.onIconChange(projectIconFromDraft(next));
        }}
        preview={
          <div className="space-y-1.5">
            <div className="flex h-6 items-center justify-between">
              <Label render={<div />}>
                <T>Preview</T>
              </Label>
              {props.icon !== undefined ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-destructive"
                  onClick={() => props.onIconChange(undefined)}
                >
                  <T>Remove icon</T>
                </Button>
              ) : null}
            </div>
            <div
              aria-hidden
              className="flex h-9 items-center gap-2 rounded-lg border border-border/60 px-2 text-sm font-medium"
            >
              {props.icon ? (
                <ThreadGroupIcon icon={props.icon} className="size-4 shrink-0" />
              ) : null}
              <span className="min-w-0 flex-1 truncate" dir={textDirection(previewName)}>
                {previewName}
              </span>
              <span className="text-xs font-normal text-secondary-label tabular-nums">
                {props.count}
              </span>
            </div>
          </div>
        }
      />
    </div>
  );
}
