import {
  groupRepositoryReadErrors,
  repositoryReadErrorReason,
  repositoryReadErrorTitle,
  tokenStep,
  VISIBLE_REPOSITORY_READ_ERRORS,
  type RepositoryReadError,
  type RepositoryReadErrorGroup,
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

function RepositoryReadErrorLine(props: {
  readonly group: RepositoryReadErrorGroup;
  readonly environment: string;
}) {
  const { group, environment } = props;
  const resolve = useMessages();
  const [expanded, setExpanded] = useState(false);
  const title = repositoryReadErrorTitle(group, environment, resolve);
  const step = useNextStep(group, environment);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        className="min-h-12 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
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
      {expanded ? (
        <View className="gap-2 pb-3 pl-12 pr-4">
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
}) {
  const gt = useGT();
  const [showsAll, setShowsAll] = useState(false);
  const groups = groupRepositoryReadErrors(props.errors);
  if (groups.length === 0) return null;
  const hidden = groups.length > VISIBLE_REPOSITORY_READ_ERRORS && !showsAll;
  const count = groups.length;
  return (
    <View className="py-2">
      {(hidden ? groups.slice(0, VISIBLE_REPOSITORY_READ_ERRORS) : groups).map((group) => (
        <RepositoryReadErrorLine
          key={group.key}
          group={group}
          environment={
            props.environmentLabels.get(group.environmentId) ||
            gt({ context: "fallback name for a server" })`Environment`
          }
        />
      ))}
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
