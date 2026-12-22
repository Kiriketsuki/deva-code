import { useGT } from "gt-react-native";
import { createContext, useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Toast } from "../../components/ui/Toast";

export interface QueueNotice {
  readonly message: string;
  readonly description?: string | undefined;
  readonly tone?: "danger";
  /** A notice with a retry stays until the user acts on it. */
  readonly onRetry?: () => void;
}

const NOTICE_MS = 4500;

export const QueueNoticeContext = createContext<(notice: QueueNotice | null) => void>(() => {});

/** One result notice for every card, because an answered card leaves the list at once. */
export function QueueNoticeProvider(props: { readonly children: ReactNode }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<QueueNotice | null>(null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- expires the notice on a timer, which is outside React
  useEffect(() => {
    if (notice === null || notice.onRetry) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const retry = notice?.onRetry;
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
            {...(retry
              ? {
                  action: {
                    label: gt`Retry`,
                    onPress: () => {
                      setNotice(null);
                      retry();
                    },
                  },
                }
              : {})}
            onDismiss={() => setNotice(null)}
          />
        </View>
      ) : null}
    </QueueNoticeContext>
  );
}
