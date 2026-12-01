import { getAppVersion, getShortAppVersion } from "../../lib/app-version";
import { AppVersionNotice } from "./components/AppVersionNotice";
import { OsDesktopFrame } from "./components/OsDesktopFrame";
import { OsMobileBottomNav } from "./components/OsMobileBottomNav";
import { OsSupplyPushProvider } from "./components/OsSupplyPushProvider";
import "./os-interface.css";
import "./os-editorial.css";

export default function OsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const version = getAppVersion("os");
  return (
    <div className="os-interface os-editorial-root" data-os-ui="editorial">
      <AppVersionNotice
        appId="os"
        appName="OS"
        initialVersion={version}
        initialShortVersion={getShortAppVersion(version)}
        pathPrefixes={["/os"]}
      />
      <OsSupplyPushProvider>
        <OsDesktopFrame>{children}</OsDesktopFrame>
      </OsSupplyPushProvider>
      <OsMobileBottomNav />
    </div>
  );
}
