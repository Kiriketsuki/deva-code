import type {
  BotMemoryListInput,
  BotMemoryGetInput,
  BotMemoryOperationInput,
  BotMemoryEditInput,
  BotMemoryFactInput,
  BotMemorySaveInput,
  BotMemorySetPolicyInput,
  BotMemoryConfirmInput,
  BotMemoryRestoreInput,
  BotMemoryPurgeInput,
} from "@deva/contracts";
import * as Effect from "effect/Effect";

// The web and phone drivers share the same home protocol and synthetic preference.
export function memoryHome() {
  const resource = { generation: 1, revision: 1, learning: "private_auto", recall: true };
  let unavailable = false;
  let text = "";
  let revision = 1;
  let retired = false;
  const edits: BotMemoryEditInput[] = [];
  const previews: (typeof BotMemoryConfirmInput.Type)[] = [];
  const restores: BotMemoryRestoreInput[] = [];
  const purges: BotMemoryPurgeInput[] = [];
  const clears: BotMemoryOperationInput[] = [];
  const reads: BotMemoryListInput[] = [];
  const exports: BotMemoryOperationInput[] = [];
  const applied = ({ commandId }: BotMemoryOperationInput) =>
    Effect.succeed({ outcome: "applied", commandId });
  const conflict = () => Effect.fail({ _tag: "BotError", reason: "revision_conflict" });
  const summary = () => ({
    generation: resource.generation,
    factId: "preference",
    revision,
    status: retired ? "retired" : "active",
    sourceRunId: "source",
    sourceRevision: 3,
    sourceKind: "private_auto",
    audienceId: "private",
    sensitivity: "private",
  });
  const client = {
    "bots.memory.list": (input: BotMemoryListInput) => {
      reads.push(input);
      if (unavailable) return Effect.fail({ _tag: "BotError", reason: "memory_unavailable" });
      if (
        input.generation !== resource.generation ||
        input.expectedRevision !== resource.revision ||
        input.cursor
      )
        return conflict();
      return Effect.succeed({
        items: text && (!retired || input.includeRetired) ? [summary()] : [],
        ...(resource.generation === 1 ? { nextCursor: "old" } : {}),
        ...(input.sourceRunId ? { saveFailed: true } : {}),
      });
    },
    "bots.memory.get": (input: BotMemoryGetInput) =>
      input.factId === "preference" &&
      input.generation === resource.generation &&
      input.expectedRevision === resource.revision
        ? Effect.succeed({ ...summary(), text })
        : conflict(),
    "bots.memory.save": (input: BotMemorySaveInput) => {
      text = input.text;
      return applied(input);
    },
    "bots.memory.edit": (input: BotMemoryEditInput) => {
      edits.push(input);
      if (input.factRevision !== revision) return conflict();
      text = input.text;
      revision++;
      return applied(input);
    },
    "bots.memory.retire": (input: BotMemoryFactInput) => {
      if (input.factRevision !== revision) return conflict();
      retired = true;
      revision++;
      return applied(input);
    },
    "bots.memory.reactivate": (input: BotMemoryFactInput) => {
      if (input.factRevision !== revision) return conflict();
      retired = false;
      revision++;
      return applied(input);
    },
    "bots.memory.setPolicy": (input: BotMemorySetPolicyInput) => {
      resource.learning = input.learning;
      resource.recall = input.recall;
      resource.revision++;
      return applied(input);
    },
    "bots.memory.export": (input: BotMemoryOperationInput) => {
      exports.push(input);
      return Effect.succeed({
        commandId: input.commandId,
        outcome: "applied",
        operationId: "copy",
      });
    },
    "bots.memory.confirm": (input: typeof BotMemoryConfirmInput.Type) => {
      previews.push(input);
      return Effect.succeed({
        confirmationDigest: "scope-" + String(previews.length),
        generations: "generations" in input ? input.generations : [input.generation],
        backups: "generations" in input || "archiveId" in input ? ["copy"] : [],
      });
    },
    "bots.memory.clear": (input: BotMemoryOperationInput) => {
      clears.push(input);
      text = "";
      resource.generation++;
      resource.revision++;
      return applied(input);
    },
    "bots.memory.restore": (input: BotMemoryRestoreInput) => {
      restores.push(input);
      resource.generation++;
      resource.revision++;
      return applied(input);
    },
    "bots.memory.purge": (input: BotMemoryPurgeInput) => {
      purges.push(input);
      unavailable = true;
      text = "";
      resource.revision++;
      return Effect.succeed({
        commandId: input.commandId,
        reason: "memory_unavailable",
        outcome: "uncertain",
      });
    },
    "bots.memory.provisionEmpty": (input: BotMemoryOperationInput) => {
      unavailable = false;
      resource.generation++;
      resource.revision++;
      return applied(input);
    },
  };
  return {
    resource,
    client,
    edits,
    reads,
    previews,
    restores,
    purges,
    clears,
    exports,
    learn: (value: string) => {
      text = value;
    },
    concurrentEdit: () => {
      text = "Another preference";
      revision++;
    },
  };
}
