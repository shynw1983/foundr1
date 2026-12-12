"use client";

import { LogOut, Settings, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { NotificationMenu } from "./NotificationMenu";
import { OsLanguagePicker } from "./OsTranslationProvider";
import { OsStoreContextPicker } from "./OsStoreContextPicker";
import { QuickOperationsDashboard } from "./QuickOperationsDashboard";
import { getCachedCurrentEmployee, loadCurrentEmployee, type CurrentEmployee } from "./currentEmployeeStore";
import { useCloseOnOutside } from "./useCloseOnOutside";

const roleLabels: Record<string, string> = {
  owner: "本部オーナー",
  manager: "本部マネージャー",
  store_owner: "加盟店オーナー",
  store_manager: "店長",
  store_terminal: "店舗Pad",
  staff: "Staff",
  buyer: "購入担当"
};

function getInitial(name: string) {
  return name.trim().slice(0, 1).toUpperCase() || "U";
}

export function UserBadge({
  showNotifications = true,
  showLanguagePicker = true,
  showQuickActions = true,
  showOsLink = false,
  showStorePicker = true,
  showStorePickerInAccount = false,
  logoutHref = "/os/logout"
}: {
  showNotifications?: boolean;
  showLanguagePicker?: boolean;
  showQuickActions?: boolean;
  showOsLink?: boolean;
  showStorePicker?: boolean;
  showStorePickerInAccount?: boolean;
  logoutHref?: string;
}) {
  const [employee, setEmployee] = useState<CurrentEmployee | null>(() => getCachedCurrentEmployee());
  const [isOsSurface, setIsOsSurface] = useState(false);
  const accountMenuRef = useRef<HTMLDetailsElement | null>(null);

  useEffect(() => {
    setIsOsSurface(window.location.pathname === "/os" || window.location.pathname.startsWith("/os/"));
  }, []);

  useEffect(() => {
    let isMounted = true;

    async function loadCurrentUser() {
      const currentEmployee = await loadCurrentEmployee();
      if (isMounted) setEmployee(currentEmployee);
    }

    void loadCurrentUser();

    return () => {
      isMounted = false;
    };
  }, []);

  useCloseOnOutside(accountMenuRef, () => {
    if (accountMenuRef.current) accountMenuRef.current.open = false;
  }, Boolean(employee));

  if (!employee) {
    return (
      <div className="user-panel">
        <span className="user-badge user-badge-muted">
          <span className="user-avatar" aria-hidden="true">...</span>
          <span className="user-badge-name">ログイン確認中</span>
        </span>
        {showNotifications ? <span className="notification-placeholder" aria-hidden="true" /> : null}
        {showLanguagePicker ? <OsLanguagePicker /> : null}
      </div>
    );
  }

  return (
    <div className="user-panel">
      {showStorePicker ? <OsStoreContextPicker /> : null}
      {showQuickActions && isOsSurface && ["owner", "manager", "store_owner", "store_manager"].includes(employee.role)
        ? <QuickOperationsDashboard employee={employee} />
        : null}
      <details className="account-menu" ref={accountMenuRef}>
        <summary className="user-badge" title={`ログインID: ${employee.loginId}`}>
          <span className="user-avatar" aria-hidden="true">{getInitial(employee.name)}</span>
          <span className="user-badge-meta">
            <span className="user-badge-name" data-i18n-ignore>{employee.name}</span>
            <span className="user-badge-role">{roleLabels[employee.role] ?? employee.role}</span>
          </span>
        </summary>
        <div className="account-menu-panel">
          <div className="account-menu-user">
            <UserRound size={16} />
            <div data-i18n-ignore>
              <strong>{employee.name}</strong>
              <span>{employee.loginId}</span>
            </div>
          </div>
          {showStorePickerInAccount && ["owner", "manager"].includes(employee.role) ? (
            <OsStoreContextPicker label="OS全体の対象店舗" />
          ) : null}
          {showOsLink ? <a href="/os"><Settings size={16} />OS 管理画面</a> : null}
          <a href={logoutHref}>
            <LogOut size={16} />
            ログアウト
          </a>
        </div>
      </details>
      {showNotifications ? <NotificationMenu /> : null}
      {showLanguagePicker ? <OsLanguagePicker /> : null}
    </div>
  );
}
