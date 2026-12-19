import { createFileRoute } from "@tanstack/react-router";
import { TemplatesSettingsPanel } from "../components/settings/TemplatesSettingsPanel";

export const Route = createFileRoute("/_chat/settings/templates")({
  component: TemplatesSettingsPanel,
});
