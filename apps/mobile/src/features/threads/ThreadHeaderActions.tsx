import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View, useWindowDimensions } from "react-native";

import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useControlTheme } from "../../components/ui/useControlTheme";
import type { ThreadConstitutionRouteParams } from "./thread-settings-routes";

const tap = 48;

export function ThreadHeaderActions({
  target,
  role,
  width,
  actions = [],
  menus = [],
}: {
  readonly target: ThreadConstitutionRouteParams | null;
  readonly role?: string | null;
  readonly width?: number;
  readonly actions?: readonly AppBarAction[];
  readonly menus?: readonly AppBarMenu[];
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const overlap = useBarOverlap();
  const window = useWindowDimensions();
  const { fontSize } = useControlTheme();
  const visible = actions.filter((action) => !action.overflowOnly);
  const more = actions.filter((action) => action.overflowOnly);
  const buttons: readonly AppBarMenu[] = more.length
    ? [
        ...menus,
        {
          title: gt`More actions`,
          icon: "ellipsis",
          items: more.map((action) => ({
            id: action.accessibilityLabel,
            title: action.accessibilityLabel,
            subtitle: action.subtitle,
            disabled: action.disabled,
            onPress: action.onPress,
          })),
        },
      ]
    : menus;
  // Both rows have a stable height before the native menu triggers mount.
  const available =
    ((width || window.width) - tap * (visible.length + buttons.length) - 20) /
    ((window.fontScale * fontSize) / 16);
  const iconSize = Math.round(Math.min(28, (24 * fontSize) / 16));
  return (
    <View
      className="flex-row items-center bg-header"
      style={{ marginTop: overlap, height: tap, paddingHorizontal: 4 }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={role ? gt`Constitution: ${{ name: role }}` : gt`Constitution`}
        disabled={!target}
        accessibilityState={{ disabled: !target }}
        onPress={() => {
          if (target) navigation.navigate("ThreadConstitution", target);
        }}
        className="flex-1 flex-row items-center gap-1.5 active:opacity-60 disabled:opacity-50"
        style={{ height: tap, paddingStart: available >= 125 ? 12 : 4, paddingEnd: 4 }}
      >
        {available >= 125 ? (
          <SymbolView name="doc.text" size={17} tintColorClassName="accent-primary-text" />
        ) : null}
        <AppText
          numberOfLines={1}
          adjustsFontSizeToFit
          textRole={available >= 125 ? "footnote" : "caption"}
          className="shrink font-t3-medium text-primary-text"
        >{gt`Constitution`}</AppText>
        {role && available >= 165 ? (
          <AppText numberOfLines={1} textRole="label" className="shrink text-foreground-muted">
            · {role}
          </AppText>
        ) : null}
      </Pressable>
      {visible.map((action) => (
        <Pressable
          key={action.accessibilityLabel}
          accessibilityLabel={action.accessibilityLabel}
          accessibilityRole="button"
          accessibilityState={{ selected: action.selected, disabled: action.disabled }}
          disabled={action.disabled}
          onPress={action.onPress}
          className="items-center justify-center active:opacity-60 disabled:opacity-50"
          style={{ width: tap, height: tap }}
        >
          <SymbolView
            name={action.icon}
            size={iconSize}
            tintColorClassName={
              action.selected ? "accent-primary-text" : "accent-header-foreground"
            }
          />
        </Pressable>
      ))}
      {buttons.map((menu) => (
        <Menu
          key={menu.title}
          accessibilityRole="button"
          accessibilityLabel={menu.title}
          actions={menuActionsFromAppBarItems(menu.items)}
          title={menu.status ?? menu.title}
          onPressAction={({ nativeEvent }) => {
            const item = findAppBarMenuItem(menu.items, nativeEvent.event);
            if (item && !item.disabled) item.onPress();
          }}
        >
          <View className="items-center justify-center" style={{ width: tap, height: tap }}>
            <SymbolView
              name={menu.icon}
              size={iconSize}
              tintColorClassName="accent-header-foreground"
            />
          </View>
        </Menu>
      ))}
    </View>
  );
}
