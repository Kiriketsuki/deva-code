import { scopedThreadKey, scopeThreadRef } from "@deva/client-runtime/environment";
import type { RoleChoiceContext } from "@deva/client-runtime/state/role-choice";
import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_SERVER_SETTINGS,
  type ThreadToolOverrides,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { useRolePicker } from "./RolePicker";
import {
  ThreadConstitutionDrawer,
  type ThreadConstitutionDrawerProps,
} from "./ThreadConstitutionDrawer";

type Props = Omit<ThreadConstitutionDrawerProps, "role" | "onOpenThread"> & {
  readonly onOpenThread?: ThreadConstitutionDrawerProps["onOpenThread"];
  readonly setToolOverrides?: RoleChoiceContext["setToolOverrides"];
};

/** The drawer with the real role choice. Each thread starts with the tools of Coder. */
export function TestConstitutionDrawer({ setToolOverrides, ...props }: Props) {
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const key = scopedThreadKey(threadRef);
  const environment = props.constitutionEnvironment ?? threadConstitutionEnvironment;
  const [tools, setTools] = useState<Readonly<Record<string, ThreadToolOverrides>>>({});
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    threadCustomRoles: props.roleSettings?.threadCustomRoles ?? [],
    threadRoleDefaultPrompts: props.roleSettings?.threadRoleDefaultPrompts ?? {},
  };
  const templates = BUILTIN_ENVIRONMENT_TEMPLATES;
  const templateId = (tools[key]?.templateId ?? "coder") as keyof typeof templates;
  const role = useRolePicker({
    threadRef,
    settings,
    template: templates[templateId],
    current: useAtomValue(environment.cachedAtom(threadRef)),
    configuredMcpServerNames: [],
    knownSkillCount: 0,
    disabledReason: undefined,
    onSelectDraft: () => {},
    constitutionEnvironment: environment,
    setToolOverrides: async (overrides, signal) => {
      const result = (await setToolOverrides?.(overrides, signal)) ?? AsyncResult.success(null);
      if (result._tag === "Success") setTools((current) => ({ ...current, [key]: overrides }));
      return result;
    },
  });
  return <ThreadConstitutionDrawer onOpenThread={() => {}} {...props} role={role} />;
}
