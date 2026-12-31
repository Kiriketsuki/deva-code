import type {
  AuthSessionId,
  BotMemoryConfirmInput,
  BotMemoryConfirmation,
  BotProfile,
  BotReceipt,
  BotReason,
  CommandId,
  EnvironmentId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import type { EnvironmentRpcInput } from "../rpc/client.ts";
import type { createBotEnvironmentAtoms } from "./bots.ts";

type Client = ReturnType<ReturnType<typeof createBotEnvironmentAtoms>["forPrincipal"]>;
export type MemoryMethod = Extract<Parameters<Client["mutate"]>[0], `bots.memory.${string}`>;
type Write = Exclude<MemoryMethod, "bots.memory.confirm">;
type Home = {
  atoms: Client;
  principal: AuthSessionId;
  homeEnvironmentId: EnvironmentId;
  permission: (method: MemoryMethod) => Atom.Atom<boolean>;
};
type Notice = {
  method: Write;
  commandId: CommandId;
  pending?: boolean;
  receipt?: BotReceipt;
  error?: BotReason;
};
type Status = { notice?: Notice; archiveId?: string };
const outcomes = Atom.family((_key: string) => Atom.make<Status>({}).pipe(Atom.keepAlive));
export function memoryNotice(home: Home, profile: BotProfile) {
  return outcomes(
    JSON.stringify([home.homeEnvironmentId, home.principal, profile.ref.botId, profile.audienceId]),
  );
}
type PreviewInput = typeof BotMemoryConfirmInput.Type;
type Target = "bots.memory.clear" | "bots.memory.purge" | "bots.memory.restore";
export type MemoryPreview = {
  method: Target;
  input: PreviewInput;
  scope: typeof BotMemoryConfirmation.Type;
};
export function memoryActions(
  home: Home,
  profile: BotProfile,
  registry: AtomRegistry.AtomRegistry,
  command: () => CommandId,
) {
  const { botId } = profile.ref;
  const { generation, revision: expectedRevision } = profile.resources.memory;
  const resource = { botId, generation, expectedRevision };
  const state = memoryNotice(home, profile);
  const allowed = (method: MemoryMethod) => {
    const current = registry.get(home.atoms.profile(botId))?.value;
    return (
      current?.audienceId === profile.audienceId &&
      current.resources.memory.generation === generation &&
      current.resources.memory.revision === expectedRevision &&
      current.allowedActions.includes(method) &&
      registry.get(home.permission(method))
    );
  };
  function finish(notice: Notice) {
    const previous = registry.get(state);
    if (previous.notice?.commandId !== notice.commandId) return;
    const receipt = notice.receipt;
    registry.set(state, {
      ...(notice.method === "bots.memory.purge" &&
      (receipt?.outcome === "applied" || receipt?.reason === "memory_unavailable")
        ? {}
        : previous),
      notice,
      ...(notice.method === "bots.memory.export" &&
      receipt?.outcome === "applied" &&
      receipt.operationId
        ? { archiveId: receipt.operationId }
        : {}),
    });
  }
  async function run<T extends Write>(
    method: T,
    input: EnvironmentRpcInput<T> & { commandId: CommandId },
  ) {
    if (!allowed(method) || registry.get(state).notice?.pending) return;
    const notice = { method, commandId: input.commandId };
    registry.set(state, { ...registry.get(state), notice: { ...notice, pending: true } });
    const result = await Effect.runPromise(
      home.atoms
        .mutate<Write>(method)
        .run(registry, input)
        .pipe(
          Effect.match({
            onFailure: (e) => ({ error: e.reason }),
            onSuccess: (receipt) => ({ receipt }),
          }),
        ),
    ).catch(() => ({ error: "execution_uncertain" as const }));
    finish({ ...notice, ...result });
  }
  async function preview(
    method: Target,
    archiveId: string,
    lastGeneration: number,
  ): Promise<MemoryPreview | BotReason> {
    if (!allowed(method) || !allowed("bots.memory.confirm")) return "source_denied";
    const base = { ...resource, commandId: command() };
    const input: PreviewInput =
      method === "bots.memory.restore"
        ? { ...base, archiveId }
        : method === "bots.memory.purge"
          ? {
              ...base,
              generations: Array.from(
                { length: Math.min(lastGeneration, 64) },
                (_, i) => lastGeneration - i,
              ),
              managedBackups: true,
            }
          : base;
    const result = await Effect.runPromise(
      home.atoms
        .mutate("bots.memory.confirm")
        .run(registry, input)
        .pipe(
          Effect.match({
            onFailure: (e) => e.reason,
            onSuccess: (value) =>
              "confirmationDigest" in value ? value : ("unavailable" as const),
          }),
        ),
    ).catch(() => "unavailable" as const);
    if (typeof result === "string") return result;
    if (
      "archiveId" in input &&
      (result.backups.length !== 1 ||
        result.backups[0] !== input.archiveId ||
        result.generations.length !== 1)
    )
      return "approval_stale";
    if (!("archiveId" in input)) {
      const requested = "generations" in input ? input.generations : [generation];
      if (
        requested.length !== result.generations.length ||
        requested.some((n) => !result.generations.includes(n))
      )
        return "approval_stale";
    }
    return { method, input, scope: result };
  }
  function commit({ input, method, scope: { confirmationDigest } }: MemoryPreview) {
    if (!allowed("bots.memory.confirm")) return;
    if ("archiveId" in input && method === "bots.memory.restore")
      return run(method, { ...input, confirmationDigest });
    if ("generations" in input && method === "bots.memory.purge")
      return run(method, { ...input, confirmationDigest });
    if (method === "bots.memory.clear") return run(method, { ...input, confirmationDigest });
  }
  return {
    resource,
    run,
    preview,
    commit,
    finish,
    start: () => ({ ...resource, commandId: command() }),
  };
}
