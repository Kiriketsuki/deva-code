import { KiokuMemoryErrorCode, KiokuMemoryRpcError } from "@deva/contracts";
import * as Schema from "effect/Schema";

export class KiokuMemoryError extends Schema.TaggedError<KiokuMemoryError>()("KiokuMemoryError", {
  code: KiokuMemoryErrorCode,
  operation: Schema.String,
  reason: Schema.String,
  entityId: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.entityId !== undefined
      ? `Kioku ${this.operation} failed (${this.code}) for ${this.entityId}: ${this.reason}`
      : `Kioku ${this.operation} failed (${this.code}): ${this.reason}`;
  }

  toRpcError(): KiokuMemoryRpcError {
    return new KiokuMemoryRpcError({
      code: this.code,
      message: this.message,
    });
  }
}
