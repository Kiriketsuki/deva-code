import {
  ProjectId,
  ThreadId,
  NonNegativeInt,
  IsoDateTime,
  buildMainMergeGrant,
  ProviderInstanceId,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { serializeComposerMessageForServer } from "./composerContext";

import {
  prepareLocalRestart,
  buildProjectThreadStartTurnInput,
  type ProjectThreadStartTurnSpec,
} from "./projectThreadStartTurn";
import {
  buildDraftToolOverrides,
  extractDraftToolOverrides,
  pinSkillInToolOverrides,
} from "./threadToolOverrides";

it("reads before cancellation and preserves the Constitution on a local restart", async () => {
  const calls: string[] = [];
  const cancel = async () => {
    calls.push("cancel");
    return true;
  };
  const failed = await prepareLocalRestart(async () => null, cancel);
  expect(failed).toBeNull();
  expect(calls).toEqual([]);
  const updatedAt = IsoDateTime.make("2026-12-19T00:00:00.000Z");
  const grant = buildMainMergeGrant("human_only", { updatedAt, updatedBy: "author" });
  const fields = {
    threadRole: "reviewer",
    customRoleId: "custom",
    promptSnapshot: "Review",
    threadDoc: "Check",
    stakeholders: [],
  } as const;
  const result = await prepareLocalRestart(async () => {
    calls.push("read");
    return {
      ...fields,
      threadId: ThreadId.make("old"),
      revision: NonNegativeInt.make(1),
      promptRevision: NonNegativeInt.make(1),
      promptSourceHash: "",
      updatedAt,
      mainMergeGrant: grant,
    };
  }, cancel);
  expect(calls).toEqual(["read", "cancel"]);
  expect(result).toMatchObject({ ...fields, mainMergeGrant: { preset: "human_only" } });
  expect(result?.mainMergeGrant).not.toHaveProperty("updatedBy");
  expect(result).not.toHaveProperty("threadId");
});
describe("project thread title", () => {
  it.each([
    {
      type: "image" as const,
      name: "photo.png",
      mimeType: "image/png",
      text: "![photo.png](deva-context://v1/image/photo)",
      title: "Attached image",
    },
  ])("titles a $type-only message without changing its data", ({ text, title, ...attachment }) => {
    const uploadedAttachments = [{ ...attachment, id: "prepared-attachment", sizeBytes: 3 }];
    const wire = serializeComposerMessageForServer(text, undefined);
    const spec = {
      projectId: ProjectId.make("project"),
      projectCwd: "/workspace",
      threadId: "image-thread",
      commandId: "image-command",
      messageId: "image-message",
      createdAt: "2026-09-04T00:00:00Z",
      ...wire,
      titleText: text,
      uploadedAttachments,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceMode: "local",
      branch: null,
      worktreePath: null,
      startFromOrigin: false,
    } satisfies ProjectThreadStartTurnSpec;
    const input = buildProjectThreadStartTurnInput(spec);

    expect(input.titleSeed).toBe(title);
    for (const titleText of ["Login", "Build: Login", "Fix: Login"]) {
      const named = buildProjectThreadStartTurnInput({
        ...spec,
        titleText,
        titlePrefix: "Build:",
        hierarchyRole: "build",
        constitution: { threadRole: "owner", promptSnapshot: "Lead", threadDoc: "Keep" },
        toolOverrides: { templateId: "owner" },
      });
      expect(named.titleSeed).toBe(titleText === "Login" ? "Build: Login" : titleText);
      expect(named.bootstrap.createThread).toMatchObject({
        title: named.titleSeed,
        hierarchyRole: "build",
        constitution: { threadRole: "owner", promptSnapshot: "Lead", threadDoc: "Keep" },
        toolOverrides: { templateId: "owner" },
      });
    }
    expect(input.bootstrap.createThread.title).toBe(input.titleSeed);
    expect(input.message.attachments).toEqual(uploadedAttachments);
    expect(input.message.text).toBe(wire.text);
    const relaunched = buildProjectThreadStartTurnInput({
      ...spec,
      threadId: "local-relaunch",
      text: input.message.text,
      titleText: input.bootstrap.createThread.title,
    });
    expect(relaunched.titleSeed).toBe(title);
    expect(relaunched.message.text).toBe(wire.text);
    expect(relaunched.message.attachments).toEqual(uploadedAttachments);
  });

  it("starts a worktree of a plain project folder from each repository's default branch", () => {
    const input = buildProjectThreadStartTurnInput({
      projectId: ProjectId.make("project"),
      projectCwd: "/workspace",
      threadId: "thread",
      commandId: "command",
      messageId: "message",
      createdAt: "2026-09-04T00:00:00Z",
      text: "Fix the build",
      uploadedAttachments: [],
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceMode: "worktree",
      branch: null,
      worktreePath: null,
      startFromOrigin: false,
      worktreeRepositories: ["/workspace/api"],
    });

    expect(input.bootstrap.prepareWorktree).toEqual({
      projectCwd: "/workspace",
      baseBranch: "HEAD",
      repositories: [{ path: "/workspace/api" }],
    });
    // The server names an unnamed worktree's branch with the project's naming settings.
    expect(input.bootstrap.prepareWorktree).not.toHaveProperty("branch");
  });

  it("forwards environment template toolOverrides to bootstrap.createThread when set", () => {
    const input = buildProjectThreadStartTurnInput({
      projectId: ProjectId.make("project"),
      projectCwd: "/workspace",
      threadId: "thread-tpl",
      commandId: "command-tpl",
      messageId: "message-tpl",
      createdAt: "2026-09-04T00:00:00Z",
      text: "Run browser QA",
      uploadedAttachments: [],
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" },
      runtimeMode: "full-access",
      interactionMode: "default",
      toolOverrides: { templateId: "browser-qa" },
      workspaceMode: "local",
      branch: null,
      worktreePath: null,
      startFromOrigin: false,
    });

    expect(input.bootstrap.createThread.toolOverrides).toEqual({ templateId: "browser-qa" });
  });

  it("forwards pinned draft skills and templateId in toolOverrides to bootstrap.createThread", () => {
    const toolOverrides = buildDraftToolOverrides({
      templateId: "browser-qa",
      skillOverrides: { "secret-skill": true, "extra-skill": true },
    });
    expect(toolOverrides).toEqual({
      templateId: "browser-qa",
      skills: { "secret-skill": true, "extra-skill": true },
    });

    const input = buildProjectThreadStartTurnInput({
      projectId: ProjectId.make("project"),
      projectCwd: "/workspace",
      threadId: "thread-jit",
      commandId: "command-jit",
      messageId: "message-jit",
      createdAt: "2026-09-04T00:00:00Z",
      text: "Check with $secret-skill",
      uploadedAttachments: [],
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" },
      runtimeMode: "full-access",
      interactionMode: "default",
      ...(toolOverrides === undefined ? {} : { toolOverrides }),
      workspaceMode: "local",
      branch: null,
      worktreePath: null,
      startFromOrigin: false,
    });

    expect(input.bootstrap.createThread.toolOverrides).toEqual({
      templateId: "browser-qa",
      skills: { "secret-skill": true, "extra-skill": true },
    });
    expect(extractDraftToolOverrides(input.bootstrap.createThread.toolOverrides)).toEqual({
      templateId: "browser-qa",
      skillOverrides: { "secret-skill": true, "extra-skill": true },
    });
  });

  it("forwards skill-only draft toolOverrides and omits undefined keys", () => {
    const toolOverrides = buildDraftToolOverrides({
      skillOverrides: { "secret-skill": true },
    });
    expect(toolOverrides).toEqual({ skills: { "secret-skill": true } });
    expect("templateId" in (toolOverrides ?? {})).toBe(false);
    expect(buildDraftToolOverrides({ skillOverrides: {} })).toBeUndefined();

    const pinned = pinSkillInToolOverrides(
      { templateId: "coder", mcpServers: { github: true }, skills: { existing: false } },
      "secret-skill",
    );
    expect(pinned).toEqual({
      templateId: "coder",
      mcpServers: { github: true },
      skills: { existing: false, "secret-skill": true },
    });
  });
});
