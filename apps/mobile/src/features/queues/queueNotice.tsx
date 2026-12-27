import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Toast } from "../../components/ui/Toast";

/** A notice only informs. The live card owns every action, because a notice can go stale. */
export interface QueueNotice {
  readonly message: string;
  readonly description?: string | undefined;
  readonly tone?: "danger";
}

const NOTICE_MS = 4500;

interface Result extends QueueNotice {
  readonly id: number;
  readonly itemKey: string;
}

export const QueueNoticeContext = createContext<(itemKey: string, notice: QueueNotice) => void>(
  () => {},
);

function QueueResult({ notice, dismiss }: { notice: Result; dismiss: (id: number) => void }) {
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- each success has its own expiry timer
  useEffect(() => {
    if (notice.tone === "danger") return;
    const timer = setTimeout(() => dismiss(notice.id), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, dismiss]);
  return (
    <Toast
      message={notice.message}
      {...(notice.description === undefined ? {} : { description: notice.description })}
      tone={notice.tone ?? "success"}
      onDismiss={() => dismiss(notice.id)}
    />
  );
}

/** One result notice for every card, because an answered card leaves the list at once. */
export function QueueNoticeProvider(props: { readonly children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [notices, setNotices] = useState<readonly Result[]>([]);
  const nextId = useRef(0);
  const notify = useCallback((itemKey: string, notice: QueueNotice) => {
    const result = { ...notice, itemKey, id: ++nextId.current };
    setNotices((all) => [
      result,
      ...(notice.tone === "danger"
        ? all
        : all.filter((entry) => entry.itemKey !== itemKey || entry.tone !== "danger")),
    ]);
  }, []);
  const dismiss = useCallback((id: number) => {
    setNotices((all) => all.filter((entry) => entry.id !== id));
  }, []);
  return (
    <QueueNoticeContext value={notify}>
      {props.children}
      {notices.length > 0 ? (
        <ScrollView
          className="absolute inset-x-4 max-h-[50%]"
          contentContainerClassName="gap-2"
          keyboardShouldPersistTaps="handled"
          style={{ bottom: Math.max(insets.bottom, 16) }}
        >
          {notices.map((notice) => (
            <QueueResult key={notice.id} notice={notice} dismiss={dismiss} />
          ))}
        </ScrollView>
      ) : null}
    </QueueNoticeContext>
  );
}
