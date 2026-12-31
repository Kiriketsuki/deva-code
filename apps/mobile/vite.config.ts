import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import { defineConfig, normalizePath } from "vite-plus";
import "vite-plus/test/config";

const reactTests = [
  "src/features/bots/BotWorkspace.test.tsx",
  "src/features/agent-awareness/BackgroundAlertsHost.test.tsx",
  "src/features/threads/useSecurePastedKeys.test.tsx",
  "src/features/browser/LocalPreviewRouteScreen.test.tsx",
  "src/features/threads/useSubmitAfterNativeImages.test.tsx",
  "src/features/threads/useHandoffProject.test.tsx",
  "src/features/threads/git/GitBranchesSheet.test.tsx",
  "src/features/threads/git/GitConfirmSheet.test.tsx",
  "src/features/threads/git/GitCommitSheet.test.tsx",
  "src/features/threads/new-task-flow-provider.test.tsx",
  "src/features/layout/workspace/workspace-tabs-state.test.ts",
  "src/features/layout/workspace/ListSearchToolbar.android.test.tsx",
  "src/state/use-thread-pr.demand.test.tsx",
  "src/features/threads/git/GitBranchesSheet.occupancy.test.tsx",
  "src/features/threads/git/GitBranchesSheet.pagination.test.tsx",
  "src/features/files/useFileTreeEntries.test.tsx",
  "src/features/files/source-file-document.test.ts",
  "src/features/projects/AddProjectScreen.test.ts",
  "src/lib/useMediaVideoPlayback.test.tsx",
  "src/features/pull-requests/usePullRequestEnvironmentFallback.test.tsx",
  "src/lib/filePreview.test.ts",
  "src/features/threads/thread-inspector-navigation.test.tsx",
  "src/features/diffs/nativeReviewDiffSurface.test.tsx",
  "src/features/pull-requests/usePullRequestDiff.test.tsx",
  "src/components/ui/Dialog.android.test.tsx",
  "src/features/pull-requests/usePullRequestList.test.tsx",
  "src/features/pull-requests/RepositoryReadErrors.test.tsx",
  "src/features/pull-requests/PullRequestInlineCommentScreen.test.tsx",
  "src/components/ui/AppBar.android.test.tsx",
  "src/components/ui/AppBar.test.tsx",
  "src/components/ui/Button.android.test.tsx",
  "src/components/ui/Menu.android.test.tsx",
  "src/components/ui/Menu.test.tsx",
  "src/components/ui/Button.test.tsx",
  "src/components/ui/BusyMark.test.tsx",
  "src/components/ui/SearchField.test.tsx",
  "src/components/ui/SecretTextInput.android.test.tsx",
  "src/components/ui/SelectionRow.test.tsx",
  "src/features/files/ZipArchiveView.test.tsx",
  "src/features/files/WorkspaceFileWebPreview.test.tsx",
  "src/features/files/AttachmentDocumentBody.test.tsx",
  "src/features/pull-requests/guide/useReviewGuide.test.tsx",
  "src/features/queues/staticHtmlPage.test.tsx",
  "src/features/settings/ServerPreferences.test.tsx",
  "src/features/settings/EnvironmentIdentity.test.tsx",
  "src/features/settings/MoneyManager.test.tsx",
  "src/features/settings/EnvironmentAccess.test.tsx",
  "src/features/settings/settings-environment-filter.test.tsx",
  "src/features/settings/SettingsServerControlsRouteScreen.test.tsx",
  "src/features/settings/SettingsSkillsRouteScreen.test.tsx",
  "src/features/settings/SettingsStorageRouteScreen.test.tsx",
  "src/features/settings/SettingsTemplatesRouteScreen.test.tsx",
  "src/features/settings/SettingsScheduledTasksRouteScreen.test.tsx",
  "src/features/settings/SettingsProviderAccountsRouteScreen.test.tsx",
  "src/features/settings/components/BranchNamingSettings.test.tsx",
  "src/features/threads/McpSignInSheet.test.tsx",
  "src/features/threads/ThreadMarkdownImage.test.tsx",
  "src/components/ui/FilePreviewSession.test.tsx",
  "src/features/threads/UsageLimitRecoveryCard.test.tsx",
  "src/features/threads/AgentText.test.tsx",
  "src/features/threads/ThreadCommsSheet.test.tsx",
  "src/features/threads/ThreadQuestionsCard.test.tsx",
  "src/features/threads/ThreadQueueControl.test.tsx",
  "src/features/threads/ComposerMergeChip.test.tsx",
  "src/features/threads/ComposerCommandPopover.test.tsx",
  "src/features/home/WorkspaceOverview.test.tsx",
  "src/components/CompactBrandTitle.test.tsx",
  "src/features/threads/ThreadRowLines.test.tsx",
  "src/features/threads/ThreadListRow.test.tsx",
  "src/features/home/ThreadGroupTiles.test.tsx",
  "src/features/home/GroupCardItems.test.tsx",
  "src/features/home/home-scroll-offsets.test.tsx",
  "src/features/home/UpdatesLine.test.tsx",
  "src/features/threads/ThreadListGroupHeader.test.tsx",
  "src/features/home/HomeEmpty.test.tsx",
  "src/features/queues/MergeApprovalNeedsYouCard.test.tsx",
  "src/features/queues/ConstitutionProposalCard.test.tsx",
  "src/features/threads/TuneWithAgent.test.tsx",
  "src/features/queues/QueuesScreen.test.tsx",
  "src/features/queues/VisualArtifactPreview.test.tsx",
  "src/features/threads/ThreadPersistentPrompt.test.tsx",
  "src/features/threads/NewTaskDraftRouteScreen.test.tsx",
  "src/native/NativeHeaderToolbar.test.tsx",
  "src/components/ComposerEditor.ios.test.tsx",
  "src/native/V5StackHeader.ios.test.tsx",
  "src/native/createV5StackNavigator.ios.test.tsx",
  "src/native/useRetryingImageSource.test.tsx",
  "src/state/queries.debounce.test.tsx",
  "src/state/use-vcs-action-state.test.tsx",
  "src/features/terminal/useTerminalExitNavigation.test.tsx",
  "src/features/threads/use-composer-command-menu.select.test.tsx",
  "src/features/threads/ThreadScreenHost.test.tsx",
  "src/features/threads/useThreadList.test.tsx",
  "src/features/threads/useThreadFeedLanding.test.tsx",
  "src/features/home/home-route-visibility.test.tsx",
  "src/features/connection/ConnectionsNewRouteScreen.test.tsx",
  "src/features/keyboard/keyboardControllerState.test.tsx",
  "src/widgets/SubscriptionUsageCoordinator.test.tsx",
];

const sourceRoot = `${normalizePath(NodeURL.fileURLToPath(new URL("./src", import.meta.url)))}/`;
const require = NodeModule.createRequire(import.meta.url);
const babel: {
  transformAsync: (
    code: string,
    options: Record<string, unknown>,
  ) => Promise<{ code?: string | null; map?: object | null } | null>;
} = require("@babel/core");
const babelConfig = require("./babel.config.js")({ cache: () => {} });
const testPlatform = process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios";

export default defineConfig({
  resolve: {
    // gt-react-native loads react-native; its testing entry does not, and renders English with no provider.
    alias: [{ find: /^gt-react-native$/, replacement: "gt-react-native/testing" }],
  },
  test: {
    hookTimeout: 60_000,
    testTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["**/*.test.{ts,tsx,mjs}"],
          exclude: ["**/node_modules/**", ...reactTests],
          setupFiles: [
            "./src/i18n/testing.ts",
            "../../packages/shared/src/testing/longTempDir.ts",
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
      {
        extends: true,
        plugins: [
          {
            name: `mobile-release-react-compiler-${testPlatform}`,
            enforce: "pre",
            async transform(code, id) {
              if (
                !normalizePath(id).startsWith(sourceRoot) ||
                !/\.tsx?$/.test(id) ||
                /\.test\.tsx?$/.test(id)
              ) {
                return;
              }
              const result = await babel.transformAsync(code, {
                ...babelConfig,
                presets: babelConfig.presets.map(([name, options]: [string, object]) => [
                  require.resolve(name),
                  // Vite runs in Node; inline Babel helpers instead of Metro runtime imports.
                  { ...options, enableBabelRuntime: false },
                ]),
                filename: id,
                babelrc: false,
                configFile: false,
                sourceMaps: true,
                caller: {
                  name: "metro",
                  bundler: "metro",
                  platform: testPlatform,
                  isDev: false,
                  isServer: false,
                  isNodeModule: false,
                  supportsStaticESM: true,
                  supportsReactCompiler: true,
                },
              });
              if (result?.code) return { code: result.code, map: result.map };
            },
          },
        ],
        test: {
          name: "react",
          include: reactTests,
          // Native components mock React Native and render through react-dom in these tests.
          environment: "jsdom",
          setupFiles: [
            "./src/i18n/testing.ts",
            "./src/components/ui/testing.tsx",
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
    ],
  },
});
