import { scopedThreadKey } from "@deva/client-runtime/environment";
import {
  retryRole,
  ROLE_FAILURE_COPY,
  roleChoiceAtom,
  type RoleChoiceContext,
} from "@deva/client-runtime/state/role-choice";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";

import type { MessageResolver } from "~/i18n/messages";
import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import {
  closeRoleNotice,
  isConstitutionDrawerOpen,
  showConstitutionWriteNotice,
  updateKeptConstitution,
} from "./constitutionWriteNotice";

/** The app commands and the notice for the role choice of one thread. A test passes its own. */
export function roleChoiceContext(
  input: Pick<RoleChoiceContext, "registry" | "threadRef" | "settings"> & {
    readonly m: MessageResolver;
    readonly openThread: () => void;
    readonly constitutionEnvironment?: RoleChoiceContext["constitutionEnvironment"] | undefined;
    readonly setToolOverrides?: RoleChoiceContext["setToolOverrides"] | undefined;
  },
): RoleChoiceContext {
  const { registry, threadRef, settings, m, openThread } = input;
  const { environmentId, threadId } = threadRef;
  const key = scopedThreadKey(threadRef);
  const atom = roleChoiceAtom(key);
  const ctx: RoleChoiceContext = {
    registry,
    threadRef,
    settings,
    constitutionEnvironment: input.constitutionEnvironment ?? threadConstitutionEnvironment,
    shellAtom: environmentThreadShells.quietThreadShellAtom(threadRef),
    setToolOverrides:
      input.setToolOverrides ??
      ((toolOverrides, signal) =>
        runAtomCommand(
          registry,
          threadEnvironment.setToolOverrides,
          { environmentId, input: { threadId, toolOverrides } },
          { reportFailure: false, signal },
        )),
    updateKept: (change) => updateKeptConstitution(registry, key, change),
    notify: (failure) => {
      if (failure === null) return closeRoleNotice(key);
      // An open drawer shows the failure beside the role.
      if (isConstitutionDrawerOpen(registry, key)) return;
      showConstitutionWriteNotice({
        write: "role",
        unknown: failure === "unknown",
        reason: ROLE_FAILURE_COPY[failure],
        threadRef,
        registry,
        m,
        openThread,
        retry: async () => {
          const before = registry.get(atom);
          await retryRole(ctx);
          const after = registry.get(atom);
          return after.edited === null && after !== before;
        },
      });
    },
  };
  return ctx;
}
