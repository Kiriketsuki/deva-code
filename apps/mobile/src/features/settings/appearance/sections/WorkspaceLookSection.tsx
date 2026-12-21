import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { MOBILE_LOOK_NAMES } from "../../../../lib/mobileLook";
import { SettingsSection } from "../../components/SettingsSection";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";

export function WorkspaceLookSection() {
  const gt = useGT();
  const { isReady, mobileLook, setMobileLook } = useAppearancePreferences();
  return (
    <SettingsSection
      title={gt`Workspace look`}
      footer={gt`The look changes Home, the composer and Chrysaki accents. You can still choose a separate color theme below.`}
    >
      <View accessibilityRole="radiogroup">
        <ListChoiceRow
          label={MOBILE_LOOK_NAMES.dispatch}
          leading={
            <Image
              source={require("../../../../../assets/workspace/dispatch.png")}
              style={{ width: 30, height: 30 }}
              contentFit="contain"
              accessible={false}
            />
          }
          description={gt`Start with requests and updates. This is the default.`}
          selected={mobileLook === "dispatch"}
          disabled={!isReady}
          onPress={() => setMobileLook("dispatch")}
        />
        <ListChoiceRow
          label={MOBILE_LOOK_NAMES.atlas}
          leading={
            <Image
              source={require("../../../../../assets/workspace/atlas-core.png")}
              style={{ width: 32, height: 32 }}
              contentFit="contain"
              accessible={false}
            />
          }
          description={gt`Open Nexus first and follow reporting lines between threads.`}
          selected={mobileLook === "atlas"}
          disabled={!isReady}
          onPress={() => setMobileLook("atlas")}
          separated
        />
      </View>
    </SettingsSection>
  );
}
