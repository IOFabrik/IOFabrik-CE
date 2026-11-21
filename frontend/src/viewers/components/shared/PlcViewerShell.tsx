import { memo, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ICON_SIZES } from '../../../shared/constants';
import { PlcTabBar, type PlcTab } from './PlcTabBar';

interface PlcViewerShellProps {
  navigator: ReactNode;
  showNavigator: boolean;
  onToggleNavigator: () => void;
  tabs: PlcTab[];
  activeTabId: string | null;
  onTabSelect: (id: string) => void;
  onTabClose: (id: string) => void;
  tabsLabel?: string;
  children: ReactNode;
}

/** Owns pane layout only. Callers retain tab identity, view dispatch and mounted content. */
function PlcViewerShell({ navigator, showNavigator, onToggleNavigator, tabs, activeTabId, onTabSelect, onTabClose, tabsLabel, children }: PlcViewerShellProps) {
  return (
    <div className="h-full flex flex-col overflow-hidden bg-theme-surface">
      {/* Main content area */}
      <div className="min-h-0 min-w-0 flex-1 flex overflow-hidden">
        {/* Navigator sidebar */}
        {showNavigator && <div className="w-64 bg-theme-surface overflow-hidden flex flex-col">{navigator}</div>}
        {/* Toggle button for navigator */}
        <button
          onClick={onToggleNavigator}
          className="flex items-center justify-center w-5 bg-theme-surface border-r border-shell-divider hover:bg-theme-muted transition-colors"
          title={showNavigator ? 'Hide navigator' : 'Show navigator'}
          aria-expanded={showNavigator}
        >
          {showNavigator ? <ChevronLeft size={ICON_SIZES.xs} className="text-theme-secondary" />
            : <ChevronRight size={ICON_SIZES.xs} className="text-theme-secondary" />}
        </button>
        {/* Content area with tabs */}
        <div className="min-h-0 min-w-0 flex-1 flex flex-col overflow-hidden">
          {/* Tab bar */}
          <PlcTabBar tabs={tabs} activeTabId={activeTabId} onTabSelect={onTabSelect} onTabClose={onTabClose} label={tabsLabel} />
          {/* Tab content */}
          <div className="min-h-0 flex-1 overflow-hidden relative">{children}</div>
        </div>
      </div>
    </div>
  );
}

export default memo(PlcViewerShell);
