import {
  agentPlainText,
  hasAgentMarkdown,
  markdownWithoutEmbeds,
  type AgentMarkdownOptions,
} from "@deva/shared/agentMarkdown";
import type { ProjectId, ScopedThreadRef } from "@deva/contracts";
import { createContext, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View, type ViewInstance } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { resolveScaledTextRole } from "../../lib/appearancePreferences";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";
import { enrichedThreadLinkCustomization } from "../../native/useEnrichedLinkVariants";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const FADE_LINES = 2;
// A heading takes more room than a line and brings a margin that the card has already.
const HEADING_LINES = 2;
const HEADING_MARGIN = -8;
const startsWithHeading = (value: string) => /^\s*#{1,6}\s/.test(value);

// Invisible marks on single characters. The native view reports their boxes, and so where each line ends.
const LINE_PROBES = Array.from({ length: 120 }, (_, index) => ({
  start: index * 8,
  end: index * 8 + 1,
  color: "transparent",
}));

// The native parser can find an image that ours missed. An empty address keeps its placeholder and sends no request.
const blockImage = () => ({ uri: "" });

const ignoreLink = () => {};

/** The thread of a card, and its project when the item names one. */
export type AgentTextSource = ScopedThreadRef & { readonly projectId?: ProjectId | null };
export type OpenAgentLink = (url: string, source: AgentTextSource) => void;

/** Opens a link of a card as in a message. A sheet outside the navigator has only the browser. */
export const AgentLinkContext = createContext<OpenAgentLink>((url) => void tryOpenWebLink(url));

const THREAD_LINKS_OPTIONS: AgentMarkdownOptions = { threadLinks: true };

type AgentMarkdownProps = Omit<SelectableMarkdownTextProps, "markdown" | "textStyle"> & {
  readonly value: string;
  readonly threadLinks?: boolean;
  readonly style: Partial<SelectableMarkdownTextProps["textStyle"]> & {
    readonly fontSize: number;
    readonly lineHeight: number;
  };
};

/**
 * An agent wrote the text, so nothing in it loads by itself. Without `onLinkPress` it holds no
 * active link: a person who chooses an option can hit one by mistake.
 */
function AgentMarkdown({ value, style, threadLinks, ...props }: AgentMarkdownProps) {
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  return (
    <SelectableMarkdownText
      marginTop={startsWithHeading(value) ? HEADING_MARGIN : 0}
      {...props}
      onLinkPress={props.onLinkPress ?? ignoreLink}
      linkCustomization={threadLinks ? enrichedThreadLinkCustomization : props.linkCustomization}
      markdown={markdownWithoutEmbeds(
        value,
        props.onLinkPress ? "active" : "address",
        threadLinks ? THREAD_LINKS_OPTIONS : undefined,
      )}
      preserveSoftBreaks
      linkFilePaths={false}
      textStyle={{
        ...nativeTextStyle,
        headingFontSizes: Array<number>(6).fill(style.fontSize),
        ...style,
      }}
      resolveImageSource={blockImage}
    />
  );
}

/** Shows the first lines of a text and a control for the rest. */
export function FoldedAgentMarkdown({
  lines,
  surface,
  renderToggle,
  ...props
}: Pick<AgentMarkdownProps, "value" | "style" | "onLinkPress"> & {
  readonly lines: number;
  /** The color behind the text. The last lines fade into it. */
  readonly surface: string;
  readonly renderToggle: (expanded: boolean, onPress: () => void) => ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const bodyRef = useRef<ViewInstance>(null);
  const [height, setHeight] = useState(0);
  const [rendered, setRendered] = useState(false);
  const [lineEnd, setLineEnd] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const line = props.style.lineHeight * fontScale;
  const heading = startsWithHeading(props.value);
  const marginTop = heading ? HEADING_MARGIN : 0;
  const foldedHeight = (heading ? lines + HEADING_LINES : lines) * line;
  const fadeTop = foldedHeight - FADE_LINES * line;
  const long = height > foldedHeight + 1;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- the toggle depends on the rendered height; measuring before paint keeps the cards below in place
  useLayoutEffect(() => {
    setHeight(bodyRef.current?.getBoundingClientRect().height ?? 0);
  }, []);

  return (
    <>
      {/* overflow: "scroll" makes Yoga clip this box without a limit on the height of its child. */}
      <View style={expanded ? undefined : { maxHeight: foldedHeight, overflow: "scroll" }}>
        <View ref={bodyRef} onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <AgentMarkdown
            {...props}
            // Android reports the boxes of marks that arrive after its text, not of earlier ones.
            onRenderedTextChange={() => setRendered(true)}
            highlights={rendered && !expanded ? LINE_PROBES : undefined}
            onHighlightLayout={({ highlights }) => {
              if (highlights.length === 0) return;
              const ends = highlights.map((box) => marginTop + box.y + box.height);
              const last = Math.max(...ends.filter((end) => end <= foldedHeight + 1));
              // A tall code block is one box. Without a line end near the fold, the text fades out.
              setLineEnd(last >= fadeTop ? last : null);
            }}
          />
        </View>
        {long && !expanded ? (
          // Takes the touch, so a tap cannot open a link that the cover hides.
          <Pressable
            accessible={false}
            onPress={() => setExpanded(true)}
            className="absolute inset-x-0 bottom-0"
            style={{
              top: lineEnd ?? fadeTop,
              experimental_backgroundImage: `linear-gradient(to bottom, ${lineEnd === null ? themeColorWithAlpha(surface, 0) : surface}, ${surface} 60%)`,
            }}
          />
        ) : null}
      </View>
      {long ? renderToggle(expanded, () => setExpanded(!expanded)) : null}
    </>
  );
}

/** The size, the weight and the color of each text of a card, for the plain and the formatted view. */
const LOOKS = {
  body: { className: "text-sm text-foreground", color: "--color-foreground", selectable: true },
  prompt: { className: "font-t3-semibold", color: "--color-foreground" },
  closedPrompt: { role: "footnote", className: "font-t3-medium", color: "--color-foreground" },
  summary: {
    role: "footnote",
    className: "text-foreground-secondary",
    color: "--color-foreground-secondary",
  },
  description: {
    role: "label",
    className: "text-foreground-secondary",
    color: "--color-foreground-secondary",
  },
  rationale: { className: "text-foreground-muted", color: "--color-foreground-muted" },
} as const;
const LOOK_FONTS = { prompt: "semibold", closedPrompt: "medium" } as const;
/** What React Native gives a text without a role. Without this height, a formatted line is lower. */
const NATIVE_TEXT = { fontSize: 14, lineHeight: 18.6 };

export interface AgentTextProps {
  readonly value: string;
  readonly look: keyof typeof LOOKS;
  /** The thread of the card. It says in which project a link of the text opens. */
  readonly thread: AgentTextSource;
  readonly threadLinks?: boolean;
  readonly fold?: {
    readonly lines: number;
    readonly surface: "--color-card-alt" | "--color-grouped-card";
    readonly renderToggle: (expanded: boolean, onPress: () => void) => ReactNode;
  };
}

function FormattedAgentText({ value, look, thread, threadLinks, fold }: AgentTextProps) {
  const { appearance, fontFamilies, themeVariables } = useAppearancePreferences();
  const openLink = use(AgentLinkContext);
  const shown = LOOKS[look];
  const style = {
    ...("role" in shown ? resolveScaledTextRole(shown.role, appearance.baseFontSize) : NATIVE_TEXT),
    color: themeVariables[shown.color],
    ...(look in LOOK_FONTS && {
      fontFamily: fontFamilies[LOOK_FONTS[look as keyof typeof LOOK_FONTS]],
    }),
  };
  const opensLinks = look === "summary" || look === "rationale" || look === "body";
  const props = {
    value,
    style,
    ...(threadLinks && { threadLinks: true }),
    ...(opensLinks && { onLinkPress: (url: string) => openLink(url, thread) }),
  };
  if (!fold) return <AgentMarkdown {...props} />;
  const surface = themeVariables[fold.surface];
  // The measured lines belong to one text.
  return <FoldedAgentMarkdown key={value} {...props} {...fold} surface={surface} />;
}

/** A text of an agent on a card. A text without Markdown stays a plain one, which costs less. */
export function AgentText(props: AgentTextProps) {
  if (hasAgentMarkdown(props.value)) return <FormattedAgentText {...props} />;
  const { className, ...look } = LOOKS[props.look];
  return (
    <Text
      className={className}
      selectable={"selectable" in look ? look.selectable : undefined}
      textRole={"role" in look ? look.role : undefined}
    >
      {props.value}
    </Text>
  );
}

/** The name of a control that holds a formatted text. Without Markdown, the control names itself. */
export function agentTextLabel(parts: ReadonlyArray<string | null | undefined>) {
  const texts = parts.filter((part) => part != null);
  return texts.some(hasAgentMarkdown) ? texts.map(agentPlainText).join(", ") : undefined;
}
