import { createContext, useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Toast } from "../../components/ui/Toast";

/** A notice only informs. The live card owns every action, because a notice can go stale. */
export interface QueueNotice {
  readonly message: string;
  readonly description?: string | undefined;
  readonly tone?: "danger";
}

const NOTICE_MS = 4500;

export const QueueNoticeContext = createContext<(notice: QueueNotice) => void>(() => {});

/** One result notice for every card, because an answered card leaves the list at once. */
export function QueueNoticeProvider(props: { readonly children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<QueueNotice | null>(null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- expires the notice on a timer, which is outside React
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <QueueNoticeContext value={setNotice}>
      {props.children}
      {notice ? (
        <View
          className="absolute inset-x-4"
          pointerEvents="box-none"
          style={{ bottom: Math.max(insets.bottom, 16) }}
        >
          <Toast
            message={notice.message}
            {...(notice.description === undefined ? {} : { description: notice.description })}
            tone={notice.tone ?? "success"}
            onDismiss={() => setNotice(null)}
          />
        </View>
      ) : null}
    </QueueNoticeContext>
  );
}
