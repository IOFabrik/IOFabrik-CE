/**
 * LayoutContext - Global UI state management for the application layout.
 * 
 * Manages:
 * - Active sidebar view (Explorer, Repository Settings, Debug)
 * - Sidebar collapse state and width
 * - Bottom panel collapse state, height, and active tab
 * - Theme preference (light/dark/system)
 * - Shared account dialog visibility
 * - Responsive auto-collapse based on window size
 */
import { 
  createContext, 
  useContext, 
  useState, 
  useCallback, 
  useMemo, 
  useEffect,
  useRef,
  type ReactNode 
} from 'react';
import { 
  VIEWS, 
  FILE_BROWSER_TAB,
  TIMELINE_HEIGHT,
  type ViewType, 
  type ExplorerTab 
} from '../shared/constants';
import { useWindowSize } from '../shared/hooks/useWindowSize';
import { readMigratedStorage } from '../shared/utils/migratedStorage';
import type { AppSettings } from '../../bindings/iofabrik/services/models';
import { GetAppSettings, SaveAppSettings, SetShowChangeRequestPreviewFiles } from '../../bindings/iofabrik/services/settingsservice';
import { toast } from 'sonner';
import { CLOSE_ALL_PREVIEW_TABS_EVENT, EXPLORER_PREVIEWS_INVALIDATED_EVENT, type ExplorerPreviewsInvalidated } from '../shared/runtime/explorer-preview-events';

// ============================================================================
// Types
// ============================================================================

export type OnboardingStatus = '' | 'active' | 'paused';

export type Theme = 'light' | 'dark' | 'system';

interface LayoutContextValue {
  layoutReady: boolean;
  // Sidebar
  activeView: ViewType;
  setActiveView: (view: ViewType) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  toggleSidebar: () => void;
  timelineHeight: number;
  setTimelineHeight: (height: number, persist?: boolean) => void;
  
  // Settings
  developerModeEnabled: boolean;
  setDeveloperModeEnabled: (enabled: boolean) => Promise<void>;
  debugSettingsBusy: boolean;
  setDebugSettingsBusy: (busy: boolean) => void;
  showChangeRequestPreviewFiles: boolean;
  setShowChangeRequestPreviewFiles: (show: boolean) => Promise<void>;

  // Account dialog
  accountDialogOpen: boolean;
  setAccountDialogOpen: (open: boolean) => void;
  openAccountDialog: () => void;
  
  // Repository Settings
  selectedRepoSettingsCategory: string;
  setSelectedRepoSettingsCategory: (category: string) => void;
  
  onboardingStatus: OnboardingStatus;
  onboardingTipsSeen: string[];
  updateOnboarding: (status: OnboardingStatus, tip?: string) => Promise<void>;

  // Welcome
  selectedWelcomeCategory: string;
  setSelectedWelcomeCategory: (category: string) => void;
  newProjectPrefillPath: string;
  setNewProjectPrefillPath: (path: string) => void;
  
  // Explorer Tabs
  explorerTabs: ExplorerTab[];
  activeExplorerTab: string;
  openExplorerTab: (tab: ExplorerTab) => void;
  closeExplorerTab: (tabId: string) => void;
  setActiveExplorerTab: (tabId: string) => void;
  registerPlcReview: (tabId: string, repoPath: string) => () => void;
  localMergeReviewProject: string | null | undefined;
  openLocalMergeReview: (projectPath: string) => void;
  closeLocalMergeReview: () => void;
  
  // Theme
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

interface LayoutProviderProps {
  children: ReactNode;
  readPersistedSettings?: boolean;
  initialSidebarWidth?: number;
}

// ============================================================================
// Context
// ============================================================================

const LayoutContext = createContext<LayoutContextValue | null>(null);

// Default layout values
// Keep startup width at the current maximum allowed by Sidebar constraints.
const DEFAULT_SIDEBAR_WIDTH = 400;

export function LayoutProvider({ children, readPersistedSettings = true, initialSidebarWidth = DEFAULT_SIDEBAR_WIDTH }: LayoutProviderProps): JSX.Element {
  const [layoutReady, setLayoutReady] = useState(!readPersistedSettings);
  // Responsive window size tracking
  const { shouldCollapseSidebar } = useWindowSize();
  
  // Track if user manually toggled panels (to not override their preference)
  // Initialize to true so that strictly on startup, it treats the default open state as intentional,
  // preventing immediate auto-collapse on smaller screens.
  const userToggledSidebar = useRef(true);
  
  // Sidebar state
  const [activeView, _setActiveView] = useState<ViewType>(VIEWS.EXPLORER);
  const viewChanged = useRef(false);
  const [sidebarCollapsed, _setSidebarCollapsed] = useState(false);
  const [localMergeReviewProject, setLocalMergeReviewProject] = useState<string | null>();
  const [sidebarWidth, setSidebarWidth] = useState(initialSidebarWidth);
  const [developerModeEnabled, setDeveloperModeEnabledState] = useState(false);
  const [debugSettingsBusy, setDebugSettingsBusy] = useState(false);
  const [showChangeRequestPreviewFiles, setShowChangeRequestPreviewFilesState] = useState(false);
  const [timelineHeight, setTimelineHeightState] = useState<number>(TIMELINE_HEIGHT.DEFAULT);
  const timelineResized = useRef(false);
  const settingsSaves = useRef<Promise<void>>(Promise.resolve());

  // Read the latest settings after the preceding layout write finishes.
  const saveSettings = useCallback((changes: Partial<AppSettings>) => {
    const save = settingsSaves.current.then(async () => {
      await SaveAppSettings({ ...await GetAppSettings(), ...changes });
    });
    settingsSaves.current = save.catch(() => {}); // A failed write must not block retries.
    return save;
  }, []);

  const [onboardingStatus, setOnboardingStatus] = useState<OnboardingStatus>('');
  const [onboardingTipsSeen, setOnboardingTipsSeen] = useState<string[]>([]);
  const onboardingChanged = useRef(false);
  const tipsSeenRef = useRef<string[]>([]);
  const updateOnboarding = useCallback((status: OnboardingStatus, tip?: string) => {
    onboardingChanged.current = true;
    const tips = tip ? [...new Set([...tipsSeenRef.current, tip])] : tipsSeenRef.current;
    tipsSeenRef.current = tips;
    setOnboardingStatus(status);
    setOnboardingTipsSeen(tips);
    return saveSettings({ onboardingStatus: status, onboardingTipsSeen: tips })
      .catch(() => { toast.error('Could not remember Getting started progress. Open Getting started and try again.'); });
  }, [saveSettings]);

  const setTimelineHeight = useCallback((height: number, persist = true) => {
    if (!Number.isFinite(height)) return;
    const next = Math.round(Math.max(TIMELINE_HEIGHT.MIN, Math.min(height, TIMELINE_HEIGHT.MAX)));
    timelineResized.current = true;
    setTimelineHeightState(next);
    if (!persist) return;
    void saveSettings({ timelineHeight: next }).catch(() => {
      toast.error('Could not save Timeline height. Resize it again to retry.');
    });
  }, [saveSettings]);

  useEffect(() => {
    if (!readPersistedSettings) return;
    let cancelled = false;

    void GetAppSettings()
      .then((settings) => {
        if (!cancelled) {
          setDeveloperModeEnabledState(settings.developerModeEnabled);
          setShowChangeRequestPreviewFilesState(settings.showChangeRequestPreviewFiles === true);
          if (!onboardingChanged.current) {
            const status = settings.onboardingStatus === 'active' || settings.onboardingStatus === 'paused'
              ? settings.onboardingStatus : '';
            setOnboardingStatus(status);
            const tips = settings.onboardingTipsSeen || [];
            tipsSeenRef.current = tips;
            setOnboardingTipsSeen(tips);
            if (!status && !viewChanged.current) _setActiveView(VIEWS.GETTING_STARTED);
          }
          const savedHeight = settings.timelineHeight;
          if (!timelineResized.current && Number.isFinite(savedHeight)
              && savedHeight >= TIMELINE_HEIGHT.MIN && savedHeight <= TIMELINE_HEIGHT.MAX) {
            setTimelineHeightState(savedHeight);
          }
        }
      })
      .catch(() => {
        // Keep developer-only tools hidden when settings cannot be loaded.
      })
      .finally(() => {
        if (!cancelled) setLayoutReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [readPersistedSettings]);

  const setDeveloperModeEnabled = useCallback(async (enabled: boolean) => {
    if (readPersistedSettings) await saveSettings({ developerModeEnabled: enabled });
    setDeveloperModeEnabledState(enabled);
    if (!enabled) _setActiveView(view => view === VIEWS.DEBUG ? VIEWS.EXPLORER : view);
  }, [readPersistedSettings, saveSettings]);

  const setShowChangeRequestPreviewFiles = useCallback(async (show: boolean) => {
    await SetShowChangeRequestPreviewFiles(show);
    setShowChangeRequestPreviewFilesState(show);
  }, []);
  
  // Wrap setSidebarCollapsed to track user intent
  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    userToggledSidebar.current = true;
    _setSidebarCollapsed(collapsed);
  }, []);
  
  // Auto-collapse sidebar based on window size vs sidebar width (if user hasn't manually toggled)
  useEffect(() => {
    const shouldCollapse = shouldCollapseSidebar(sidebarWidth);
    if (!userToggledSidebar.current && shouldCollapse) {
      _setSidebarCollapsed(true);
    }
  }, [shouldCollapseSidebar, sidebarWidth]);
  
  // Reset user toggle flag when window becomes wide enough for current sidebar
  useEffect(() => {
    const shouldCollapse = shouldCollapseSidebar(sidebarWidth);
    if (!shouldCollapse) {
      userToggledSidebar.current = false;
    }
  }, [shouldCollapseSidebar, sidebarWidth]);
  
  // Keep developer-only views unavailable until Developer Mode is enabled
  const setActiveView = useCallback((view: ViewType) => {
    if (view === VIEWS.DEBUG && !developerModeEnabled) {
      return;
    }

    viewChanged.current = true;
    if (view !== VIEWS.REVIEWS) {
      setLocalMergeReviewProject(project => project === undefined ? undefined : null);
    }
    _setActiveView(view);
  }, [developerModeEnabled]);

  const openLocalMergeReview = useCallback((projectPath: string) => {
    setLocalMergeReviewProject(projectPath);
    setActiveView(VIEWS.REVIEWS);
    _setSidebarCollapsed(false);
  }, [setActiveView]);

  const closeLocalMergeReview = useCallback(() => {
    setActiveView(VIEWS.EXPLORER);
    _setSidebarCollapsed(false);
  }, [setActiveView]);
  
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);

  const openAccountDialog = useCallback(() => {
    setAccountDialogOpen(true);
  }, []);
  
  // Repository settings category state (for repo-specific settings view)
  const [selectedRepoSettingsCategory, setSelectedRepoSettingsCategory] = useState('about');
  
  // Welcome category state (for welcome screen when no repo is open)
  const [selectedWelcomeCategory, setSelectedWelcomeCategory] = useState('recent-projects');
  const [newProjectPrefillPath, setNewProjectPrefillPath] = useState('');
  
  // Explorer tabs state - file browser is always the first (pinned) tab
  const [explorerTabs, setExplorerTabs] = useState<ExplorerTab[]>([FILE_BROWSER_TAB]);
  const [activeExplorerTab, setActiveExplorerTab] = useState<string>(FILE_BROWSER_TAB.id);
  const plcReviews = useRef(new Map<string, Map<symbol, string>>());

  const normalizePath = useCallback((path: string): string => path.replace(/\\/g, '/'), []);
  const registerPlcReview = useCallback((tabId: string, repoPath: string) => {
    const token = Symbol(tabId);
    const owners = plcReviews.current.get(tabId) ?? new Map<symbol, string>();
    owners.set(token, normalizePath(repoPath).replace(/\/+$/, ''));
    plcReviews.current.set(tabId, owners);
    return () => {
      const current = plcReviews.current.get(tabId);
      current?.delete(token);
      if (current?.size === 0) plcReviews.current.delete(tabId);
    };
  }, [normalizePath]);

  const tabMatchesRelativeFile = useCallback((tab: ExplorerTab, relativePath: string): boolean => {
    const normalizedRelative = normalizePath(relativePath).replace(/^\/+/, '');
    if (!normalizedRelative) return false;

    const tabRelativePath = tab.diffContext?.relativePath ? normalizePath(tab.diffContext.relativePath) : '';
    if (tabRelativePath && tabRelativePath === normalizedRelative) {
      return true;
    }

    const tabFilePath = tab.filePath ? normalizePath(tab.filePath) : '';
    if (!tabFilePath) return false;

    return tabFilePath === normalizedRelative || tabFilePath.endsWith(`/${normalizedRelative}`);
  }, [normalizePath]);

  const closeAllPreviewTabs = useCallback(() => {
    setExplorerTabs(prev => prev.filter(tab => tab.isPinned));
    setActiveExplorerTab(FILE_BROWSER_TAB.id);
  }, []);

  const invalidatePreviewTabs = useCallback(({ repoPath, relativePath }: ExplorerPreviewsInvalidated) => {
    const project = normalizePath(repoPath).replace(/\/+$/, '');
    const registeredProjects = [...plcReviews.current.values()].flatMap(owners => [...owners.values()]);
    if (registeredProjects.length && !registeredProjects.includes(project)) return;
    setExplorerTabs(prev => {
      const toRemove = prev
        .filter(tab => !tab.isPinned && !plcReviews.current.has(tab.id)
          && (!relativePath || tabMatchesRelativeFile(tab, relativePath)))
        .map(tab => tab.id);

      if (toRemove.length === 0) {
        return prev;
      }

      setActiveExplorerTab(currentActive => (
        toRemove.includes(currentActive) ? FILE_BROWSER_TAB.id : currentActive
      ));

      return prev.filter(tab => !toRemove.includes(tab.id));
    });
  }, [normalizePath, tabMatchesRelativeFile]);
  
  // Theme state – read persisted value so login screen preference carries over
  const [theme, setThemeState] = useState<Theme>(() => {
    if (!readPersistedSettings) return 'system';
    try {
      const stored = readMigratedStorage('iofabrik_theme', 'cz_theme');
      if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
    } catch {
      // Storage may be unavailable in the desktop webview.
    }
    return 'system';
  });
  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    if (!readPersistedSettings) return;
    try {
      localStorage.setItem('iofabrik_theme', next);
    } catch {
      toast.error('Could not save your theme. It will apply for this session only.');
    }
  }, [readPersistedSettings]);

  // System theme detection and application
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    
    const applyTheme = (): void => {
      const isDark = theme === 'dark' || (theme === 'system' && mediaQuery.matches);
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.classList.toggle('light', !isDark);
    };

    applyTheme();
    
    // Listen for system theme changes
    const handleChange = (): void => {
      if (theme === 'system') {
        applyTheme();
      }
    };
    
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [theme]);

  // Toggle handlers - memoized to prevent unnecessary re-renders
  const toggleSidebar = useCallback(() => {
    _setSidebarCollapsed(prev => !prev);
    userToggledSidebar.current = true;
  }, []);

  // Explorer tab handlers
  const openExplorerTab = useCallback((tab: ExplorerTab) => {
    setExplorerTabs(prev => {
      // Check if tab already exists
      const existingTab = prev.find(t => t.id === tab.id);
      if (existingTab) {
        return prev;
      }
      // Add new tab
      return [...prev, tab];
    });
    setActiveExplorerTab(tab.id);
  }, []);

  const closeExplorerTab = useCallback((tabId: string) => {
    setExplorerTabs(prev => {
      const tab = prev.find(t => t.id === tabId);
      // Cannot close pinned tabs
      if (tab?.isPinned) return prev;
      
      const newTabs = prev.filter(t => t.id !== tabId);
      return newTabs;
    });
    
    // If closing active tab, switch to file browser
    setActiveExplorerTab(prev => {
      if (prev === tabId) {
        return FILE_BROWSER_TAB.id;
      }
      return prev;
    });
  }, []);

  // Keep explorer previews/diffs in sync with repository operations and external edits.
  useEffect(() => {
    const handleCloseAll = () => {
      closeAllPreviewTabs();
    };

    const handleInvalidation = (event: Event) => {
      const detail = (event as CustomEvent<ExplorerPreviewsInvalidated>).detail;
      if (!detail?.repoPath) return;
      invalidatePreviewTabs(detail);
    };

    window.addEventListener(CLOSE_ALL_PREVIEW_TABS_EVENT, handleCloseAll);
    window.addEventListener(EXPLORER_PREVIEWS_INVALIDATED_EVENT, handleInvalidation);

    return () => {
      window.removeEventListener(CLOSE_ALL_PREVIEW_TABS_EVENT, handleCloseAll);
      window.removeEventListener(EXPLORER_PREVIEWS_INVALIDATED_EVENT, handleInvalidation);
    };
  }, [closeAllPreviewTabs, invalidatePreviewTabs]);

  // Memoized context value to prevent unnecessary re-renders
  const value = useMemo<LayoutContextValue>(() => ({
    layoutReady,
    // Sidebar
    activeView,
    setActiveView,
    sidebarCollapsed,
    setSidebarCollapsed,
    sidebarWidth,
    setSidebarWidth,
    toggleSidebar,
    timelineHeight,
    setTimelineHeight,
    
    // Settings
    developerModeEnabled,
    setDeveloperModeEnabled,
    debugSettingsBusy,
    setDebugSettingsBusy,
    showChangeRequestPreviewFiles,
    setShowChangeRequestPreviewFiles,

    // Account dialog
    accountDialogOpen,
    setAccountDialogOpen,
    openAccountDialog,
    
    // Repository Settings
    selectedRepoSettingsCategory,
    setSelectedRepoSettingsCategory,
    
    onboardingStatus,
    onboardingTipsSeen,
    updateOnboarding,

    // Welcome
    selectedWelcomeCategory,
    setSelectedWelcomeCategory,
    newProjectPrefillPath,
    setNewProjectPrefillPath,
    
    // Explorer Tabs
    explorerTabs,
    activeExplorerTab,
    openExplorerTab,
    closeExplorerTab,
    setActiveExplorerTab,
    registerPlcReview,
    localMergeReviewProject,
    openLocalMergeReview,
    closeLocalMergeReview,
    
    // Theme
    theme,
    setTheme,
  }), [
    layoutReady,
    activeView, 
    onboardingStatus, onboardingTipsSeen, updateOnboarding,
    sidebarCollapsed, 
    sidebarWidth, 
    timelineHeight,
    setTimelineHeight,
    debugSettingsBusy,
    developerModeEnabled,
    showChangeRequestPreviewFiles,
    setShowChangeRequestPreviewFiles,
    accountDialogOpen,
    selectedRepoSettingsCategory,
    selectedWelcomeCategory,
    newProjectPrefillPath,
    explorerTabs,
    activeExplorerTab,
    openExplorerTab,
    closeExplorerTab,
    registerPlcReview,
    localMergeReviewProject,
    openLocalMergeReview,
    closeLocalMergeReview,
    theme,
    setTheme,
    openAccountDialog,
    setDeveloperModeEnabled,
    toggleSidebar,
  ]);

  return (
    <LayoutContext.Provider value={value}>
      {children}
    </LayoutContext.Provider>
  );
}

/**
 * useLayout - Hook to access layout context.
 * Must be used within a LayoutProvider.
 */
export function useLayout(): LayoutContextValue {
  const context = useContext(LayoutContext);
  if (!context) {
    if (import.meta.hot) {
      import.meta.hot.invalidate('LayoutContext identity changed during HMR');
      return {} as LayoutContextValue;
    }
    throw new Error('useLayout must be used within a LayoutProvider');
  }
  return context;
}
