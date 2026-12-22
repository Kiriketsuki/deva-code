import type { CoordinatorQueuesTab } from "@deva/client-runtime/state/coordinator-queue-items";
import { useNavigation } from "@react-navigation/native";

export function useOpenQueues() {
  const navigation = useNavigation();
  return (section: CoordinatorQueuesTab) => navigation.navigate("CoordinatorQueues", { section });
}
