import { KiokuMemoryRpcErrorCode } from "@deva/contracts";
import * as Schema from "effect/Schema";

import { MarkedText } from "../errors/translatable.ts";

/** Client-side codes plus every `KiokuMemoryRpcError.code` the server can return. */
export const MemoryGraphErrorCode = Schema.Literals([
  "validation",
  "not_found",
  "self_judge",
  "conflict",
  "transport",
  ...KiokuMemoryRpcErrorCode.literals,
]);
export type MemoryGraphErrorCode = typeof MemoryGraphErrorCode.Type;

export class MemoryGraphError extends Schema.TaggedError<MemoryGraphError>()("MemoryGraphError", {
  code: MemoryGraphErrorCode,
  message: Schema.String,
  i18nMessage: Schema.optionalKey(MarkedText),
}) {}
