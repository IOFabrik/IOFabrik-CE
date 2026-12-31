/**
 * VIEW_REGISTRY - Maps view IDs to page components.
 * MainArea uses this to render the correct page based on activeView.
 */
import { lazy, type ComponentType } from 'react';
import { VIEWS, type ViewType } from '../../shared/constants';
import { ExplorerPage } from '../../features/explorer/pages';

// The app starts with the Explorer. The code of the other pages is loaded when they open.
export const VIEW_REGISTRY: Partial<Record<ViewType, ComponentType>> = {
  [VIEWS.EXPLORER]: ExplorerPage,
  [VIEWS.GETTING_STARTED]: lazy(() => import('../../features/welcome/pages/GettingStartedPage')),
  [VIEWS.REVIEWS]: lazy(() => import('../../features/reviews/pages/ReviewsPage')),
  [VIEWS.REPO_SETTINGS]: lazy(() => import('../../features/repo-settings/pages/RepoSettingsPage')),
  [VIEWS.DEBUG]: lazy(() => import('../../features/debug/pages/DebugPage')),
};

export { ExplorerPage };
