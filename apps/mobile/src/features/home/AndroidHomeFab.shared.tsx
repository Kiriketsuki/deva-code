import type { ReactNode } from "react";

export function AndroidHomeFabLayout(props: {
  readonly onStartNewTask: () => void;
  readonly children?: ReactNode;
  readonly paneWidth?: number;
  readonly disabled?: boolean;
  readonly reserveSafeAreaBottom?: boolean;
}) {
  return <>{props.children}</>;
}
