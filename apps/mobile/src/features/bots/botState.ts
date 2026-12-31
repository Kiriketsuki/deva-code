import { createBotEnvironmentAtoms } from "@deva/client-runtime/state/bots";
import {
  CommandId,
  type EnvironmentId,
  supportsBotMethod,
  sessionGrantsScope,
  type BotConversation,
  type BotInvocationId,
  type BotId,
  type BotDecisionId,
  type BotReason,
  type BotReceipt,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { use } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { AppState } from "react-native";

import { environmentSession } from "../../state/session";

export const active = Atom.make((get): boolean => {
  const subscription = AppState.addEventListener("change", (state) =>
    get.setSelf(state === "active"),
  );
  get.addFinalizer(() => subscription.remove());
  return AppState.currentState === "active";
});
export const bots = createBotEnvironmentAtoms(connectionAtomRuntime, active);
export const openHome = Atom.make<{ id: EnvironmentId; principal: string } | null>(null);

type Client = ReturnType<typeof bots.forPrincipal>;
export type PrivateViews = ReturnType<Client["forBot"]>;
export type Selection = BotConversation | BotInvocationId | "new";
export type Tab = "overview" | "owners" | "chat" | "needs" | "activity" | "memory" | "edit";
export type BotPage =
  | { kind: "directory" | "create" }
  | { kind: "inbox"; decisionId?: BotDecisionId }
  | {
      kind: "profile";
      botId: BotId;
      decisionId?: BotDecisionId;
      tab?: Tab;
      editRevision?: number;
      conversation?: { scope: string; selected: Selection };
    };
type Write = Exclude<Parameters<Client["mutate"]>[0], "bots.preview" | `bots.memory.${string}`>;
function mutation<T extends Write>(client: Client, method: T) {
  return client.mutate(method);
}
type Payload<T extends Write> = Parameters<ReturnType<typeof mutation<T>>["run"]>[1];
export interface Notice {
  method: Write;
  commandId: CommandId;
  invocationId?: BotInvocationId;
  error?: BotReason;
  receipt?: BotReceipt;
  pending?: boolean;
}
const pages = Atom.family((_key: string) => Atom.make<BotPage | null>(null).pipe(Atom.keepAlive));
const outcomes = Atom.family((_key: string) =>
  Atom.make<readonly Notice[]>([]).pipe(Atom.keepAlive),
);
export const botHomeAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => {
    if (!get(active)) return null;
    const config = get(environmentSession.initialConfigValueAtom(id))?.environment;
    if (config?.environmentId !== id || !supportsBotMethod(config.capabilities.bots, "bots.list"))
      return null;
    const auth = get(environmentSession.sessionStateAtom(id));
    if (
      auth._tag !== "Success" ||
      auth.waiting ||
      !auth.value.authenticated ||
      !auth.value.sessionId ||
      !sessionGrantsScope(auth.value, "orchestration:read")
    )
      return null;
    const principal = auth.value.sessionId;
    const key = JSON.stringify([id, principal]);
    const atoms = bots.forPrincipal(id, principal);
    return {
      principal,
      homeEnvironmentId: id,
      atoms,
      page: pages(key),
      notices: outcomes(key),
      permission: Atom.family(
        (method: Parameters<Client["mutate"]>[0]) => atoms.mutate(method).permissionAtom,
      ),
      capabilities: config.capabilities.bots,
    };
  }),
);
export type Home = NonNullable<Atom.Type<ReturnType<typeof botHomeAtom>>>;
export const commandId = () => CommandId.make(uuidv4());
export function openBots(registry: Registry, home: Home, page: BotPage) {
  Atom.batch(() => {
    registry.set(home.page, page);
    registry.set(openHome, { id: home.homeEnvironmentId, principal: home.principal });
  });
}
export function useBotCommands(home: Home) {
  const registry = use(RegistryContext);
  const notices = useAtomValue(home.notices);
  const current = useAtomValue(home.page);
  const navigate = (page: BotPage | null) => {
    if (registry.get(home.page) !== current) return;
    registry.set(home.page, page);
    if (!page) registry.set(openHome, null);
  };
  const dismiss = (id: CommandId) =>
    registry.set(
      home.notices,
      registry.get(home.notices).filter((row) => row.commandId !== id),
    );
  async function run<T extends Write>(method: T, input: Payload<T>) {
    const action = home.atoms.mutate<Write>(method);
    if (registry.get(home.notices).some((row) => row.method === method && row.pending)) return;
    const notice = {
      method,
      commandId: input.commandId,
      ...("invocationId" in input ? { invocationId: input.invocationId } : {}),
    };
    registry.set(home.notices, [...registry.get(home.notices), { ...notice, pending: true }]);
    const result = await Effect.runPromise(
      action.run(registry, input).pipe(
        Effect.match({
          onFailure: (e) => ({ error: e.reason }),
          onSuccess: (receipt) => ({ receipt }),
        }),
      ),
    ).catch(() => ({ error: "execution_uncertain" as const }));
    const outcome =
      "error" in result &&
      result.error === "source_denied" &&
      (!registry.get(active) ||
        registry.get(botHomeAtom(home.homeEnvironmentId)) !== home ||
        !registry.get(action.permissionAtom))
        ? { error: "execution_uncertain" as const }
        : result;
    const receipt = "receipt" in result ? result.receipt : undefined;
    const ok = receipt && (receipt.outcome === "applied" || receipt.outcome === "accepted");
    const keep = !ok || (receipt.outstandingStops ?? 0) > 0 || method === "bots.stop";
    registry.set(
      home.notices,
      registry
        .get(home.notices)
        .flatMap((n): Notice[] =>
          n.commandId !== input.commandId ? [n] : keep ? [{ ...notice, ...outcome }] : [],
        ),
    );
    return ok ? receipt : undefined;
  }
  return {
    registry,
    notices,
    navigate,
    dismiss,
    run,
    busy: (method: Write) => notices.some((n) => n.method === method && n.pending),
  };
}
export type Registry = AtomRegistry.AtomRegistry;
