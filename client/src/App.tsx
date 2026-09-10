/**
 * Routing and top-level providers.
 */

import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Suspense, lazy, type ReactNode } from 'react';
import { Layout } from './components/Layout.js';
import { Landing } from './pages/Landing.js';
import { AuthPage } from './pages/Auth.js';
import { Dashboard } from './pages/Dashboard.js';
import { NotFound, Settings, Unlock } from './pages/Misc.js';
import { useAuth } from './store/AuthContext.js';
import { Spinner } from './components/ui.js';

/**
 * Loaded on demand, because it is the only page that imports Recharts.
 *
 * Bundled eagerly, the charting library alone accounted for roughly 60% of the
 * initial download — paid for by every visitor to the landing page, most of whom
 * never open a chart. Splitting it moves that cost to the moment it is actually
 * needed.
 */
const LinkDetail = lazy(() =>
  import('./pages/LinkDetail.js').then((m) => ({ default: m.LinkDetail })),
);

/** Split for the same reason: only admins ever load it. */
const Admin = lazy(() => import('./pages/Admin.js').then((m) => ({ default: m.Admin })));

function PageSpinner() {
  return (
    <div className="flex justify-center py-20">
      <Spinner className="h-8 w-8 text-slate-400" />
    </div>
  );
}

/**
 * Gate for authenticated routes.
 *
 * Waits for the initial session-restore before deciding. Redirecting while
 * `isLoading` is true would bounce a signed-in user to the login page on every
 * page refresh, because the access token has not been re-fetched yet.
 */
function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="h-8 w-8 text-slate-400" />
      </div>
    );
  }

  if (!user) {
    // Remember where they were going, so signing in returns them there rather
    // than dumping everyone on the dashboard.
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  return <>{children}</>;
}

/**
 * Gate for the admin console.
 *
 * A convenience, **not** a security control. It spares a non-admin a wall of
 * 403s; the actual boundary is `authorize('ADMIN')` on the server, which does
 * not consult the client. Anyone can edit their own JavaScript and reach this
 * route — and would then be refused by the API, which is the point.
 *
 * Non-admins are sent to the dashboard rather than the login page: they *are*
 * signed in, and bouncing them to a login form would suggest otherwise.
 */
function RequireAdmin({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="h-8 w-8 text-slate-400" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'ADMIN') return <Navigate to="/dashboard" replace />;

  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Landing />} />
        <Route path="login" element={<AuthPage mode="login" />} />
        <Route path="register" element={<AuthPage mode="register" />} />

        <Route
          path="dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="links/:id"
          element={
            <ProtectedRoute>
              {/* Suspense boundary for the lazily-loaded chart bundle. */}
              <Suspense fallback={<PageSpinner />}>
                <LinkDetail />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="settings"
          element={
            <ProtectedRoute>
              <Settings />
            </ProtectedRoute>
          }
        />

        {/*
          Lazily loaded like LinkDetail: the console is reachable by a small
          minority of accounts, and there is no reason every visitor should
          download it. `admin` is in RESERVED_SHORT_CODES, so no alias can
          shadow this path.
        */}
        <Route
          path="admin"
          element={
            <RequireAdmin>
              <Suspense fallback={<PageSpinner />}>
                <Admin />
              </Suspense>
            </RequireAdmin>
          }
        />

        {/*
          The unlock page is public and namespaced under /unlock/:code rather
          than living at the root. The root path belongs to the API's redirect
          handler — a short code must never be shadowed by a frontend route.
        */}
        <Route path="unlock/:code" element={<Unlock />} />

        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
