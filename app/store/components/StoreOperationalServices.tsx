"use client";

import { usePathname } from "next/navigation";
import { StoreNativeOrderNotifier } from "./StoreNativeOrderNotifier";
import { StoreOrderPushRecovery } from "./StoreOrderPushRecovery";
import { StoreInventorySyncStatus } from "./StoreInventorySyncStatus";
import { StorePrintStation } from "./StorePrintStation";
import { StoreHqAlert } from "./StoreHqAlert";
import { canReceiveHqAlert } from "../../../lib/store-hq-alert-policy";
import { StoreVersionNotice } from "./StoreVersionNotice";

export function StoreOperationalServices({ fullWorkbench, employeeId, pushSessionId, initialVersion, initialShortVersion }: {
  fullWorkbench: boolean;
  employeeId?: string;
  pushSessionId?: string;
  initialVersion: string;
  initialShortVersion: string;
}) {
  const pathname = usePathname();
  // A direct debug-page load must never briefly mount live order/print feeds
  // while the client is still resolving its route.
  const route = pathname?.replace(/\/+$/, "");
  if (!route || ["/store/pos/debug", "/store/pos/customer-display/debug"].includes(route)) return null;
  const shouldRestorePush = fullWorkbench && pushSessionId && !["/store/login", "/store/logout"].includes(route);

  return <>
    {fullWorkbench && canReceiveHqAlert(route) ? <StoreHqAlert /> : null}
    <StoreVersionNotice initialVersion={initialVersion} initialShortVersion={initialShortVersion} />
    {shouldRestorePush ? <StoreOrderPushRecovery sessionId={pushSessionId} /> : null}
    {fullWorkbench ? <><StoreNativeOrderNotifier /><StorePrintStation employeeId={employeeId} /><StoreInventorySyncStatus employeeId={employeeId} /></> : null}
  </>;
}
