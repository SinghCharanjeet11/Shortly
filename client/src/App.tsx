/**
 * Routing.
 *
 * Three groups, each with its own shell:
 *   /                     the landing page, a full-bleed composition of its own
 *   /login, /register,    SiteLayout — a plain bar over a centred column
 *   /unlock/:code, 404
 *   /dashboard, /links/:id,  AppShell — signed-in screens
 *   /settings, /admin
 */

import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Suspense, lazy, type ReactNode } from 'react';
import { AppShell, SiteLayout } from './components/Layout.js';
import { Landing } from './pages/landing/Landing.js';
import { AuthPage } from './pages/Auth.js';
import { Dashboard } from './pages/Dashboard.js';
import { NotFound, Unlock } from './pages/Misc.js';
import { Settings } from './pages/Settings.js';
import { useAuth } from './store/AuthContext.js';
import { Loading } from './components/ui.js';

/**
 * Loaded on demand: the only page that imports Recharts. Bundled eagerly, the
 * charting library was about 60% of the initial download, paid for by every
 * landing-page visitor who never opens a chart.
 */
const LinkDetail = lazy(() =>
  import('./pages/LinkDetail.js').then((m) => ({ default: m.LinkDetail })),
);

/** Split for the same reason: only admins ever load it. */
const Admin = lazy(() => import('./pages/Admin.js').then((m) => ({ default: m.Admin })));

/**
 * Gate for signed-in screens.
 *
 * Waits for the initial session restore before deciding; redirecting while
 * `isLoading` would bounce a signed-in user to /login on every refresh.
 *
 * `role` is a convenience, not a security control: the server's
 * `authorize('ADMIN')` is the boundary. A non-admin goes to the dashboard
 * rather than /login, because they *are* signed in.
 */
function RequireUser({ children, role }: { children: ReactNode; role?: 'ADMIN' }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) return <Loading label="Restoring your session" className="py-24" />;

  if (!user) {
    // Remember where they were going, so signing in returns them there.
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  if (role && user.role !== role) return <Navigate to="/dashboard" replace />;

  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route index element={<Landing />} />

      <Route element={<SiteLayout />}>
        <Route path="login" element={<AuthPage mode="login" />} />
        <Route path="register" element={<AuthPage mode="register" />} />
        {/*
          Public, and namespaced under /unlock/:code: the root path belongs to
          the API's redirect handler, and a short code must never be shadowed
          by a frontend route.
        */}
        <Route path="unlock/:code" element={<Unlock />} />
        <Route path="*" element={<NotFound />} />
      </Route>

      <Route
        element={
          <RequireUser>
            <AppShell />
          </RequireUser>
        }
      >
        <Route path="dashboard" element={<Dashboard />} />
        <Route
          path="links/:id"
          element={
            <Suspense fallback={<Loading />}>
              <LinkDetail />
            </Suspense>
          }
        />
        <Route path="settings" element={<Settings />} />
        {/* `admin` is in RESERVED_SHORT_CODES, so no alias can shadow it. */}
        <Route
          path="admin"
          element={
            <RequireUser role="ADMIN">
              <Suspense fallback={<Loading />}>
                <Admin />
              </Suspense>
            </RequireUser>
          }
        />
      </Route>
    </Routes>
  );
}
