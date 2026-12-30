import type {
  ThreadConstitutionInput,
  ThreadToolOverrides,
  ProjectId,
  ScopedThreadRef,
} from "@deva/contracts";

export type ThreadConstitutionRouteParams = ScopedThreadRef & {
  readonly queued?:
    | {
        readonly constitution?: ThreadConstitutionInput | undefined;
        readonly toolOverrides?: ThreadToolOverrides | undefined;
      }
    | undefined;
  readonly draftKey?: string;
  readonly projectId?: ProjectId | null;
  readonly focusSection?: "main-merges" | "decision-authority" | "settle-policy" | undefined;
};

export type ThreadSettingsPickerRoutes = {
  ThreadSettingsModels: undefined;
  ThreadSettingsConstitution: ThreadConstitutionRouteParams;
};
