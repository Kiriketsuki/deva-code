import {
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  ExternalThreadImportError,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as AgentSessionImporter from "../../../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../../../project/AgentSessionScanner.ts";
import * as ExternalThreadImportService from "../../../project/ExternalThreadImportService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ExternalImportToolkit } from "./tools.ts";

const isExternalThreadImportError = Schema.is(ExternalThreadImportError);
const isProjectNotFoundError = Schema.is(AgentSessionImportProjectNotFoundError);
const isProjectChangedError = Schema.is(AgentSessionImportProjectChangedError);

function mapImportError(error: unknown): OrchestratorMcpFailure {
  if (isExternalThreadImportError(error)) {
    const code =
      error.reason === "peer_unavailable" || error.reason === "import_failed"
        ? "orchestration_error"
        : "invalid_request";
    return new OrchestratorMcpFailure({ code, message: error.message });
  }
  if (isProjectNotFoundError(error) || isProjectChangedError(error)) {
    return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
  }
  return new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: error instanceof Error ? error.message : String(error),
  });
}

const IMPORT_LINKED_CALLER_REFUSED = {
  linkedCallers: { refused: "import threads into this environment" },
} as const;

export const layer = McpToolAccess.toLayer(ExternalImportToolkit, {
  deva_import_local_t3_scan: McpToolAccess.readsHistory((input) =>
    ExternalThreadImportService.ExternalThreadImportService.use((service) =>
      service.scanLocalT3(input),
    ).pipe(Effect.mapError(mapImportError)),
  ),
  deva_import_local_t3_list: McpToolAccess.readsHistory((input) =>
    ExternalThreadImportService.ExternalThreadImportService.use((service) =>
      service.listLocalT3Threads(input),
    ).pipe(Effect.mapError(mapImportError)),
  ),
  deva_import_local_t3_run: McpToolAccess.writes(
    (input) =>
      ExternalThreadImportService.ExternalThreadImportService.use((service) =>
        service.importLocalT3Threads(input),
      ).pipe(Effect.mapError(mapImportError)),
    IMPORT_LINKED_CALLER_REFUSED,
  ),
  deva_import_peer_projects: McpToolAccess.readsHistory((input) =>
    ExternalThreadImportService.ExternalThreadImportService.use((service) =>
      service.listPeerProjects(input),
    ).pipe(Effect.mapError(mapImportError)),
  ),
  deva_import_peer_list: McpToolAccess.readsHistory((input) =>
    ExternalThreadImportService.ExternalThreadImportService.use((service) =>
      service.listPeerThreads(input),
    ).pipe(Effect.mapError(mapImportError)),
  ),
  deva_import_peer_pull: McpToolAccess.writes(
    (input) =>
      ExternalThreadImportService.ExternalThreadImportService.use((service) =>
        service.importPeerThreads(input),
      ).pipe(Effect.mapError(mapImportError)),
    IMPORT_LINKED_CALLER_REFUSED,
  ),
  deva_import_cli_scan: McpToolAccess.readsHistory(() =>
    AgentSessionScanner.AgentSessionScanner.use((scanner) => scanner.scan).pipe(
      Effect.mapError(mapImportError),
    ),
  ),
  deva_import_cli_run: McpToolAccess.writes(
    (input) =>
      AgentSessionImporter.AgentSessionImporter.use((importer) =>
        importer.importRecentAgentThreads(input),
      ).pipe(Effect.mapError(mapImportError)),
    IMPORT_LINKED_CALLER_REFUSED,
  ),
});
