import { msg, type M } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";

export function showLocalRoleWarning(m: M) {
  Dialog.alert(
    m(msg("This role belongs to another computer")),
    m(
      msg(
        "Choose a built-in role before moving this draft. Roles with the same name can have different permissions.",
      ),
    ),
  );
}
