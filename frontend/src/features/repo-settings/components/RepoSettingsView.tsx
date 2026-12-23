/**
 * RepoSettingsView - Repository settings sidebar navigation.
 * Displays repository settings categories; actual forms are shown in MainArea.
 */
import { memo } from 'react';
import { REPO_SETTINGS_CATEGORIES, type SettingsCategory } from '../../../shared/constants';
import { useLayout } from '../../../context';

// ============================================================================
// Types
// ============================================================================

interface SettingsItemProps {
  category: SettingsCategory;
  isSelected: boolean;
  onSelect: () => void;
}

// ============================================================================
// Components
// ============================================================================

/**
 * SettingsItem - Category item in the repo settings list.
 */
const SettingsItem = memo(function SettingsItem({ category, isSelected, onSelect }: SettingsItemProps): JSX.Element {
  return (
    <div 
      onClick={onSelect}
      className={`px-3 py-2 cursor-pointer transition-colors ${
        isSelected 
          ? 'bg-theme-muted border-l-2 border-theme-accent'
          : 'hover:bg-theme-hover border-l-2 border-transparent'
      }`}
    >
      <p className="text-theme-primary text-sm">{category.name}</p>
      <p className="text-theme-secondary text-xs">{category.description}</p>
    </div>
  );
});

function RepoSettingsView(): JSX.Element {
  const { selectedRepoSettingsCategory, setSelectedRepoSettingsCategory } = useLayout();

  return (
    <div className="flex flex-col h-full">
      {/* Category list */}
      <div>
        {REPO_SETTINGS_CATEGORIES.map(category => (
          <SettingsItem 
            key={category.id} 
            category={category} 
            isSelected={selectedRepoSettingsCategory === category.id}
            onSelect={() => setSelectedRepoSettingsCategory(category.id)}
          />
        ))}
      </div>
    </div>
  );
}

export default memo(RepoSettingsView);
