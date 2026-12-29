import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";

/** Stands in for the native Markdown view. Each link becomes a button with its real address. */
export function SelectableMarkdownText(props: SelectableMarkdownTextProps) {
  return (
    <pre data-size={props.textStyle.fontSize}>
      {props.markdown}
      {[...props.markdown.matchAll(/\]\(<?([^)>]+)/g)].map(([, url = ""]) => (
        <button key={url} type="button" aria-label={url} onClick={() => props.onLinkPress?.(url)} />
      ))}
    </pre>
  );
}

/** What the texts read from the settings of the app. */
export const settings = {
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
  useAppearancePreferences: () => ({
    appearance: { baseFontSize: 16 },
    fontFamilies: {},
    themeVariables: { "--color-card-alt": "#000000", "--color-grouped-card": "#000000" },
  }),
};
