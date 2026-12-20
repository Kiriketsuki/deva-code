import { useAtomValue } from "@effect/atom-react";
import {
  isMemoryFactRetired,
  memoryFactLabel,
  memoryWriteScope,
} from "@deva/client-runtime/state/memoryGraph";
import {
  KiokuFactId,
  KiokuLinkEndpointId,
  type EnvironmentId,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuFactEdgeType,
  type KiokuMemoryGraphSnapshot,
} from "@deva/contracts";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { memoryGraph } from "../../state/memoryGraph";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  collectLinkTargetOptions,
  deriveFactEditorAccess,
  extractMemoryCommandError,
  FACT_TYPE_LABELS,
  LINK_EDGE_TYPE_LABELS,
  linksForMemoryNode,
  memoryEnumLabel,
  MEMORY_FACT_TYPES,
  MEMORY_LINK_EDGE_TYPES,
} from "./memoryHelpers";

export interface MemoryFactEditorSheetProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly fact: KiokuFact | null;
  readonly defaultAccount?: string;
  readonly defaultRepo?: string;
  readonly onClose: () => void;
}

export function MemoryFactEditorSheet(props: MemoryFactEditorSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const editingFact = props.fact;

  const canUpsert = useAtomValue(memoryGraph.upsertFact.permissionAtom(props.environmentId));
  const canRetire = useAtomValue(memoryGraph.retireFact.permissionAtom(props.environmentId));
  const canLink = useAtomValue(memoryGraph.linkFacts.permissionAtom(props.environmentId));
  const canUnlink = useAtomValue(memoryGraph.unlinkFacts.permissionAtom(props.environmentId));

  const upsertFact = useAtomCommand(memoryGraph.upsertFact, { reportFailure: false });
  const retireFact = useAtomCommand(memoryGraph.retireFact, { reportFailure: false });
  const linkFacts = useAtomCommand(memoryGraph.linkFacts, { reportFailure: false });
  const unlinkFacts = useAtomCommand(memoryGraph.unlinkFacts, { reportFailure: false });

  const [name, setName] = useState(editingFact === null ? "" : memoryFactLabel(editingFact));
  const [description, setDescription] = useState(editingFact?.description ?? "");
  const [body, setBody] = useState(editingFact?.body ?? "");
  const [factType, setFactType] = useState<string>(editingFact?.type ?? "project");
  const [account, setAccount] = useState(
    editingFact?.account ?? props.defaultAccount ?? props.snapshot.scope.account ?? "",
  );
  const [repo, setRepo] = useState(
    editingFact?.repo ?? props.defaultRepo ?? props.snapshot.scope.repo ?? "",
  );
  const [retired, setRetired] = useState(editingFact !== null && isMemoryFactRetired(editingFact));
  const [retireReason, setRetireReason] = useState("");

  const linkTargets =
    editingFact !== null ? collectLinkTargetOptions(props.snapshot, editingFact.id) : [];
  const [linkTargetId, setLinkTargetId] = useState(linkTargets[0]?.id ?? "");
  const [linkEdgeType, setLinkEdgeType] = useState<KiokuFactEdgeType>("relates_to");
  const [linkNote, setLinkNote] = useState("");

  const [busyAction, setBusyAction] = useState<"save" | "retire" | "link" | "unlink" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const existingLinks =
    editingFact !== null ? linksForMemoryNode(props.snapshot.factLinks, editingFact.id) : [];
  const isBusy = busyAction !== null;
  const access = deriveFactEditorAccess({
    isEditing: editingFact !== null,
    canUpsert,
    canRetire,
    canLink,
    canUnlink,
    isBusy,
  });

  const writeFact = async (
    target: {
      readonly id?: string | undefined;
      readonly reactivate?: boolean;
      readonly name: string;
      readonly description: string;
      readonly type: string;
      readonly account: string;
      readonly repo: string;
    },
    nextBody: string,
  ) => {
    const writeType = MEMORY_FACT_TYPES.find((candidate) => candidate === target.type);
    if (writeType === undefined) {
      setError(gt`This fact type cannot be written. Pick user, project, reference or decision.`);
      return false;
    }
    const trimmedDescription = target.description.trim();
    setError(null);
    const result = await upsertFact({
      environmentId: props.environmentId,
      input: {
        ...(target.id === undefined ? {} : { id: KiokuFactId.make(target.id) }),
        ...(target.reactivate ? { reactivate: true } : {}),
        type: writeType,
        name: target.name.trim(),
        ...(trimmedDescription.length === 0 ? {} : { description: trimmedDescription }),
        body: nextBody,
        ...memoryWriteScope(target.account, target.repo),
      },
    });
    const errorMessage = extractMemoryCommandError(result, m, gt`Could not save fact.`);
    if (errorMessage !== null) {
      setError(errorMessage);
      return false;
    }
    return true;
  };

  const handleSave = async () => {
    if (!canUpsert || isBusy) return;
    if (name.trim().length === 0) {
      setError(gt`Fact name is required.`);
      return;
    }
    setBusyAction("save");
    const saved = await writeFact(
      { id: editingFact?.id, name, description, type: factType, account, repo },
      body,
    );
    setBusyAction(null);
    if (saved) props.onClose();
  };

  const handleRetire = async () => {
    if (editingFact === null || !canRetire || isBusy) return;
    const reason = retireReason.trim();
    if (reason.length === 0) {
      setError(gt`A reason is required to retire a fact.`);
      return;
    }
    setError(null);
    setBusyAction("retire");
    const result = await retireFact({
      environmentId: props.environmentId,
      input: { id: KiokuFactId.make(editingFact.id), reason },
    });
    setBusyAction(null);
    const errorMessage = extractMemoryCommandError(result, m, gt`Could not retire fact.`);
    if (errorMessage !== null) {
      setError(errorMessage);
      return;
    }
    setRetireReason("");
    setRetired(true);
  };

  const handleUnretire = async () => {
    if (editingFact === null || !canUpsert || isBusy) return;
    setBusyAction("retire");
    const restored = await writeFact(
      {
        id: editingFact.id,
        reactivate: true,
        name: memoryFactLabel(editingFact),
        description: editingFact.description ?? "",
        type: editingFact.type,
        account: editingFact.account,
        repo: editingFact.repo,
      },
      editingFact.body,
    );
    setBusyAction(null);
    if (restored) setRetired(false);
  };

  const handleAddLink = async () => {
    if (editingFact === null || !canLink || isBusy) return;
    const targetId = linkTargetId.trim();
    if (targetId.length === 0) {
      setError(gt`Choose a target fact or problem to link.`);
      return;
    }
    setError(null);
    setBusyAction("link");
    const trimmedNote = linkNote.trim();
    const result = await linkFacts({
      environmentId: props.environmentId,
      input: {
        fromId: KiokuLinkEndpointId.make(editingFact.id),
        toId: KiokuLinkEndpointId.make(targetId),
        edgeType: linkEdgeType,
        ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
        ...memoryWriteScope(account, repo),
      },
    });
    setBusyAction(null);
    const errorMessage = extractMemoryCommandError(result, m, gt`Could not add link.`);
    if (errorMessage !== null) {
      setError(errorMessage);
      return;
    }
    setLinkNote("");
  };

  const handleRemoveLink = async (link: KiokuFactLink) => {
    if (!canUnlink || isBusy) return;
    setError(null);
    setBusyAction("unlink");
    const result = await unlinkFacts({
      environmentId: props.environmentId,
      input: {
        fromId: KiokuLinkEndpointId.make(link.fromId),
        toId: KiokuLinkEndpointId.make(link.toId),
        edgeType: link.edgeType,
      },
    });
    setBusyAction(null);
    const errorMessage = extractMemoryCommandError(result, m, gt`Could not remove link.`);
    if (errorMessage !== null) {
      setError(errorMessage);
    }
  };

  const sheetTitle = editingFact !== null ? gt`Edit fact` : gt`New fact`;

  return (
    <Sheet title={sheetTitle} onClose={props.onClose} dismissDisabled={isBusy}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-3"
      >
        {access.isReadOnly ? (
          <Notice
            icon="exclamationmark.shield"
            message={gt`Read-only session: you do not have permission to modify memory facts.`}
          />
        ) : null}

        {error !== null ? <ErrorBanner message={error} /> : null}

        {editingFact !== null ? (
          <View className="flex-row items-center justify-between gap-2 rounded-2xl bg-grouped-card px-4 py-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text textRole="caption" className="font-mono text-foreground-muted">
                {editingFact.id}
              </Text>
              <Text textRole="footnote" className="text-foreground">
                {retired ? <T>Retired fact</T> : <T>Active fact</T>}
              </Text>
            </View>
            <Button
              label={retired ? gt`Unretire` : gt`Retire`}
              icon={retired ? "arrow.uturn.backward" : "archivebox"}
              tone={retired ? "secondary" : "danger"}
              size="compact"
              disabled={
                retired
                  ? !canUpsert || isBusy
                  : !access.canToggleRetire || retireReason.trim().length === 0
              }
              loading={busyAction === "retire"}
              onPress={() => void (retired ? handleUnretire() : handleRetire())}
            />
          </View>
        ) : null}

        {editingFact !== null && !retired ? (
          <TextInput
            accessibilityLabel={gt`Retire reason`}
            value={retireReason}
            readOnly={!canRetire || isBusy}
            onChangeText={setRetireReason}
            placeholder={gt`Reason for retiring this fact`}
            placeholderTextColorClassName="accent-placeholder"
            className="min-h-10 rounded-xl border border-input-border bg-input px-3 font-sans text-base text-foreground"
          />
        ) : null}

        <View className="overflow-hidden rounded-[22px] bg-grouped-card">
          <View className="gap-1.5 px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Name</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Fact name`}
              value={name}
              readOnly={!canUpsert || isBusy}
              onChangeText={setName}
              placeholder={gt`Short name of the fact`}
              placeholderTextColorClassName="accent-placeholder"
              className="min-h-9 font-sans text-base text-foreground"
            />
          </View>

          <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Description</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Fact description`}
              value={description}
              readOnly={!canUpsert || isBusy}
              onChangeText={setDescription}
              placeholder={gt`One-line summary (optional)`}
              placeholderTextColorClassName="accent-placeholder"
              className="min-h-9 font-sans text-base text-foreground"
            />
          </View>

          <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Body</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Fact body`}
              value={body}
              readOnly={!canUpsert || isBusy}
              onChangeText={setBody}
              multiline
              textAlignVertical="top"
              placeholder={gt`Context, rationale, and invariants…`}
              placeholderTextColorClassName="accent-placeholder"
              className="min-h-24 font-sans text-base text-foreground"
            />
          </View>

          <View className="gap-2 border-t border-border-subtle px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Type</T>
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {(MEMORY_FACT_TYPES.some((candidate) => candidate === factType)
                ? MEMORY_FACT_TYPES.map(String)
                : [factType, ...MEMORY_FACT_TYPES.map(String)]
              ).map((candidate) => (
                <Chip
                  key={candidate}
                  label={memoryEnumLabel(FACT_TYPE_LABELS, candidate, m)}
                  selected={factType === candidate}
                  disabled={!canUpsert || isBusy}
                  onPress={() => setFactType(candidate)}
                />
              ))}
            </View>
          </View>

          <View className="flex-row border-t border-border-subtle">
            <View className="flex-1 gap-1.5 px-4 py-3">
              <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                <T>Account</T>
              </Text>
              <TextInput
                accessibilityLabel={gt`Account`}
                value={account}
                readOnly={!canUpsert || isBusy}
                onChangeText={setAccount}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={gt`e.g. personal`}
                placeholderTextColorClassName="accent-placeholder"
                className="min-h-8 font-sans text-base text-foreground"
              />
            </View>
            <View className="flex-1 gap-1.5 border-l border-border-subtle px-4 py-3">
              <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                <T>Repository</T>
              </Text>
              <TextInput
                accessibilityLabel={gt`Repository`}
                value={repo}
                readOnly={!canUpsert || isBusy}
                onChangeText={setRepo}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={gt`Optional repo`}
                placeholderTextColorClassName="accent-placeholder"
                className="min-h-8 font-sans text-base text-foreground"
              />
            </View>
          </View>
        </View>

        <Button
          label={editingFact !== null ? gt`Save fact` : gt`Create fact`}
          tone="primary"
          fullWidth
          disabled={retired || !access.canSave}
          loading={busyAction === "save"}
          onPress={() => void handleSave()}
        />

        {editingFact !== null ? (
          <View className="gap-3 rounded-[22px] bg-grouped-card px-4 py-3.5">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Typed links</T>
            </Text>
            {existingLinks.length > 0 ? (
              <View className="gap-2">
                {existingLinks.map((link) => {
                  const key = `${link.fromId}:${link.edgeType}:${link.toId}`;
                  return (
                    <View
                      key={key}
                      className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-screen px-3 py-2.5"
                    >
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text textRole="footnote" className="font-t3-medium text-foreground">
                          <T>
                            <Var>{link.fromId}</Var> ·{" "}
                            <Var>{memoryEnumLabel(LINK_EDGE_TYPE_LABELS, link.edgeType, m)}</Var> ·{" "}
                            <Var>{link.toId}</Var>
                          </T>
                        </Text>
                        {link.note ? (
                          <Text textRole="caption" className="text-foreground-muted">
                            {link.note}
                          </Text>
                        ) : null}
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Remove link ${{ from: link.fromId }} to ${{ to: link.toId }}`}
                        disabled={!access.canRemoveLink}
                        onPress={() => void handleRemoveLink(link)}
                        hitSlop={8}
                        className="p-1.5 active:opacity-60"
                      >
                        <SymbolView
                          name="trash"
                          size={16}
                          tintColorClassName={
                            !access.canRemoveLink
                              ? "accent-foreground-muted"
                              : "accent-danger-foreground"
                          }
                        />
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text textRole="footnote" className="text-foreground-muted">
                <T>No links attached to this fact.</T>
              </Text>
            )}

            {linkTargets.length > 0 ? (
              <View className="gap-2.5 border-t border-border-subtle pt-3">
                <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                  <T>Relation</T>
                </Text>
                <View className="flex-row flex-wrap gap-1.5">
                  {MEMORY_LINK_EDGE_TYPES.map((edgeType) => (
                    <Chip
                      key={edgeType}
                      label={memoryEnumLabel(LINK_EDGE_TYPE_LABELS, edgeType, m)}
                      size="small"
                      selected={linkEdgeType === edgeType}
                      disabled={!canLink || isBusy}
                      onPress={() => setLinkEdgeType(edgeType)}
                    />
                  ))}
                </View>

                <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                  <T>Target node</T>
                </Text>
                <View className="flex-row flex-wrap gap-1.5">
                  {linkTargets.slice(0, 12).map((target) => (
                    <Chip
                      key={target.id}
                      label={`${target.id} · ${target.title}`}
                      size="small"
                      selected={linkTargetId === target.id}
                      disabled={!canLink || isBusy}
                      onPress={() => setLinkTargetId(target.id)}
                    />
                  ))}
                </View>

                <TextInput
                  accessibilityLabel={gt`Link note`}
                  value={linkNote}
                  readOnly={!canLink || isBusy}
                  onChangeText={setLinkNote}
                  placeholder={gt`Optional note explaining this link`}
                  placeholderTextColorClassName="accent-placeholder"
                  className="min-h-10 rounded-xl border border-input-border bg-input px-3 font-sans text-sm text-foreground"
                />
                <Button
                  label={gt`Add link`}
                  icon="link"
                  size="compact"
                  disabled={!access.canAddLink || linkTargetId.trim().length === 0}
                  loading={busyAction === "link"}
                  onPress={() => void handleAddLink()}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
