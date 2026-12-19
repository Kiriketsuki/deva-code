import type { EnvironmentTemplate, EnvironmentTemplateId, RuntimeMode } from "@deva/contracts";
import { useGT } from "gt-react";
import { memo, useRef } from "react";
import { EllipsisIcon } from "lucide-react";
import { Menu, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import { TemplatePickerMenuItems } from "./TemplatePickerControl";

export interface ComposerTemplatePickerConfig {
  readonly templates: ReadonlyArray<EnvironmentTemplate>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly effectiveTemplateId: EnvironmentTemplateId;
  readonly disabled?: boolean;
  readonly disabledReason?: string | undefined;
  readonly onSelectTemplate: (templateId: EnvironmentTemplateId) => void;
}

export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  showPermissions: boolean;
  showTemplate?: boolean;
  templatePicker?: ComposerTemplatePickerConfig | undefined;
  size?: "sm" | "xs";
  /** Close the portaled popup when its trigger hides. */
  hidden?: boolean;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const composerFloatingLayerProps = useComposerMenuProps();
  const size = props.size ?? "sm";
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const showTemplate = props.showTemplate === true && props.templatePicker !== undefined;

  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => focusRequestedPermission(isOpen, triggerRef.current)}
    >
      <MenuTrigger
        render={
          <ComposerControl
            ref={triggerRef}
            size={size}
            className="shrink-0"
            aria-label={gt`More composer controls`}
            data-composer-shortcut={props.showPermissions ? "composer.mode" : undefined}
          />
        }
      >
        <ComposerControlIcon icon={EllipsisIcon} size={size} />
      </MenuTrigger>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        {props.showPermissions ? (
          <ComposerPermissionsSection
            runtimeMode={props.runtimeMode}
            runtimeModeOptions={props.runtimeModeOptions}
            onRuntimeModeChange={props.onRuntimeModeChange}
          />
        ) : null}
        {props.showPermissions && showTemplate ? <MenuSeparator /> : null}
        {showTemplate && props.templatePicker ? (
          <TemplatePickerMenuItems
            templates={props.templatePicker.templates}
            configuredMcpServerNames={props.templatePicker.configuredMcpServerNames}
            knownSkillCount={props.templatePicker.knownSkillCount}
            effectiveTemplateId={props.templatePicker.effectiveTemplateId}
            {...(props.templatePicker.disabled !== undefined
              ? { disabled: props.templatePicker.disabled }
              : {})}
            {...(props.templatePicker.disabledReason !== undefined
              ? { disabledReason: props.templatePicker.disabledReason }
              : {})}
            onSelectTemplate={props.templatePicker.onSelectTemplate}
          />
        ) : null}
      </MenuPopup>
    </Menu>
  );
});
