import { useGT } from "gt-react-native";
import { Platform, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { EmptyState } from "../../components/ui/EmptyState";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import { cn } from "../../lib/cn";
import { QueueControls } from "../queues/QueueControls";
import { useOpenQueues } from "../queues/useOpenQueues";
import type { HomeEmptyState } from "./home-empty-state";

/** Home without a thread, a pending task or a folder. */
export function HomeEmpty(props: {
  readonly entries?: React.ReactNode;
  readonly state: HomeEmptyState;
  readonly hasConnections: boolean;
  /** False where the pane around this list draws the controls itself. */
  readonly showsQueueControls: boolean;
  readonly className?: string | undefined;
  readonly insets: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  };
  readonly onAddConnection: () => void;
}) {
  const gt = useGT();
  const openQueues = useOpenQueues();
  const { state, insets } = props;
  return (
    <View
      className={cn("flex-1 items-center justify-center px-8", props.className)}
      style={{
        paddingBottom: insets.bottom,
        paddingTop: insets.top,
        paddingLeft: 32 + insets.left,
        paddingRight: 32 + insets.right,
      }}
    >
      {/* The filter row holds the controls on iOS, and it needs a list. Android has them in the bar. */}
      {Platform.OS === "ios" && props.showsQueueControls && props.hasConnections ? (
        <View className="absolute" style={{ top: insets.top, left: 20 + insets.left }}>
          <QueueControls onOpen={openQueues} />
        </View>
      ) : null}
      <View className="w-full max-w-[430px]">
        {props.entries}
        <EmptyState
          title={state.title}
          detail={
            state.showsAddEnvironment && !props.hasConnections
              ? gt`Pair your phone with a computer that runs Deva Code. Your projects stay on the computer.`
              : state.detail
          }
          actionLabel={state.showsAddEnvironment ? gt`Add environment` : undefined}
          onAction={state.showsAddEnvironment ? props.onAddConnection : undefined}
          action={
            Platform.OS === "android" && state.showsAddEnvironment ? (
              <FloatingActionButton
                label={gt`Add environment`}
                icon="plus"
                variant="extended"
                tone="primary"
                onPress={props.onAddConnection}
              />
            ) : undefined
          }
          variant="plain"
        />
        {state.loading ? (
          <View className="mt-4 items-center">
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          </View>
        ) : null}
      </View>
    </View>
  );
}
