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
      description={gt`Connect your phone via QR code or direct address over LAN, Tailscale, Cloudflare Tunnel, or a self-hosted relay.`}
      control={
        <Button size="sm" variant="outline" render={<Link to="/settings/access" />}>
          <T>Open pairing</T>
        </Button>
      }
    />
  );
}
