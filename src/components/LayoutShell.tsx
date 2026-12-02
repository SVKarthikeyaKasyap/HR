import React, { useState } from 'react';
import {
  BarChart3,
  Bell,
  Bot,
  Building2,
  CalendarCheck,
  Clock,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Search,
  Settings,
  Shield,
  Sun,
  UserCheck,
  UserCircle,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

export type NavSection =
  | 'dashboard'
  | 'employees'
  | 'attendance'
  | 'leaves'
  | 'onboarding'
  | 'ai_assistant'
  | 'analytics'
  | 'network_security'
  | 'notifications'
  | 'settings'
  | 'profile';

interface LayoutShellProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  globalSearch: string;
  onGlobalSearchChange: (q: string) => void;
  unreadNotifications: number;
  children: React.ReactNode;
}

export function LayoutShell({
  activeSection,
  onSelectSection,
  globalSearch,
  onGlobalSearchChange,
  unreadNotifications,
  children,
}: LayoutShellProps) {
  const { session, theme, toggleTheme, logout, setSwitchingOrg, browserNetwork } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isAdmin = session?.user.role === 'SUPER_ADMIN';
  const allowedModules = session?.network.allowedModules || [];

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    adminOnly?: boolean;
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'employees', label: 'Employee Management', icon: Users },
    { id: 'attendance', label: 'Attendance', icon: Clock },
    { id: 'leaves', label: 'Leave Management', icon: CalendarCheck },
    { id: 'onboarding', label: 'Onboarding', icon: UserCheck },
    { id: 'ai_assistant', label: 'AI HR Assistant', icon: Bot },
    { id: 'analytics', label: 'HR Analytics', icon: BarChart3 },
    { id: 'network_security', label: 'WiFi & Network Security', icon: Shield, adminOnly: true },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'profile', label: 'Profile', icon: UserCircle },
  ];

  const visibleNav = navItems.filter(
    (item) =>
      (!item.adminOnly || isAdmin) &&
      (item.id === 'profile' || allowedModules.length === 0 || allowedModules.includes(item.id)),
  );
  const currentTitle = visibleNav.find((n) => n.id === activeSection)?.label || 'Dashboard';

  const renderSidebarLinks = () => (
    <div className="flex flex-col h-full justify-between py-5 px-3">
      <div className="space-y-6">
        <div className="px-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white font-semibold text-sm">
              A
            </div>
            <span className="font-display font-semibold text-base tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
              AegisHR
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            aria-label="Close navigation menu"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="space-y-1" aria-label="Primary Navigation">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="flex items-center gap-3 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'notifications' && unreadNotifications > 0 && (
                  <span className="font-mono text-xs text-blue-600 dark:text-blue-400 tabular-nums">
                    {unreadNotifications}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-1">
        <div className="px-3 mb-2 text-xs text-slate-500 dark:text-slate-400 space-y-0.5">
          <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
            {session?.user.displayName}
          </div>
          <div className="truncate">{session?.user.role.replace('_', ' ')}</div>
          {session?.activeOrganization && (
            <div className="font-mono text-[11px] text-slate-400 truncate">
              {session.activeOrganization.code}
            </div>
          )}
          <div className="pt-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                browserNetwork.checkStatus === 'offline'
                  ? 'bg-red-500'
                  : browserNetwork.checkStatus === 'checking'
                    ? 'bg-blue-500 animate-pulse'
                    : session?.network.isReadOnly
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
              }`}
            />
            <span className="truncate">
              {session?.network.matchedName || 'Unregistered Network'}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            setSwitchingOrg(true);
          }}
          className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-slate-600 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-blue-950/30 transition-colors"
        >
          <Building2 className="w-4 h-4 shrink-0" />
          <span>Switch / Create Org</span>
        </button>
        <button
          type="button"
          onClick={() => logout()}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-slate-600 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-950/30 transition-colors"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#0D1320]">
        <div className="sticky top-0 h-screen overflow-y-auto">{renderSidebarLinks()}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-full bg-white dark:bg-[#0D1320] border-r border-slate-200 dark:border-slate-800 h-full overflow-y-auto z-10">
            {renderSidebarLinks()}
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Navigation Bar */}
        <header className="sticky top-0 z-30 h-16 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800/80 bg-white/90 dark:bg-[#0D1320]/90 backdrop-blur-md flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-medium text-slate-500 dark:text-slate-400 truncate hidden sm:inline">
                {session?.activeOrganization?.name || session?.organization?.organizationName || 'Organization'}
              </span>
              {session?.activeOrganization?.code && (
                <span className="hidden md:inline font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                  {session.activeOrganization.code}
                </span>
              )}
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
                {currentTitle}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (isAdmin) onSelectSection('network_security');
              }}
              title={`Active Network: ${session?.network.matchedName || 'Unregistered'} · Verified IP: ${session?.network.sourceIp || '...'} · Live Check: ${browserNetwork.checkStatus}${browserNetwork.lastVerifiedAt ? ` (${new Date(browserNetwork.lastVerifiedAt).toLocaleTimeString()})` : ''}`}
              className={`hidden sm:flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs transition-colors ${
                browserNetwork.checkStatus === 'offline'
                  ? 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                  : session?.network.isReadOnly
                    ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 text-slate-700 dark:text-slate-200'
              } ${isAdmin ? 'hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer' : 'cursor-default'}`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  browserNetwork.checkStatus === 'offline'
                    ? 'bg-red-500'
                    : browserNetwork.checkStatus === 'checking'
                      ? 'bg-blue-500 animate-pulse'
                      : session?.network.isReadOnly
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                }`}
              />
              {browserNetwork.checkStatus === 'offline' ? (
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Wifi className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              )}
              <span className="font-medium max-w-[170px] truncate">
                {session?.network.matchedName || 'Unregistered Network'}
              </span>
              <span className="hidden xl:inline text-[11px] text-slate-500 dark:text-slate-400">
                ·{' '}
                {browserNetwork.checkStatus === 'offline'
                  ? 'Offline'
                  : browserNetwork.checkStatus === 'checking'
                    ? 'Checking...'
                    : session?.network.isReadOnly
                      ? 'Viewing-Only'
                      : 'Live Verified'}
              </span>
            </button>

            <div className="relative hidden md:block w-56 lg:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={globalSearch}
                onChange={(e) => {
                  onGlobalSearchChange(e.target.value);
                  if (activeSection !== 'employees' && e.target.value.trim().length > 0) {
                    onSelectSection('employees');
                  }
                }}
                placeholder="Search employees..."
                className="w-full pl-9 pr-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <button
              type="button"
              onClick={() => onSelectSection('notifications')}
              className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              aria-label="View notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifications > 0 && (
                <span className="sr-only">{unreadNotifications} unread notifications</span>
              )}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => onSelectSection('profile')}
              className="flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-sm"
            >
              <UserCircle className="w-4 h-4 text-blue-500" />
              <span className="hidden sm:inline font-medium max-w-[120px] truncate">
                {session?.user.displayName}
              </span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1400px] w-full mx-auto">
          {!browserNetwork.isOnline && (
            <div className="mb-4 px-4 py-2.5 rounded-lg border border-blue-300 dark:border-blue-800/70 bg-blue-50 dark:bg-blue-950/30 text-xs text-blue-800 dark:text-blue-200">
              <strong>Network Switch / Offline Detected:</strong> Waiting for your WiFi or internet
              connection to reconnect before re-verifying gateway policy...
            </div>
          )}
          {session?.network?.isReadOnly && (
            <div className="mb-5 px-4 py-2.5 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3">
              <span>
                <strong>Viewing-Only Network Active:</strong> Connected via{' '}
                {session.network.matchedName || session.network.sourceIp}. Viewing is allowed, while
                edits, creations, approvals, and sensitive salary/admin controls are restricted on
                this WiFi/network.
              </span>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
