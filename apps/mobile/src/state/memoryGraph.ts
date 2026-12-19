import { createMemoryGraphState } from "@deva/client-runtime/state/memoryGraph";

import { connectionAtomRuntime } from "../connection/runtime";

export const memoryGraph = createMemoryGraphState(connectionAtomRuntime);
