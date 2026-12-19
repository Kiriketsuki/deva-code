import { createFileRoute } from "@tanstack/react-router";

import { MemoryExplorerPage } from "../components/memory/MemoryExplorerPage";

export const Route = createFileRoute("/_chat/memory")({
  component: MemoryExplorerPage,
});
