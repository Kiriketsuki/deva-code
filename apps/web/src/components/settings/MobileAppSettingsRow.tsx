import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function MobileAppSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("mobile-app")}
      description={gt`Use Sharing & access to create a one-time link. Scan its QR code in Add environment on your phone.`}
      control={
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/access" hash="connect-phone" hashScrollIntoView={false} />}
        >
          <T>Open pairing</T>
        </Button>
      }
    />
  );
}
