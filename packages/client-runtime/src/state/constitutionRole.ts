import type {
  EnvironmentTemplate,
  GovernanceRoleId,
  ThreadConstitution,
  ThreadConstitutionUpdateInput,
  ThreadToolOverrides,
} from "@deva/contracts";
import {
  findCustomRoleDefinition,
  resolveCurrentDefaultPrompt,
  type ThreadRoleSettings,
} from "./threadGovernance.ts";

export function hasEditedPrompt(prompt: string, original: string) {
  const normalize = (text: string) =>
    text
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .trimEnd();
  return normalize(prompt) !== normalize(original);
}

// Paired definitions share a stable id across renames. Older profiles may only specify a hierarchy role.
export function constitutionRole(
  template: EnvironmentTemplate,
  settings: ThreadRoleSettings | null,
) {
  const custom = template.builtIn ? undefined : findCustomRoleDefinition(settings, template.id);
  const role = template.hierarchyRole;
  const threadRole: GovernanceRoleId =
    custom?.baseRole ??
    (role === "owner" || role === "orch" || role === "answerer"
      ? role
      : role === "review" || (!role && template.defaultRole === "review")
        ? "reviewer"
        : role === "build" ||
            role === "fix" ||
            role === "ops" ||
            role === "scratch" ||
            role === "custom"
          ? "worker"
          : "none");
  const selection = { threadRole, customRoleId: custom?.id };
  return {
    templateId: template.id,
    ...selection,
    promptSnapshot:
      threadRole === "none" && !custom ? "" : resolveCurrentDefaultPrompt(selection, settings),
  };
}
export type ConstitutionRole = ReturnType<typeof constitutionRole>;

interface RoleWrite {
  readonly choice: ConstitutionRole;
  readonly revision: ThreadConstitution["revision"];
  readonly overrides?: ThreadToolOverrides | undefined;
  readonly toolsOnly?: boolean;
  readonly update: (
    patch: Omit<ThreadConstitutionUpdateInput, "threadId">,
  ) => Promise<ThreadConstitution["revision"]>;
  readonly tools: (overrides: ThreadToolOverrides) => Promise<void>;
}

// One writer per scoped thread. Only overlapping requests inherit the preceding reply's revision.
export function createRoleWriter() {
  let tail: Promise<ThreadConstitution["revision"]> | undefined;
  return async ({ choice, revision, overrides, toolsOnly, update, tools }: RoleWrite) => {
    const previous = tail;
    const run = async () => {
      let expectedRevision = previous ? await previous : revision;
      const { templateId, threadRole, customRoleId, promptSnapshot } = choice;
      if (!toolsOnly) {
        try {
          expectedRevision = await update({
            expectedRevision,
            threadRole,
            customRoleId: customRoleId ?? null,
            promptSnapshot,
          });
        } catch (error) {
          return { failed: "constitution" as const, error, revision: expectedRevision };
        }
      }
      try {
        await tools({ ...overrides, templateId });
        return { failed: null, revision: expectedRevision };
      } catch (error) {
        return { failed: "tools" as const, error, revision: expectedRevision };
      }
    };
    const result = run();
    const current = result.then((reply) => reply.revision);
    tail = current;
    const reply = await result;
    if (tail === current) tail = undefined;
    return reply;
  };
}
