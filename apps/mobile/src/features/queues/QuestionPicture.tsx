import { visualImageName } from "@deva/client-runtime/state/visual-artifacts";
import type { CoordinatorVisualImageArtifact, EnvironmentId } from "@deva/contracts";
import { agentPlainText } from "@deva/shared/agentMarkdown";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import {
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { assetImageSource } from "../../lib/assetImageSource";
import { cn } from "../../lib/cn";
import { useCardImage } from "./useCardImage";
import { useVisualVisible } from "./visualLoading";

type Picture = {
  readonly id: string;
  readonly title: string;
  readonly image: CoordinatorVisualImageArtifact;
};

type GalleryProps = {
  readonly environmentId: EnvironmentId;
  readonly pictures: readonly Picture[];
  readonly index: number;
};

function ReadingView({
  ratio,
  children,
}: {
  readonly ratio: number;
  readonly children: ReactNode;
}) {
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  // Limit the scroll area to the decoded picture. A wide screenshot can have large empty margins at fit.
  const width = 3 * Math.min(frame.width, frame.height * ratio);
  const height = width / ratio;
  return (
    <View className="flex-1" onLayout={({ nativeEvent: { layout } }) => setFrame(layout)}>
      <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }}>
        <ScrollView
          style={{ width: Math.max(frame.width, width) }}
          contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center" }}
        >
          <View style={{ width, height }}>{children}</View>
        </ScrollView>
      </ScrollView>
    </View>
  );
}

function PictureContent({
  environmentId,
  picture,
  zoomed,
  open,
}: {
  readonly environmentId: EnvironmentId;
  readonly picture: Picture;
  readonly zoomed?: boolean;
  readonly open?: () => void;
}) {
  const gt = useGT();
  const { image } = picture;
  const [ratio, setRatio] = useState<number | null>(null);
  const { visible, url, resource, failed, retry, setFailedUrl } = useCardImage(
    environmentId,
    image,
  );
  const name = visualImageName(image) ?? agentPlainText(picture.title);
  if (failed)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}. ${gt`Could not load the picture.`} ${gt`Retry`}`}
        className="flex-1 items-center justify-center gap-1 px-1 active:opacity-70"
        onPress={retry}
      >
        <Text className="text-center text-xs text-foreground-secondary" numberOfLines={2}>
          {name}
        </Text>
        <Text textRole="footnote" className="text-primary-text">{gt`Retry`}</Text>
      </Pressable>
    );
  if (!url) return visible ? <AppActivityIndicator /> : null;
  // The agent supplies an attachment id, never a URL, a file name or an action.
  const content = (
    <Image
      source={assetImageSource(environmentId, resource, url)}
      cachePolicy="memory-disk"
      accessible={!open}
      accessibilityLabel={name}
      contentFit="contain"
      style={{ width: "100%", height: "100%" }}
      onLoad={
        open
          ? undefined
          : ({ source }) => {
              if (source.width > 0 && source.height > 0) setRatio(source.width / source.height);
            }
      }
      onError={() => setFailedUrl(url)}
    />
  );
  if (zoomed && ratio) return <ReadingView ratio={ratio}>{content}</ReadingView>;
  if (!open) return content;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={gt`Open ${{ name }}`}
      className="flex-1 active:opacity-70"
      onPress={open}
    >
      {content}
      <View
        pointerEvents="none"
        className="absolute right-1.5 bottom-1.5 size-6 items-center justify-center rounded-lg bg-black/75"
      >
        <SymbolView name="arrow.up.left.and.arrow.down.right" size={14} tintColor="#ffffff" />
      </View>
    </Pressable>
  );
}

function Gallery({
  environmentId,
  pictures,
  index,
  close,
}: GalleryProps & { readonly close: () => void }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const pages = useRef<ScrollViewInstance>(null);
  const [page, setCurrent] = useState(index);
  const [zoomed, setZoomed] = useState(false);
  const scale = zoomed ? "1×" : "3×";
  const current = Math.min(page, pictures.length - 1);
  return (
    <Modal
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
    >
      <View
        className="flex-1 bg-screen"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <View className="flex-row items-center gap-2 pr-2 pl-4">
          <Text
            className="flex-1 font-t3-semibold"
            numberOfLines={2}
            accessibilityLiveRegion="polite"
          >
            {agentPlainText(pictures[current]!.title)}
          </Text>
          <Pressable
            accessibilityLabel={scale}
            accessibilityRole="button"
            className="size-12 items-center justify-center active:opacity-70"
            onPress={() => setZoomed(!zoomed)}
          >
            <Text className="font-t3-medium text-primary-text">{scale}</Text>
          </Pressable>
          <Pressable
            accessibilityLabel={gt`Close image`}
            accessibilityRole="button"
            className="size-12 items-center justify-center active:opacity-70"
            onPress={close}
          >
            <SymbolView name="xmark" size={22} tintColorClassName="accent-foreground" />
          </Pressable>
        </View>
        <ScrollView
          key={width}
          ref={pages}
          horizontal
          scrollEnabled={!zoomed}
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          contentOffset={{ x: current * width, y: 0 }}
          onMomentumScrollEnd={({ nativeEvent }) =>
            setCurrent(
              Math.max(
                0,
                Math.min(pictures.length - 1, Math.round(nativeEvent.contentOffset.x / width)),
              ),
            )
          }
        >
          {pictures.map((item, i) => (
            <View
              key={item.id}
              className="gap-2 px-3 pb-2"
              style={{ width }}
              accessibilityElementsHidden={i !== current}
              importantForAccessibility={i === current ? "auto" : "no-hide-descendants"}
            >
              <View className="flex-1 justify-center overflow-hidden rounded-xl border border-border bg-subtle">
                {Math.abs(i - current) <= 1 ? (
                  <PictureContent
                    key={item.image.attachmentId}
                    environmentId={environmentId}
                    picture={item}
                    zoomed={zoomed && i === current}
                  />
                ) : null}
              </View>
              {item.image.caption?.trim() ? (
                <Text
                  textRole="footnote"
                  className="text-center text-foreground-secondary"
                  numberOfLines={3}
                >
                  {item.image.caption}
                </Text>
              ) : null}
            </View>
          ))}
        </ScrollView>
        {pictures.length > 1 ? (
          <View className="flex-row flex-wrap justify-center">
            {pictures.map((picture, i) => (
              <Pressable
                key={picture.id}
                accessibilityRole="button"
                accessibilityLabel={agentPlainText(picture.title)}
                accessibilityState={{ selected: current === i }}
                className="size-11 items-center justify-center"
                onPress={() => {
                  setZoomed(false);
                  setCurrent(i);
                  pages.current?.scrollTo({ x: i * width, animated: false });
                }}
              >
                <View
                  className={cn(
                    "size-2 rounded-full",
                    current === i ? "bg-primary" : "bg-foreground-muted",
                  )}
                />
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

export function QuestionPicture(props: GalleryProps & { readonly fullWidth: boolean }) {
  const [open, setOpen] = useState(false);
  const visible = useVisualVisible();
  if (open && !visible) setOpen(false);
  const picture = props.pictures[props.index]!;
  const portrait = props.pictures.some(
    ({ image }) =>
      image.width !== undefined && image.height !== undefined && image.height > image.width * 1.4,
  );
  return (
    <>
      <View
        className={cn(
          "justify-center overflow-hidden bg-subtle",
          props.fullWidth && "rounded-xl",
          portrait ? "h-60" : props.fullWidth ? "h-44" : "h-40",
        )}
      >
        <PictureContent
          key={picture.image.attachmentId}
          environmentId={props.environmentId}
          picture={picture}
          open={() => {
            Keyboard.dismiss();
            setOpen(true);
          }}
        />
      </View>
      {picture.image.caption?.trim() ? (
        <Text className="px-2 py-1 text-xs text-foreground-secondary">{picture.image.caption}</Text>
      ) : null}
      {open && visible ? <Gallery {...props} close={() => setOpen(false)} /> : null}
    </>
  );
}
