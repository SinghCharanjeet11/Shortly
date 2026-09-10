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
