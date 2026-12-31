import type { EnvironmentId } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { lazy, Suspense, use } from "react";
import { Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { botHomeAtom, type Home, openBots, openHome } from "./botState";

const BotWorkspace = lazy(() => import("./BotWorkspace"));
function Workspace({ id, principal }: { id: EnvironmentId; principal: string }) {
  const home = useAtomValue(botHomeAtom(id));
  return home?.principal === principal ? (
    <Suspense fallback={null}>
      <BotWorkspace key={JSON.stringify([id, principal])} home={home} />
    </Suspense>
  ) : null;
}
export function BotHost() {
  const route = useAtomValue(openHome);
  return route ? <Workspace {...route} /> : null;
}
function Badge({ home, label }: { home: Home; label: string }) {
  const registry = use(RegistryContext);
  const gt = useGT();
  const counts = useAtomValue(home.atoms.counts);
  const count = counts?.kind === "counts" ? counts.pendingDecisions : 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        count
          ? gt`Bots on ${{ label }}, ${{ count: String(count) }} pending`
          : gt`Bots on ${{ label }}`
      }
      className="mb-2 min-h-12 w-full flex-row items-center gap-3 rounded-xl border border-border bg-card px-4 py-2 active:bg-subtle-strong"
      onPress={() => openBots(registry, home, { kind: "directory" })}
    >
      <Text className="font-t3-medium">{gt`Bots`}</Text>
      <Text numberOfLines={1} className="flex-1 text-foreground-muted">
        {label}
      </Text>
      {count > 0 && (
        <Text className="rounded-full bg-primary px-2 py-1 text-primary-foreground">{count}</Text>
      )}
    </Pressable>
  );
}
export function BotRow({ environmentId, label }: { environmentId: EnvironmentId; label: string }) {
  const home = useAtomValue(botHomeAtom(environmentId));
  return home ? <Badge home={home} label={label} /> : null;
}
