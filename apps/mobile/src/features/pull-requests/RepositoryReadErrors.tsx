import {
  canFindAccountForGroup,
  createRepositoryAccountFixActions,
  groupRepositoryReadErrors,
  hasActiveAccountUndo,
  isResolvedAccountFixState,
  reconcileAccountFixStates,
  repositoryAccountFixMessage,
  repositoryReadErrorOwnerKey,
  repositoryReadErrorReason,
  repositoryReadErrorTitle,
  splitRepositoryReadErrorGroups,
  tokenStep,
  VISIBLE_REPOSITORY_READ_ERRORS,
  type RepositoryAccountFix,
  type RepositoryAccountFixState,
  type RepositoryReadError,
  type RepositoryReadErrorGroup,
  type ResolvedRepositoryAccountFixState,
} from "@deva/client-runtime/repository-read-errors";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

/** The phone has no page for the account rules, so its steps are a sign-in there or the web app. */
function useNextStep(group: RepositoryReadErrorGroup, environment: string): string | null {
  const gt = useGT();
  const resolve = useMessages();
  const { host, owner } = group;
  if (group.reason === "single-sign-on") {
    return gt`Authorize the account on the website of the organization, then refresh the list.`;
  }
  if (group.reason !== "no-access" && group.reason !== "signed-out") return null;
  if (group.usesToken) return tokenStep(environment, resolve);
  if (group.choosesAccount && owner !== null) {
    return gt`Sign in on ${{ environment }} with an account that can see them, or choose the account for ${{ owner }} in the web app.`;
  }
  return host === null
    ? gt`Sign in on ${{ environment }} with an account that can see them.`
    : gt`Sign in to ${{ host }} on ${{ environment }} with an account that can see them.`;
}

function ResolvedAccountLine(props: {
  readonly state: ResolvedRepositoryAccountFixState;
  readonly onUndo: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { state, onUndo } = props;
  const canUndo = state.status === "saved" || state.status === "undoing";
  const undoing = state.status === "undoing";
  return (
    <View className="flex-row flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
      <View className="min-w-0 flex-1 flex-row items-center gap-3">
        <SymbolView name="checkmark.circle" size={18} tintColorClassName="accent-icon" />
        <Text selectable className="min-w-0 flex-1 text-sm text-foreground">
          {repositoryAccountFixMessage(state, resolve)}
        </Text>
      </View>
      {canUndo ? (
        <Button
          size="compact"
          tone="secondary"
          label={undoing ? gt`Undoing…` : gt`Undo`}
          loading={undoing}
          onPress={onUndo}
        />
      ) : null}
    </View>
  );
}

function RepositoryReadErrorLine(props: {
  readonly group: RepositoryReadErrorGroup;
  readonly environment: string;
  readonly canFind: boolean;
  readonly fixState: RepositoryAccountFixState | undefined;
  readonly onFind: () => void;
  readonly onConfirmReplace: () => void;
}) {
  const { group, environment, canFind, fixState, onFind, onConfirmReplace } = props;
  const gt = useGT();
  const resolve = useMessages();
  const [expanded, setExpanded] = useState(false);
  const title = repositoryReadErrorTitle(group, environment, resolve);
  const step = useNextStep(group, environment);
  const inlineState = isResolvedAccountFixState(fixState) ? undefined : fixState;
  const finding = inlineState?.status === "finding";
  const showFindButton =
    canFind &&
    !hasActiveAccountUndo(fixState) &&
    (inlineState === undefined ||
      inlineState.status === "finding" ||
      inlineState.status === "failed");
  const showConfirmButton =
    inlineState?.status === "existing-rule" || inlineState?.status === "applying";
  const applying = inlineState?.status === "applying";
  const answer =
    inlineState === undefined ? null : repositoryAccountFixMessage(inlineState, resolve);

  return (
    <View className="px-4 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        className="min-h-11 flex-row items-center gap-3 py-1 active:opacity-70"
      >
        <SymbolView
          name="exclamationmark.triangle"
          size={18}
          tintColorClassName="accent-icon-muted"
        />
        <Text className="min-w-0 flex-1 text-sm text-foreground-muted">{title}</Text>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={11}
          tintColorClassName="accent-icon-muted"
        />
      </Pressable>
      {answer !== null || showFindButton || showConfirmButton ? (
        <View className="mt-1.5 gap-2 pl-[30px]">
          {answer === null ? null : (
            <Text selectable className="text-sm text-foreground-muted">
              {answer}
            </Text>
          )}
          {showFindButton ? (
            <Button
              size="compact"
              tone="secondary"
              label={finding ? gt`Finding account…` : gt`Find the right account`}
              loading={finding}
              onPress={onFind}
            />
          ) : showConfirmButton ? (
            <Button
              size="compact"
              tone="secondary"
              label={applying ? gt`Saving…` : gt`Use ${{ account: inlineState.account }}`}
              loading={applying}
              onPress={onConfirmReplace}
            />
          ) : null}
        </View>
      ) : null}
      {expanded ? (
        <View className="mt-2 gap-2 pb-1 pl-[30px]">
          <Text selectable className="text-sm text-foreground-muted">
            {repositoryReadErrorReason(group, resolve)}
          </Text>
          {step === null ? null : (
            <Text selectable className="text-sm text-foreground-muted">
              {step}
            </Text>
          )}
          {group.names.length === 0 ? null : (
            <Text selectable className="text-sm text-foreground">
              {group.names.join("\n")}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** What the list could not read, for the end of the list: it never pushes a row off the screen. */
export function RepositoryReadErrors(props: {
  readonly errors: ReadonlyArray<RepositoryReadError>;
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly accountFix?: RepositoryAccountFix;
  readonly refreshing?: boolean;
}) {
  const gt = useGT();
  const [showsAll, setShowsAll] = useState(false);
  const [fixStates, setFixStates] = useState<ReadonlyMap<string, RepositoryAccountFixState>>(
    () => new Map(),
  );
  const groups = groupRepositoryReadErrors(props.errors);

  const reconciled = reconcileAccountFixStates(fixStates, groups, props.refreshing);
  if (reconciled !== fixStates) {
    setFixStates(reconciled);
  }

  const { activeGroups, resolvedEntries } = splitRepositoryReadErrorGroups(groups, reconciled);
  if (activeGroups.length === 0 && resolvedEntries.length === 0) return null;

  const actions = createRepositoryAccountFixActions({
    accountFix: props.accountFix,
    getFixState: (ownerKey) => reconciled.get(ownerKey),
    setFixState: (ownerKey, next) => {
      setFixStates((current) => {
        const updated = new Map(current);
        if (next === null) updated.delete(ownerKey);
        else updated.set(ownerKey, next);
        return updated;
      });
    },
  });

  const hidden = activeGroups.length > VISIBLE_REPOSITORY_READ_ERRORS && !showsAll;
  const count = activeGroups.length;
  return (
    <View className="py-2">
      {resolvedEntries.map(([ownerKey, state]) => (
        <ResolvedAccountLine
          key={ownerKey}
          state={state}
          onUndo={() => void actions.runUndo(ownerKey)}
        />
      ))}
      {(hidden ? activeGroups.slice(0, VISIBLE_REPOSITORY_READ_ERRORS) : activeGroups).map(
        (group) => {
          const environment =
            props.environmentLabels.get(group.environmentId) ||
            gt({ context: "fallback name for a server" })`Environment`;
          const ownerKey = repositoryReadErrorOwnerKey(group);
          return (
            <RepositoryReadErrorLine
              key={group.key}
              group={group}
              environment={environment}
              canFind={canFindAccountForGroup(
                group,
                props.accountFix?.canFind(group.environmentId) === true,
              )}
              fixState={ownerKey === null ? undefined : reconciled.get(ownerKey)}
              onFind={() => void actions.runFind(group, environment)}
              onConfirmReplace={() => {
                if (ownerKey !== null) void actions.runConfirmReplace(ownerKey);
              }}
            />
          );
        },
      )}
      {hidden ? (
        <View className="items-center py-2">
          <Button
            label={gt`Show all (${{ count }})`}
            accessibilityLabel={gt`Show everything that is not readable`}
            onPress={() => setShowsAll(true)}
          />
        </View>
      ) : null}
    </View>
  );
}
