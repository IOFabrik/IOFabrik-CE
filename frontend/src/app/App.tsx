import { useEffect } from 'react';
import { AppLayout } from '../widgets/layout';
import { AuthProvider, RepoProvider } from './providers';
import { ConflictQueueProvider } from '../features/conflict';
import { IntegrationSessionProvider } from '../features/integration';
import { LayoutProvider } from '../context';

function App(): JSX.Element {
  useEffect(() => {
    document.documentElement.dataset.czAppReady = 'true';
    window.dispatchEvent(new CustomEvent('iofabrik:app-shell-ready'));
  }, []);

  // LayoutProvider sits above the conflict providers because the queue reads
  // Developer Mode from it to choose its source.
  return (
    <AuthProvider>
      <RepoProvider>
        <LayoutProvider>
          <IntegrationSessionProvider>
            <ConflictQueueProvider>
              <AppLayout />
            </ConflictQueueProvider>
          </IntegrationSessionProvider>
        </LayoutProvider>
      </RepoProvider>
    </AuthProvider>
  );
}

export default App;
