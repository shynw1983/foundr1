"use client";

import type { ReactNode } from "react";
import { SupplyPushProvider, useSupplyPush } from "../../components/SupplyPushProvider";

export function OsSupplyPushProvider({ children }: { children: ReactNode }) {
  return <SupplyPushProvider surface="os">{children}</SupplyPushProvider>;
}

export const useOsSupplyPush = useSupplyPush;
