import { lazy, Suspense, useEffect } from 'react';
import { AppLayout } from '../widgets/layout';
import { AuthProvider, RepoProvider } from './providers';
import { IntegrationSessionProvider } from '../features/integration';
import { LayoutProvider } from '../context';

const ReviewFixtureShell = import.meta.env.MODE === 'review-fixtures' || import.meta.env.VITE_REVIEW_FIXTURES === '1'
  ? lazy(() => import('../features/reviews/prototype/ReviewFixtureShell'))
  : null;

function App(): JSX.Element {
  useEffect(() => {
    document.documentElement.dataset.czAppReady = 'true';
    window.dispatchEvent(new CustomEvent('iofabrik:app-shell-ready'));
  }, []);

  if (ReviewFixtureShell) {
    return (
      <Suspense fallback={null}>
        <LayoutProvider readPersistedSettings={false} initialSidebarWidth={360}>
          <ReviewFixtureShell />
        </LayoutProvider>
      </Suspense>
    );
  }

  return (
    <AuthProvider>
      <RepoProvider>
        <LayoutProvider>
          <IntegrationSessionProvider>
            <AppLayout />
          </IntegrationSessionProvider>
        </LayoutProvider>
      </RepoProvider>
    </AuthProvider>
  );
}

export default App;
