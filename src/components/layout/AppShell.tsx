"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  BrainCircuit,
  ChevronLeft,
  ChevronRight,
  Compass,
  FileEdit,
  FilePlus2,
  GraduationCap,
  History,
  Home,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  Menu,
  MessageSquareText,
  Moon,
  PlayCircle,
  School,
  Settings,
  Sun,
  UserCircle2,
  Users,
  X,
} from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { useAuth } from "@/components/providers/AuthProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { PwaInstallAction } from "@/components/pwa/PwaProvider";
import { Button, Card, Skeleton } from "@/components/ui/Primitives";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}

const SIDEBAR_COLLAPSED_KEY = "unitest_sidebar_collapsed_v2";

const STANDALONE_PATHS = new Set([
  "/",
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/assigned-exams",
]);

const TEACHER_ONLY_PATHS = [
  "/educator",
  "/educator/classrooms",
  "/paper-editor",
];

const STUDENT_ONLY_PATHS = [
  "/dashboard",
  "/mastery",
  "/roadmap",
  "/tutor",
  "/classrooms",
];

const DEFAULT_ROUTE_TITLES: Record<string, string> = {
  "/dashboard": "Student Dashboard",
  "/create": "Create Assessment",
  "/assess": "Active Assessment",
  "/mastery": "Concept Mastery & Analytics",
  "/roadmap": "Personalized Learning Roadmap",
  "/tutor": "AI Learning Tutor",
  "/classrooms": "My Classrooms",
  "/history": "Assessment History",
  "/results": "Assessment Evaluation & Insights",
  "/educator": "Teacher Dashboard",
  "/educator/classrooms": "Classrooms & Student Analytics",
  "/paper-editor": "Question Paper Editor & Auditor",
  "/profile": "Account Profile",
  "/settings": "Settings",
};

interface ShellPortalContextValue {
  active: boolean;
  titleSlot: HTMLDivElement | null;
  actionsSlot: HTMLDivElement | null;
  blockedWhileChecking: boolean;
}

const ShellPortalContext = createContext<ShellPortalContextValue>({
  active: false,
  titleSlot: null,
  actionsSlot: null,
  blockedWhileChecking: false,
});

function isStandalonePath(pathname: string): boolean {
  if (STANDALONE_PATHS.has(pathname)) return true;
  for (const base of STANDALONE_PATHS) {
    if (base !== "/" && pathname.startsWith(`${base}/`)) return true;
  }
  return false;
}

/**
 * Persistent Workspace Shell mounted once at RootLayout level.
 * Keeps the sidebar and sticky header mounted across all workspace route transitions
 * so sidebar clicks never unmount/remount navigation chrome or trigger repeat prefetch storms.
 */
export function PersistentWorkspaceShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname() || "/";
  const { toast } = useToast();
  const { theme, toggleTheme } = useTheme();
  const { user, authLoading, logout } = useAuth();
  const { health, activeAssessment, results } = useWorkspace();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [titleSlot, setTitleSlot] = useState<HTMLDivElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  const prefetchedScopeRef = useRef<string | null>(null);

  const standalone = isStandalonePath(pathname);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
      if (saved === "true") setCollapsed(true);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    setPendingHref(null);
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMobileOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    window.addEventListener("resize", closeOnDesktop);
    return () => {
      desktop.removeEventListener("change", closeOnDesktop);
      window.removeEventListener("resize", closeOnDesktop);
    };
  }, []);

  const isTeacherRoute = TEACHER_ONLY_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
  const isStudentOnlyRoute = STUDENT_ONLY_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );

  // Enforce strict role-based URL navigation guards
  useEffect(() => {
    if (standalone || authLoading) return;
    if (isTeacherRoute) {
      if (!user) {
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        return;
      }
      if (user.role !== "teacher") {
        toast({
          title: "Teacher account required",
          description: "Redirected to your Student Dashboard.",
          variant: "error",
        });
        router.replace("/dashboard");
      }
    } else if (isStudentOnlyRoute && user && user.role === "teacher") {
      router.replace("/educator");
    }
  }, [
    standalone,
    authLoading,
    user,
    pathname,
    isTeacherRoute,
    isStudentOnlyRoute,
    router,
    toast,
  ]);

  const effectiveIsTeacher = user?.role === "teacher";

  // Run background route prefetching ONCE per role session instead of every page mount
  useEffect(() => {
    if (standalone || authLoading) return;
    const scopeKey = effectiveIsTeacher ? "teacher" : "student";
    if (prefetchedScopeRef.current === scopeKey) return;
    prefetchedScopeRef.current = scopeKey;

    const routesToPrefetch = effectiveIsTeacher
      ? [
          "/educator",
          "/create",
          "/paper-editor",
          "/educator/classrooms",
          "/history",
          "/profile",
          "/settings",
        ]
      : [
          "/dashboard",
          "/create",
          "/assess",
          "/mastery",
          "/roadmap",
          "/tutor",
          "/classrooms",
          "/history",
          "/profile",
          "/settings",
        ];

    const timers = routesToPrefetch.map((route, idx) =>
      setTimeout(() => {
        router.prefetch(route);
      }, 180 + idx * 110)
    );
    return () => timers.forEach(clearTimeout);
  }, [standalone, authLoading, effectiveIsTeacher, router]);

  const hasLiveStudentAttempt = Boolean(
    activeAssessment &&
      activeAssessment.mode !== "educator" &&
      activeAssessment.lifecycleStatus !== "completed" &&
      activeAssessment.lifecycleStatus !== "abandoned"
  );

  const navItems: NavItem[] = useMemo(() => {
    if (effectiveIsTeacher) {
      return [
        { label: "Home", href: "/", icon: Home },
        { label: "Teacher Dashboard", href: "/educator", icon: School },
        {
          label: "Question Paper Studio",
          href: "/create?mode=educator",
          icon: BookOpen,
        },
        { label: "Paper Editor & Auditor", href: "/paper-editor", icon: FileEdit },
        {
          label: "Classrooms & Students",
          href: "/educator/classrooms",
          icon: Users,
        },
        { label: "Saved Papers & History", href: "/history", icon: History },
      ];
    }
    return [
      { label: "Home", href: "/", icon: Home },
      { label: "Student Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Create Assessment", href: "/create", icon: FilePlus2 },
      {
        label: "Active Assessment",
        href: "/assess",
        icon: PlayCircle,
        badge: hasLiveStudentAttempt ? "In Progress" : undefined,
      },
      { label: "Mastery & Analytics", href: "/mastery", icon: BarChart3 },
      { label: "Learning Roadmap", href: "/roadmap", icon: Compass },
      { label: "AI Learning Tutor", href: "/tutor", icon: MessageSquareText },
      { label: "My Classrooms", href: "/classrooms", icon: Users },
      {
        label: "Assessment History",
        href: "/history",
        icon: History,
        badge: results.length > 0 ? String(results.length) : undefined,
      },
    ];
  }, [effectiveIsTeacher, hasLiveStudentAttempt, results.length]);

  const blockedWhileChecking = Boolean(
    isTeacherRoute && (authLoading || !user || user.role !== "teacher")
  );

  const portalContextValue = useMemo<ShellPortalContextValue>(
    () => ({
      active: !standalone,
      titleSlot,
      actionsSlot,
      blockedWhileChecking,
    }),
    [standalone, titleSlot, actionsSlot, blockedWhileChecking]
  );

  if (standalone) {
    return <>{children}</>;
  }

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // Ignore
      }
      return next;
    });
  };

  const getBasePath = (href: string) => href.split("?")[0] ?? href;

  const isRouteActive = (href: string) => {
    const basePath = getBasePath(href);
    if (pendingHref) {
      return getBasePath(pendingHref) === basePath;
    }
    return pathname === basePath;
  };

  const handleNavClick = (href: string, isMobile = false) => {
    const basePath = getBasePath(href);
    if (basePath !== pathname) {
      setPendingHref(href);
    }
    if (isMobile) {
      setMobileOpen(false);
    }
  };

  const isNavigating = Boolean(
    pendingHref && getBasePath(pendingHref) !== pathname
  );

  const fallbackTitle = DEFAULT_ROUTE_TITLES[pathname] ?? "UniTest";

  const renderSidebarContent = (isMobile = false) => (
    <div className="flex min-h-full flex-col justify-between">
      <div>
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
          <Link
            href="/"
            prefetch={true}
            onClick={() => handleNavClick("/", isMobile)}
            className="flex items-center overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            title="Return to UniTest Home"
          >
            <UniTestLogo showWordmark={!collapsed || isMobile} size="sm" />
          </Link>
          {isMobile ? (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              aria-label="Close navigation menu"
              data-dialog-initial-focus
            >
              <X className="h-5 w-5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={toggleCollapsed}
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              {collapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronLeft className="h-4 w-4" />
              )}
            </button>
          )}
        </div>

        {(!collapsed || isMobile) && (
          <div className="px-3 pt-3 pb-1">
            {user ? (
              <Link
                href="/profile"
                onClick={() => handleNavClick("/profile", isMobile)}
                className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2 text-xs transition-colors hover:border-indigo-400 dark:border-slate-800 dark:bg-slate-900/80"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {user.role === "teacher" ? (
                    <School className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
                  ) : (
                    <GraduationCap className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-slate-900 dark:text-white">
                      {user.fullName}
                    </div>
                    <div className="text-[10px] capitalize text-slate-500 dark:text-slate-400">
                      {user.role} Workspace
                    </div>
                  </div>
                </div>
              </Link>
            ) : (
              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/70">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  Guest Mode
                </span>
                <Link
                  href="/login"
                  className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  Sign In →
                </Link>
              </div>
            )}
          </div>
        )}

        <nav className="space-y-1 px-2.5 py-2" aria-label="Main navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isRouteActive(item.href);
            const isPendingItem =
              pendingHref &&
              getBasePath(pendingHref) === getBasePath(item.href) &&
              pathname !== getBasePath(item.href);

            return (
              <Link
                key={item.href + item.label}
                href={item.href}
                prefetch={true}
                onClick={() => handleNavClick(item.href, isMobile)}
                title={collapsed && !isMobile ? item.label : undefined}
                className={cn(
                  "group flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                  isMobile && "min-h-11",
                  active
                    ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100"
                )}
              >
                <div className="flex items-center gap-3 truncate">
                  {isPendingItem ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
                  ) : (
                    <Icon
                      className={cn(
                        "h-4 w-4 shrink-0",
                        active
                          ? "text-indigo-600 dark:text-indigo-400"
                          : "text-slate-500 group-hover:text-slate-700 dark:text-slate-400 dark:group-hover:text-slate-200"
                      )}
                    />
                  )}
                  {(!collapsed || isMobile) && (
                    <span className="truncate">{item.label}</span>
                  )}
                </div>
                {(!collapsed || isMobile) && item.badge && (
                  <span className="ml-2 shrink-0 rounded-full bg-teal-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-teal-700 dark:text-teal-300">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="space-y-1.5 border-t border-slate-200 p-3 dark:border-slate-800">
        {isMobile && (
          <PwaInstallAction
            variant="mobile-menu"
            className="mb-1.5"
            onActionComplete={() => setMobileOpen(false)}
          />
        )}

        <Link
          href="/profile"
          prefetch={true}
          onClick={() => handleNavClick("/profile", isMobile)}
          title={collapsed && !isMobile ? "Account Profile" : undefined}
          className={cn(
            "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
            isRouteActive("/profile")
              ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300"
              : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100"
          )}
        >
          <UserCircle2 className="h-4 w-4 shrink-0" />
          {(!collapsed || isMobile) && <span>Account Profile</span>}
        </Link>

        <Link
          href="/settings"
          prefetch={true}
          onClick={() => handleNavClick("/settings", isMobile)}
          title={collapsed && !isMobile ? "Settings" : undefined}
          className={cn(
            "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
            isRouteActive("/settings")
              ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300"
              : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100"
          )}
        >
          <Settings className="h-4 w-4 shrink-0" />
          {(!collapsed || isMobile) && <span>Settings</span>}
        </Link>

        {user ? (
          <button
            type="button"
            onClick={async () => {
              try {
                await logout();
                toast({ title: "Signed out", variant: "info" });
                router.replace("/login");
              } catch {
                toast({ title: "Could not sign out", description: "Please try again.", variant: "error" });
              }
            }}
            title={collapsed && !isMobile ? "Sign Out" : undefined}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-600 transition-colors hover:bg-rose-50 hover:text-rose-700 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {(!collapsed || isMobile) && <span>Sign Out</span>}
          </button>
        ) : (
          <Link
            href="/login"
            onClick={() => handleNavClick("/login", isMobile)}
            title={collapsed && !isMobile ? "Sign In" : undefined}
            className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
          >
            <LogIn className="h-4 w-4 shrink-0" />
            {(!collapsed || isMobile) && <span>Sign In / Register</span>}
          </Link>
        )}

        {(!collapsed || isMobile) && (
          <div className="mt-2 rounded-lg border border-slate-200/80 bg-slate-50/80 p-2.5 text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
            <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
              <BrainCircuit className="h-3.5 w-3.5 text-teal-500" />
              <span>Learning Support Notice</span>
            </div>
            <p className="mt-1">
              AI feedback supports study and practice. Educators should review generated papers and grades before formal use.
            </p>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <ShellPortalContext.Provider value={portalContextValue}>
      <div className="flex min-h-screen bg-slate-50 dark:bg-navy-950">
        {/* Desktop Persistent Sidebar */}
        <aside
          className={cn(
            "no-print hidden shrink-0 border-r border-slate-200 bg-white transition-[width] duration-200 dark:border-slate-800 dark:bg-navy-900 lg:block",
            collapsed ? "w-[68px]" : "w-64"
          )}
        >
          <div className="sticky top-[var(--safe-top)] h-[var(--app-min-height)] overflow-y-auto">
            {renderSidebarContent(false)}
          </div>
        </aside>

        {/* Mobile Navigation Drawer */}
        {mobileOpen && (
          <Modal
            id="workspace-navigation"
            aria-label="Workspace navigation"
            onClose={() => setMobileOpen(false)}
            className="mobile-drawer bg-white text-slate-900 shadow-xl dark:bg-navy-900 dark:text-slate-100"
          >
            {renderSidebarContent(true)}
          </Modal>
        )}

        {/* Main Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="workspace-header no-print sticky top-[var(--safe-top)] z-30 grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-b border-slate-200 bg-white/95 px-3 backdrop-blur-xs dark:border-slate-800 dark:bg-navy-900/95 sm:px-6 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:gap-x-2.5">
            {isNavigating && (
              <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-indigo-500/20">
                <div className="h-full w-1/2 animate-pulse bg-indigo-600 dark:bg-teal-400" />
              </div>
            )}

            <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 py-1.5 sm:gap-3">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
                aria-label="Open navigation menu"
                aria-haspopup="dialog"
                aria-expanded={mobileOpen}
                aria-controls={mobileOpen ? "workspace-navigation" : undefined}
              >
                <Menu className="h-5 w-5" />
              </button>
              <Link
                href="/"
                className="hidden shrink-0 sm:inline-flex lg:hidden"
                title="Return to UniTest Home"
              >
                <UniTestLogo showWordmark={false} size="sm" />
              </Link>

              <div className="min-w-0">
                <div ref={setTitleSlot} className="peer min-w-0 empty:hidden" />
                <div className="hidden peer-empty:block min-w-0">
                  <h1 className="text-base font-semibold leading-tight tracking-tight text-slate-900 dark:text-white sm:text-lg lg:truncate">
                    {fallbackTitle}
                  </h1>
                </div>
              </div>
            </div>

            <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-1.5 sm:gap-2.5 lg:col-start-3">
              {!authLoading && !user && (
                <Link href="/login" className="hidden sm:inline-flex">
                  <Button variant="outline" size="sm">
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </Button>
                </Link>
              )}

              <PwaInstallAction variant="mobile-icon" className="lg:hidden" />

              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 lg:size-auto lg:p-2"
                aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              >
                {theme === "dark" ? (
                  <Sun className="h-4 w-4 text-amber-400" />
                ) : (
                  <Moon className="h-4 w-4 text-slate-700" />
                )}
              </button>
            </div>
            <div
              ref={setActionsSlot}
              className="col-span-2 row-start-2 flex min-w-0 flex-wrap items-center gap-2 pb-2 empty:hidden [&>*]:max-w-full [&>*]:flex-wrap lg:col-span-1 lg:col-start-2 lg:row-start-1 lg:pb-0"
            />
          </header>

          {health && !health.configured && (
            <div className="no-print border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-200 sm:px-6">
              <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>
                    AI generation and evaluation services are currently unavailable. Please contact your administrator if this persists.
                  </span>
                </div>
              </div>
            </div>
          )}

          <main className="mx-auto w-full min-w-0 max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
            {blockedWhileChecking ? (
              <Card className="p-8">
                <Skeleton className="h-48 w-full" />
              </Card>
            ) : (
              children
            )}
          </main>
        </div>
      </div>
    </ShellPortalContext.Provider>
  );
}

/**
 * Page-level header & content slot adapter.
 * When rendered inside `PersistentWorkspaceShell`, portals the page's dynamic title,
 * subtitle, and header actions into the persistent header with zero layout remount!
 */
export function AppShell({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const shellCtx = useContext(ShellPortalContext);

  if (shellCtx.active) {
    return (
      <>
        {shellCtx.titleSlot &&
          createPortal(
            <div className="min-w-0">
              <h1 className="text-base font-semibold leading-tight tracking-tight text-slate-900 dark:text-white sm:text-lg lg:truncate">
                {title}
              </h1>
              {subtitle && (
                <p className="hidden truncate text-xs text-slate-600 dark:text-slate-400 sm:block">
                  {subtitle}
                </p>
              )}
            </div>,
            shellCtx.titleSlot
          )}
        {shellCtx.actionsSlot && actions
          ? createPortal(actions, shellCtx.actionsSlot)
          : null}
        {children}
      </>
    );
  }

  // Standalone fallback if rendered outside PersistentWorkspaceShell in isolated tests
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4 dark:border-slate-800">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 dark:text-white">
            {title}
          </h1>
          {subtitle && (
            <p className="text-xs text-slate-600 dark:text-slate-400">{subtitle}</p>
          )}
        </div>
        {actions && <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
