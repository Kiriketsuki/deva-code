import { createThreadConstitutionEnvironmentAtoms } from "@deva/client-runtime/state/thread-constitution";
import type { EnvironmentId, StandingAuthority, ThreadId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAtomCommand } from "../../state/use-atom-command";

const constitution = createThreadConstitutionEnvironmentAtoms(connectionAtomRuntime);

type AuthoritySnapshot = {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  revision: number;
  authority: StandingAuthority;
};

export function useStandingAuthority(environmentId: EnvironmentId, threadId: ThreadId | undefined) {
  const gt = useGT();
  const get = useAtomCommand(constitution.get);
  const canRead = useAtomValue(constitution.get.permissionAtom(environmentId));
  const canWrite = useAtomValue(constitution.update.permissionAtom(environmentId));
  const [snapshot, setSnapshot] = useState<AuthoritySnapshot | null>(null);
  if (snapshot && (snapshot.threadId !== threadId || snapshot.environmentId !== environmentId))
    setSnapshot(null);
  const open = async () => {
    if (!threadId) return;
    const result = await get({ environmentId, input: { threadId } });
    if (result._tag !== "Success") {
      Dialog.alert(gt`Could not load Decision authority.`);
      return;
    }
    const { standingAuthority, revision } = result.value.constitution;
    setSnapshot({ environmentId, threadId, revision, authority: standingAuthority ?? "ask-first" });
  };
  return {
    action: {
      id: "standing-authority",
      title: gt`Decision authority`,
      icon: "checkmark.shield",
      disabled: !canRead || !canWrite,
      onPress: () => void open(),
    },
    sheet: snapshot ? (
      <StandingAuthoritySheet
        snapshot={snapshot}
        allowed={canWrite}
        close={() => setSnapshot(null)}
      />
    ) : null,
  };
}

function StandingAuthoritySheet({
  snapshot,
  allowed,
  close,
}: {
  snapshot: AuthoritySnapshot;
  allowed: boolean;
  close: () => void;
}) {
  const gt = useGT();
  const update = useAtomCommand(constitution.update);
  const [selected, setSelected] = useState(snapshot.authority);
  const [saving, setSaving] = useState(false);
  const options = [
    ["ask-first", gt`Ask first`, gt`Ask before making decisions on your behalf.`],
    ["act-and-log", gt`Act on routine and log`, gt`Handle routine work and record each choice.`],
    [
      "autonomous",
      gt`Decide within limits`,
      gt`Make decisions within the assigned scope and permissions. This never grants permission to merge.`,
    ],
  ] as const;
  const done = async () => {
    if (selected === snapshot.authority) {
      close();
      return;
    }
    setSaving(true);
    const result = await update({
      environmentId: snapshot.environmentId,
      input: {
        threadId: snapshot.threadId,
        standingAuthority: selected,
        expectedRevision: snapshot.revision,
      },
    });
    setSaving(false);
    if (result._tag === "Success") close();
    else
      Dialog.alert(
        gt`Could not save Decision authority.`,
        gt`Reopen the sheet to load the latest settings.`,
      );
  };
  return (
    <Sheet title={gt`Decision authority`} onClose={close} dismissDisabled={saving}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 16 }}>
        <ListSection>
          {options.map(([value, label, description]) => (
            <ListChoiceRow
              key={value}
              label={label}
              description={description}
              selected={value === selected}
              disabled={!allowed || saving}
              onPress={() => setSelected(value)}
            />
          ))}
        </ListSection>
        <Button
          label={gt`Done`}
          fullWidth
          tone="primary"
          loading={saving}
          disabled={!allowed}
          onPress={() => void done()}
        />
      </SheetScrollView>
    </Sheet>
  );
}
