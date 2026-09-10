/**
 * Application entry point.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App.js';
import { AuthProvider } from './store/AuthContext.js';
import { ApiError } from './api/client.js';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      /**
       * Never retry a 4xx.
       *
       * A 404 or a 403 will not become a 200 by asking again — retrying just
       * delays the error the user needs to see. Server and network errors are
       * worth two attempts.
       */
      retry: (failureCount, error) => {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
        return failureCount < 2;
      },
      // Analytics change slowly; refetching on every window focus would be a
      // stream of pointless requests.
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

const container = document.getElementById('root');
if (!container) throw new Error('Root element not found');

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
