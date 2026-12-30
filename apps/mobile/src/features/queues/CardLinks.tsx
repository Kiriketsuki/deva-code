import {
  cardLinkLabel,
  MAX_CARD_LINKS,
  type CoordinatorCardLink,
  type ScopedThreadRef,
} from "@deva/contracts";
import { StackActions, useNavigation, type NavigationAction } from "@react-navigation/native";
import { createContext, use, useState } from "react";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useQuietThreadShell, useProject } from "../../state/entities";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";

import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";

// Alerts sit above the navigator. Reveal the destination without resolving the request.
export const CardSheetNavigation = createContext<((action: NavigationAction) => void) | undefined>(
  undefined,
);

const icons = {
  pr: PullRequestGlyph.pullRequest,
  issue: "git.issue",
  file: "doc.text",
  thread: "text.bubble",
} as const;

export function CardLinks({
  links,
  thread,
}: {
  links: readonly CoordinatorCardLink[];
  thread: ScopedThreadRef;
}) {
  const gt = useGT();
  const [error, setError] = useState<string | null>(null);
  const sheetNavigation = use(CardSheetNavigation);
  const navigation = useNavigation();
  const dispatch = sheetNavigation ?? navigation.dispatch;
  const openWeb = useNavigateToPullRequest({ dispatch });
  const shell = useQuietThreadShell(thread);
  const { environmentId, threadId } = thread;
  const project = useProject(shell ? { environmentId, projectId: shell.projectId } : null);
  const cwd = shell?.worktreePath ?? project?.workspaceRoot;
  return (
    <View className="flex-row flex-wrap gap-1.5">
      {links.slice(0, MAX_CARD_LINKS).map((link) => {
        const label = cardLinkLabel(link);
        if (!label) return null;
        const { kind, target } = link;
        return (
          <Pressable
            key={kind + target}
            accessibilityRole="link"
            accessibilityLabel={label}
            className="min-h-11 max-w-full flex-row items-center gap-1.5 rounded-lg bg-card-alt px-2.5 active:opacity-70"
            onPress={() => {
              setError(null);
              if (kind === "file") {
                if (!cwd) {
                  setError(gt`Unavailable project`);
                  return;
                }
                dispatch(
                  StackActions.push("ThreadFile", {
                    environmentId,
                    threadId,
                    cwd,
                    path: target.split("/"),
                  }),
                );
              } else if (kind === "thread")
                dispatch(StackActions.push("Thread", { environmentId, threadId: target }));
              else {
                void openWeb(target, shell ? { environmentId, projectId: shell.projectId } : null)
                  .catch(() => false)
                  .then((opened) => {
                    if (!opened) setError(gt`Could not open this address`);
                  });
              }
            }}
          >
            <SymbolView name={icons[kind]} size={15} tintColorClassName="accent-primary-text" />
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              textRole="footnote"
              className="shrink text-primary-text"
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
      {error ? (
        <Text accessibilityRole="alert" textRole="footnote" className="text-destructive">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
