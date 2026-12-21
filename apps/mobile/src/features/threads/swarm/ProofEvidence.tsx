import { resolveSwarmScreenshotUrl } from "@deva/client-runtime/state/swarm-board";
import type { EnvironmentId, SwarmBoardScreenshot, SwarmBoardSnapshot } from "@deva/contracts";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { FilePreviewModal, type FilePreviewSource } from "../../../components/ui/FilePreviewModal";
import { CHRYSAKI } from "../../../lib/chrysaki";
import { useSwarmStateLabel } from "./SwarmMemberPills";
import {
  proofFrame,
  proofImageCacheKey,
  type BoardSource,
  type EvidenceSelection,
} from "./proof.logic";
import { swarmPostTime } from "./swarmBoard.logic";

const amber = CHRYSAKI["swarm-amber"];
const charcoal = CHRYSAKI["swarm-charcoal"];

function screenshotUri(base: string | null, shot: SwarmBoardScreenshot) {
  return base && shot.relativeUrl ? resolveSwarmScreenshotUrl(base, shot.relativeUrl) : null;
}

function EvidenceImage(props: {
  readonly uri: string | null;
  readonly cacheKey: string | undefined;
  readonly shot: SwarmBoardScreenshot;
  readonly onExpand?: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const { shot, uri, onExpand } = props;
  if (!uri || failed) {
    return (
      <View className="flex-1 items-center justify-center gap-1.5">
        <SymbolView name="photo" size={18} tintColor={CHRYSAKI.sub} />
        {onExpand && uri ? (
          <Pressable
            accessibilityRole="button"
            className="min-h-11 min-w-11 items-center justify-center px-3 active:opacity-70"
            onPress={() => setFailed(false)}
          >
            <Text textRole="label" className="text-center" style={{ color: amber }}>
              {gt`Image unavailable. Try again`}
            </Text>
          </Pressable>
        ) : onExpand ? (
          <Text textRole="label" className="px-3 text-center" style={{ color: CHRYSAKI.sub }}>
            {gt`Image unavailable. Refresh the board after reconnecting.`}
          </Text>
        ) : null}
      </View>
    );
  }
  const image = (
    <Image
      accessible={false}
      source={{ uri, cacheKey: props.cacheKey }}
      cachePolicy="memory-disk"
      style={{ width: "100%", height: "100%" }}
      contentFit={onExpand ? "contain" : "cover"}
      onError={() => setFailed(true)}
    />
  );
  if (!onExpand) return image;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Expand screenshot from ${{ agent: shot.agent }}, ${{ caption: shot.caption || shot.fileName }}`}
      className="flex-1 active:opacity-80"
      onPress={() => onExpand({ kind: "image", uri, name: shot.fileName })}
    >
      {image}
      <View
        className="absolute bottom-2 right-2 size-8 items-center justify-center rounded-lg"
        style={{ backgroundColor: charcoal }}
      >
        <SymbolView name="arrow.up.left.and.arrow.down.right" size={16} tintColor={CHRYSAKI.ink} />
      </View>
    </Pressable>
  );
}

export function ProofEvidence(props: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: SwarmBoardSnapshot;
  readonly selection: EvidenceSelection | null;
  readonly onSelect: (selection: EvidenceSelection) => void;
  readonly onShowSource: (source: BoardSource) => void;
  readonly httpBaseUrl: string | null;
}) {
  const gt = useGT();
  const stateLabel = useSwarmStateLabel();
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const { snapshot, httpBaseUrl } = props;
  const { shot, index, start, thumbnails, post } = proofFrame(snapshot, props.selection);
  const count = snapshot.screenshots.length;
  const agent = shot?.agent ?? post?.agent;
  if (agent === undefined) {
    return (
      <Text
        textRole="footnote"
        className="py-2 text-foreground-muted"
      >{gt`No screenshots or posts yet`}</Text>
    );
  }
  const member = snapshot.members.find((worker) => worker.name === agent);
  const source = post ? { seq: post.seq } : member ? { agent } : null;
  const select = (item: SwarmBoardScreenshot) =>
    props.onSelect({ swarmId: snapshot.swarmId, shotId: item.id });
  const cacheKey = (item: SwarmBoardScreenshot) =>
    proofImageCacheKey(props.environmentId, snapshot.swarmId, item);
  const uri = shot ? screenshotUri(httpBaseUrl, shot) : null;
  const time = swarmPostTime(shot?.time ?? post?.time ?? "");
  return (
    <View
      className="gap-2 rounded-xl border border-border p-3"
      style={{ backgroundColor: charcoal }}
    >
      <View className="flex-row flex-wrap items-center gap-2">
        <SymbolView name={shot ? "photo" : "text.alignleft"} size={17} tintColor={amber} />
        <Text
          textRole="footnote"
          className="min-w-0 flex-1 font-t3-semibold"
          numberOfLines={2}
          style={{ color: CHRYSAKI.ink }}
        >
          {agent}
        </Text>
        {member ? (
          <Text
            textRole="caption"
            className="shrink font-t3-medium"
            style={{
              color: member.lastStepFailed
                ? CHRYSAKI.bad
                : member.state === "working"
                  ? CHRYSAKI.ok
                  : CHRYSAKI.sub,
            }}
          >
            {member.lastStepFailed ? gt`Last step failed` : stateLabel(member.state)}
          </Text>
        ) : null}
      </View>
      {shot ? (
        <View
          className="w-full overflow-hidden rounded-lg"
          style={{ aspectRatio: 16 / 9, backgroundColor: CHRYSAKI.rail }}
        >
          <EvidenceImage
            key={uri ?? shot.id}
            cacheKey={cacheKey(shot)}
            uri={uri}
            shot={shot}
            onExpand={setPreview}
          />
        </View>
      ) : null}
      <Text
        accessibilityLiveRegion="polite"
        textRole="footnote"
        numberOfLines={4}
        style={{ color: CHRYSAKI.ink }}
      >
        {shot ? shot.caption || shot.fileName : post?.text || gt`Latest post`}
      </Text>
      {count > 1 ? (
        <View className="flex-row flex-wrap gap-1.5">
          {thumbnails.map((item, i) => {
            const selected = item.id === shot?.id;
            const thumbnail = screenshotUri(httpBaseUrl, item);
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={gt`Screenshot ${{ position: start + i + 1 }} of ${{ count }} from ${{ agent: item.agent }}, ${{ caption: item.caption || item.fileName }}`}
                className="h-12 min-w-11 flex-1 overflow-hidden rounded-lg border-2 active:opacity-70"
                style={{
                  maxWidth: 72,
                  borderColor: selected ? amber : CHRYSAKI.line,
                  backgroundColor: CHRYSAKI.rail,
                }}
                onPress={() => select(item)}
              >
                <EvidenceImage
                  key={thumbnail ?? item.id}
                  cacheKey={cacheKey(item)}
                  uri={thumbnail}
                  shot={item}
                />
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <View className="flex-row flex-wrap items-center justify-between gap-x-2">
        {count > 1 ? (
          <View className="flex-row items-center">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Previous screenshot`}
              className="size-11 items-center justify-center active:opacity-70"
              onPress={() => select(snapshot.screenshots[(index + count - 1) % count]!)}
            >
              <SymbolView name="chevron.left" size={16} tintColor={amber} />
            </Pressable>
            <Text textRole="label" className="font-t3-medium tabular-nums" style={{ color: amber }}>
              {index + 1} / {count}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Next screenshot`}
              className="size-11 items-center justify-center active:opacity-70"
              onPress={() => select(snapshot.screenshots[(index + 1) % count]!)}
            >
              <SymbolView name="chevron.right" size={16} tintColor={amber} />
            </Pressable>
          </View>
        ) : (
          <Text textRole="caption" style={{ color: amber }}>
            {time || (shot ? gt`Screenshot` : gt`Latest post`)}
          </Text>
        )}
        {source ? (
          <Pressable
            accessibilityRole="button"
            className="min-h-11 min-w-11 flex-row items-center justify-center gap-1 active:opacity-70"
            onPress={() => props.onShowSource(source)}
          >
            <Text
              textRole="label"
              className="shrink font-t3-medium"
              style={{ color: CHRYSAKI.action }}
            >
              {post ? gt`Open post #${{ number: post.seq }}` : gt`Worker posts`}
            </Text>
            <SymbolView name="arrow.up.right" size={15} tintColor={CHRYSAKI.action} />
          </Pressable>
        ) : null}
      </View>
      {preview ? (
        <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      ) : null}
    </View>
  );
}
