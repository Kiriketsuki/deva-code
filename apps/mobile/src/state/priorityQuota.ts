import { createPriorityQuotaAtoms } from "@deva/client-runtime/state/priority-quota";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";
export const priorityQuota = createPriorityQuotaAtoms(
  connectionAtomRuntime,
  environmentCatalog.catalogValueAtom,
  environmentThreadShells.environmentThreadIndexAtom,
);
