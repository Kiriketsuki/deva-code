import type { TopologyGraphDirection } from "@deva/client-runtime/state/thread-topology";
import { part, plural, T, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  BotIcon,
  Maximize2Icon,
  MinusIcon,
  OrbitIcon,
  PlusIcon,
} from "lucide-react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";

export type TopologyGraphScope = "active" | "all";

export interface TopologyEnvironmentOption {
  readonly id: string;
  readonly label: string;
}

export interface TopologyGroupOption {
  readonly id: string;
  readonly label: string;
}

export interface ThreadGraphToolbarProps {
  readonly zoomPercent: number;
  readonly canZoomIn: boolean;
  readonly canZoomOut: boolean;
  readonly direction: TopologyGraphDirection;
  readonly scope: TopologyGraphScope;
  readonly showSubagents: boolean;
  readonly environmentId: string | null;
  readonly environmentOptions: ReadonlyArray<TopologyEnvironmentOption>;
  readonly groupId: string | null;
  readonly groupOptions: ReadonlyArray<TopologyGroupOption>;
  readonly visibleThreadCount: number;
  readonly visibleGroupCount: number;
  readonly onFitToView: () => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onDirectionChange: (direction: TopologyGraphDirection) => void;
  readonly onScopeChange: (scope: TopologyGraphScope) => void;
  readonly onShowSubagentsChange: (show: boolean) => void;
  readonly onEnvironmentChange: (environmentId: string | null) => void;
  readonly onGroupChange: (groupId: string | null) => void;
}

const ALL_VALUE = "__all__";

export function ThreadGraphToolbar({
  zoomPercent,
  canZoomIn,
  canZoomOut,
  direction,
  scope,
  showSubagents,
  environmentId,
  environmentOptions,
  groupId,
  groupOptions,
  visibleThreadCount,
  visibleGroupCount,
  onFitToView,
  onZoomIn,
  onZoomOut,
  onDirectionChange,
  onScopeChange,
  onShowSubagentsChange,
  onEnvironmentChange,
  onGroupChange,
}: ThreadGraphToolbarProps) {
  const gt = useGT();
  const showEnvironmentFilter = environmentOptions.length > 1 || environmentId !== null;
  const showGroupFilter = groupOptions.length > 0 || groupId !== null;
  const activeEnvironmentLabel =
    environmentId === null
      ? gt`All environments`
      : (environmentOptions.find((option) => option.id === environmentId)?.label ?? environmentId);
  const activeGroupLabel =
    groupId === null
      ? gt`All groups`
      : (groupOptions.find((option) => option.id === groupId)?.label ?? groupId);

  const countSummary =
    visibleGroupCount > 0
      ? gt`${plural(
          { threads: visibleThreadCount },
          {
            one: part`${{ threads: visibleThreadCount }} thread`,
            other: part`${{ threads: visibleThreadCount }} threads`,
          },
        )} · ${plural(
          { groups: visibleGroupCount },
          {
            one: part`${{ groups: visibleGroupCount }} group`,
            other: part`${{ groups: visibleGroupCount }} groups`,
          },
        )}`
      : gt`${plural(
          { threads: visibleThreadCount },
          {
            one: part`${{ threads: visibleThreadCount }} thread`,
            other: part`${{ threads: visibleThreadCount }} threads`,
          },
        )}`;

  return (
    <div
      data-testid="topology-toolbar"
      className="flex flex-wrap items-center gap-2 border-b bg-background/95 px-3 py-2"
    >
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          variant="outline"
          onClick={onFitToView}
          aria-label={gt`Fit graph to view`}
        >
          <Maximize2Icon />
          <T>Fit</T>
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          onClick={onZoomOut}
          disabled={!canZoomOut}
          aria-label={gt`Zoom out`}
        >
          <MinusIcon />
        </Button>
        <span
          data-testid="topology-zoom-percent"
          className="min-w-11 text-center text-xs font-medium text-muted-foreground tabular-nums"
        >
          {zoomPercent}%
        </span>
        <Button
          size="icon-sm"
          variant="outline"
          onClick={onZoomIn}
          disabled={!canZoomIn}
          aria-label={gt`Zoom in`}
        >
          <PlusIcon />
        </Button>
      </div>

      <ToggleGroup
        aria-label={gt`Graph layout direction`}
        size="segmented"
        value={[direction]}
        onValueChange={(next) => {
          const picked = next[0];
          if (picked === "RADIAL" || picked === "LR" || picked === "TB") {
            onDirectionChange(picked);
          }
        }}
      >
        <Toggle value="RADIAL" aria-label={gt`Radial nexus layout`}>
          <OrbitIcon />
          <T context="graph layout direction: radial rings around a hub">Radial</T>
        </Toggle>
        <Toggle value="LR" aria-label={gt`Left to right layout`}>
          <ArrowRightIcon />
          <T context="graph layout direction: left to right">LR</T>
        </Toggle>
        <Toggle value="TB" aria-label={gt`Top to bottom layout`}>
          <ArrowDownIcon />
          <T context="graph layout direction: top to bottom">TB</T>
        </Toggle>
      </ToggleGroup>

      <ToggleGroup
        aria-label={gt`Graph thread scope`}
        size="segmented"
        value={[scope]}
        onValueChange={(next) => {
          const picked = next[0];
          if (picked === "active" || picked === "all") {
            onScopeChange(picked);
          }
        }}
      >
        <Toggle value="active">
          <T context="graph scope: active threads">Active</T>
        </Toggle>
        <Toggle value="all">
          <T context="graph scope: all non-archived threads">All</T>
        </Toggle>
      </ToggleGroup>

      <Toggle
        variant="outline"
        size="sm"
        pressed={showSubagents}
        onPressedChange={onShowSubagentsChange}
        aria-label={gt`Show provider lookups`}
      >
        <BotIcon />
        <T>Lookups</T>
      </Toggle>

      {showEnvironmentFilter ? (
        <Select
          value={environmentId ?? ALL_VALUE}
          onValueChange={(value) => {
            if (value === null) return;
            onEnvironmentChange(value === ALL_VALUE ? null : value);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto max-w-48"
            aria-label={gt`Filter by environment`}
          >
            <SelectValue>{activeEnvironmentLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={ALL_VALUE}>
              <T>All environments</T>
            </SelectItem>
            {environmentOptions.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      {showGroupFilter ? (
        <Select
          value={groupId ?? ALL_VALUE}
          onValueChange={(value) => {
            if (value === null) return;
            onGroupChange(value === ALL_VALUE ? null : value);
          }}
        >
          <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={gt`Filter by group`}>
            <SelectValue>{activeGroupLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={ALL_VALUE}>
              <T>All groups</T>
            </SelectItem>
            {groupOptions.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      <span
        data-testid="topology-counts"
        className="ms-auto text-xs text-muted-foreground tabular-nums"
      >
        {countSummary}
      </span>
    </div>
  );
}
