/**
 * ActivityBar - Vertical navigation sidebar (leftmost panel).
 * Provides workspace navigation, resources, and app settings.
 * Clicking an active view toggles the sidebar collapsed state.
 * Repository-specific views are disabled when no git repo is open.
 */
import { memo, useMemo, useCallback, useState, type CSSProperties } from 'react';
import {
  House,
  Sliders,
  Bug,
  BookOpen,
  GitPullRequest,
  type LucideIcon,
} from 'lucide-react';
import { ICON_SIZES, VIEWS, type ViewType } from '../../shared/constants';
import { useLayout, useRepo } from '../../context';
import AppSettingsMenu from '../../features/settings/components/AppSettingsMenu';
import ResourcesModal from './ResourcesModal';

// ============================================================================
// Types
// ============================================================================

interface NavItem {
  id: ViewType;
  Icon: LucideIcon;
  label: string;
  requiresGit: boolean;
}

interface NavButtonProps {
  item: NavItem;
  isActive: boolean;
  onClick: () => void;
  disabled: boolean;
  showNotificationDot?: boolean;
  changedFilesExpanded?: boolean;
}

// ============================================================================
// Navigation Configuration
// ============================================================================

// Top navigation items (main workspace views)
// requiresGit: true means the view requires an active git repository
const TOP_NAV_ITEMS: NavItem[] = [
  { id: VIEWS.EXPLORER, Icon: House, label: 'Home', requiresGit: false },
  { id: VIEWS.REVIEWS, Icon: GitPullRequest, label: 'Reviews', requiresGit: true },
  { id: VIEWS.REPO_SETTINGS, Icon: Sliders, label: 'Repository Settings', requiresGit: true },
];

const DEBUG_NAV_ITEM: NavItem = { id: VIEWS.DEBUG, Icon: Bug, label: 'Debug Logs', requiresGit: false };

// ============================================================================
// Components
// ============================================================================

/**
 * NavButton - Individual navigation button in the activity bar.
 * Handles active state styling and click events.
 */
function NavButton({ item, isActive, onClick, disabled, showNotificationDot = false, changedFilesExpanded }: NavButtonProps): JSX.Element {
  const { Icon } = item;
  const label = changedFilesExpanded === undefined
    ? item.label
    : `${changedFilesExpanded ? 'Hide' : 'Show'} changed files`;
  
  const iconSize = ICON_SIZES.lg * 0.7;
  const iconStyle: CSSProperties = { width: iconSize, height: iconSize };
  
  return (
    <button
      onClick={onClick}
      title={disabled ? `${label} (available when the project is ready)` : label}
      aria-label={label}
      aria-pressed={changedFilesExpanded === undefined ? isActive : undefined}
      aria-expanded={changedFilesExpanded}
      disabled={disabled}
      className={`
        w-10 h-10 flex items-center justify-center rounded transition-colors relative
        ${disabled 
          ? 'text-gray-500/60 dark:text-gray-500/60 cursor-not-allowed bg-theme-muted/20' 
          : isActive 
            ? 'bg-theme-muted text-blue-500 dark:text-blue-400' 
            : 'text-theme-muted hover:text-theme-secondary hover-bg-theme-interactive'
        }
      `}
    >
      <Icon style={iconStyle} aria-hidden={item.id === VIEWS.REVIEWS || undefined} />
      {showNotificationDot && (
        <span
          className="absolute top-1 right-1 w-2 h-2 rounded-full bg-yellow-400 animate-pulse"
          aria-hidden="true"
        />
      )}
    </button>
  );
}

/**
 * ActivityBar - Main vertical navigation component
 */
function ActivityBar(): JSX.Element {
  const { repoInfo, repoStatus, projectOpening } = useRepo();
  const isGitRepo = (repoInfo?.isRepo ?? false)
    && (!projectOpening || projectOpening.status === 'ready');
  return <ActivityBarNavigation isGitRepo={isGitRepo} hasUncommittedChanges={isGitRepo && (repoStatus?.hasChanges ?? false)} />;
}

export function ActivityBarNavigation({ isGitRepo, hasUncommittedChanges = false, onNavigate, views }: {
  isGitRepo: boolean;
  hasUncommittedChanges?: boolean;
  onNavigate?: (view: ViewType) => void;
  views?: readonly ViewType[];
}): JSX.Element {
  const [resourcesModalOpen, setResourcesModalOpen] = useState(false);
  const {
    activeView,
    setActiveView,
    sidebarCollapsed,
    setSidebarCollapsed,
    developerModeEnabled,
  } = useLayout();
  // Toggle sidebar: clicking active view collapses, clicking inactive opens
  const handleNavClick = useCallback((viewId: ViewType): void => {
    if (activeView === viewId && !sidebarCollapsed) {
      setSidebarCollapsed(true);
    } else {
      if (activeView !== viewId) onNavigate?.(viewId);
      setActiveView(viewId);
      setSidebarCollapsed(false);
    }
  }, [activeView, onNavigate, sidebarCollapsed, setActiveView, setSidebarCollapsed]);

  const handleOpenOnboarding = useCallback((): void => {
    setActiveView(VIEWS.GETTING_STARTED);
    setSidebarCollapsed(false);
  }, [setActiveView, setSidebarCollapsed]);

  const topNavButtons = useMemo(() => 
    TOP_NAV_ITEMS.filter(item => !views || views.includes(item.id)).map(item => {
      const disabled = item.requiresGit && !isGitRepo;
      const isReviewsDisclosure = item.id === VIEWS.REVIEWS && activeView === item.id && !disabled;
      return (
        <NavButton
          key={item.id}
          item={item}
          isActive={activeView === item.id && !sidebarCollapsed}
          onClick={() => !disabled && handleNavClick(item.id)}
          disabled={disabled}
          showNotificationDot={item.id === VIEWS.EXPLORER && hasUncommittedChanges}
          changedFilesExpanded={isReviewsDisclosure ? !sidebarCollapsed : undefined}
        />
      );
    }), [activeView, sidebarCollapsed, handleNavClick, isGitRepo, hasUncommittedChanges, views]
  );

  return (
    <>
      <nav className="w-10 bg-theme-elevated flex flex-col items-center py-3 gap-2 shrink-0">
        {topNavButtons}
        <div className="flex-1" />
        {!views && <button
          onClick={() => setResourcesModalOpen(true)}
          title="Resources"
          aria-label="Resources"
          className="w-10 h-10 flex items-center justify-center rounded transition-colors text-theme-muted hover:text-theme-secondary hover-bg-theme-interactive"
        >
          <BookOpen style={{ width: ICON_SIZES.lg * 0.7, height: ICON_SIZES.lg * 0.7 }} />
        </button>}
        {developerModeEnabled && (!views || views.includes(VIEWS.DEBUG)) && (
          <NavButton
            item={DEBUG_NAV_ITEM}
            isActive={activeView === VIEWS.DEBUG && !sidebarCollapsed}
            onClick={() => handleNavClick(VIEWS.DEBUG)}
            disabled={false}
          />
        )}
        {!views && <AppSettingsMenu />}
      </nav>
      {!views && <ResourcesModal
        open={resourcesModalOpen}
        onOpenChange={setResourcesModalOpen}
        onOpenOnboarding={handleOpenOnboarding}
      />}
    </>
  );
}

export default memo(ActivityBar);
