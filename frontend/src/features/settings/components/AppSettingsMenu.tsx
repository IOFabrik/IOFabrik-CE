import { useCallback, useEffect, useRef, useState } from 'react';
import { CodeXml, FileDiff, FolderTree, Github, LogOut, Monitor, RefreshCw, Settings, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth, useLayout, useRepo, type Theme } from '../../../context';
import { ICON_SIZES } from '../../../shared/constants';
import { isWindowsDesktop } from '../../../shared/runtime/window';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, DropdownMenu, DropdownMenuCheckboxItem,
  DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuPortal, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '../../../shared/ui';
import { CheckForUpdates, GetCurrentVersion } from '../../../../bindings/iofabrik/services/appupdateservice';
import { IsEnabled, SetEnabled } from '../../../../bindings/iofabrik/services/debugservice';
import DataPathsDialog from './DataPathsDialog';
import GitHubDialog from './GitHubDialog';
import GitIdentityDialog from './GitIdentityDialog';

const themes: Record<Theme, string> = { system: 'System', light: 'Light', dark: 'Dark' };
type SettingsDialog = 'identity' | 'github' | 'paths' | 'stopLogging';

export default function AppSettingsMenu() {
  const {
    layoutReady, theme, setTheme, developerModeEnabled, setDeveloperModeEnabled,
    debugSettingsBusy, setDebugSettingsBusy,
    showChangeRequestPreviewFiles, setShowChangeRequestPreviewFiles,
  } = useLayout();
  const { isAuthenticated, userEmail, logout } = useAuth();
  const { ghAuthStatus, isCheckingGhAuth, isStartingGitHubLogin } = useRepo();
  const gear = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<SettingsDialog | null>(null);
  const [version, setVersion] = useState('');
  const [savingPreview, setSavingPreview] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const githubStatus = isStartingGitHubLogin ? 'Connecting…'
    : ghAuthStatus?.loggedIn ? 'Connected'
    : ghAuthStatus ? 'Not connected'
    : isCheckingGhAuth ? 'Checking…' : 'Unknown';

  useEffect(() => {
    if (open && !version) {
      void GetCurrentVersion().then(value => setVersion(value.trim().replace(/^v/i, ''))).catch(() => {});
    }
  }, [open, version]);

  useEffect(() => {
    function openFromKeyboard(event: KeyboardEvent) {
      if (event.key !== ',' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey
          || event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener('keydown', openFromKeyboard, true);
    return () => window.removeEventListener('keydown', openFromKeyboard, true);
  }, []);

  function openDialog(next: SettingsDialog) {
    // The menu item unmounts. Let the dialog restore focus to the gear.
    gear.current?.focus();
    setOpen(false);
    setDialog(next);
  }
  const closeDialog = useCallback(() => setDialog(null), []);

  async function changePreview(show: boolean) {
    setSavingPreview(true);
    try {
      await setShowChangeRequestPreviewFiles(show);
    } catch {
      toast.error('Could not save your ACD preview preference. Try changing it again.');
    } finally {
      setSavingPreview(false);
    }
  }

  async function changeDeveloperMode(enabled: boolean, stopLogging = false) {
    const source = menu.current;
    setDebugSettingsBusy(true);
    let error = 'Could not check whether debug logging is active.';
    try {
      if (stopLogging) {
        error = 'Could not stop debug logging. Developer Mode remains enabled.';
        await SetEnabled(false);
      } else if (!enabled && await IsEnabled()) {
        // A late logging check must never replace a dialog opened in the meantime.
        if (source?.isConnected) openDialog('stopLogging');
        return;
      }
      error = 'Could not save Developer Mode. Try again.';
      await setDeveloperModeEnabled(enabled);
    } catch {
      toast.error(error);
    } finally {
      setDebugSettingsBusy(false);
    }
  }

  async function checkForUpdates() {
    setCheckingUpdates(true);
    try {
      await CheckForUpdates();
    } catch {
      toast.error("Couldn't check for updates. Check your internet connection and try again.");
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function signOut() {
    setSigningOut(true);
    try {
      const result = await logout();
      if (!result.success) toast.error('Could not complete sign-out. Check your connection and try again.');
    } finally {
      setSigningOut(false);
    }
  }

  return (
    // Keep shortcuts in the mounted file browser and viewers out of the menu and its portals.
    <div className="contents" onKeyDown={event => event.stopPropagation()}>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button" ref={gear} title="App settings" aria-label="App settings"
            aria-keyshortcuts="Control+, Meta+,"
            className="flex h-10 w-10 items-center justify-center rounded text-theme-muted hover:text-theme-secondary hover-bg-theme-interactive data-[state=open]:bg-theme-muted data-[state=open]:text-theme-primary"
            onClick={event => {
              // Radix handles pointer and keyboard events. Assistive tools can send only a click.
              if (event.detail === 0) setOpen(current => !current);
            }}
            onContextMenu={event => { event.preventDefault(); setOpen(true); }}
          >
            <Settings size={ICON_SIZES.lg * 0.7} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={menu}
          side="right" align="end" sideOffset={6} collisionPadding={8}
          className="w-[19.25rem] max-w-[calc(100vw-1rem)] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto border-shell-divider"
        >
          <DropdownMenuLabel className="flex items-center justify-between text-theme-primary">
            App settings <span className="text-xs font-normal text-theme-muted">All projects</span>
          </DropdownMenuLabel>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="focus:bg-theme-muted data-[state=open]:bg-theme-muted">
              <Monitor /> <span className="flex-1">Theme</span>{' '}
              <span className="text-theme-secondary">{themes[theme]}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent className="border-shell-divider">
                <DropdownMenuRadioGroup value={theme} onValueChange={value => setTheme(value as Theme)}>
                  {Object.entries(themes).map(([value, name]) =>
                    <DropdownMenuRadioItem key={value} value={value}>{name}</DropdownMenuRadioItem>
                  )}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <DropdownMenuCheckboxItem
            indicator="switch" checked={showChangeRequestPreviewFiles} disabled={!layoutReady || savingPreview}
            onSelect={event => event.preventDefault()} onCheckedChange={changePreview}
          >
            <FileDiff /> Show ACD preview changes
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => openDialog('identity')}><UserRound /> Git identity…</DropdownMenuItem>
          <DropdownMenuItem disabled={isStartingGitHubLogin} onSelect={() => openDialog('github')}>
            <Github /> GitHub…{' '}
            <span className="ml-auto flex items-center gap-1.5 text-xs text-theme-secondary">
              {ghAuthStatus?.loggedIn && <span className="size-1.5 rounded-full bg-green-500" />}
              {githubStatus}
            </span>
          </DropdownMenuItem>
          {isAuthenticated && (
            <DropdownMenuItem onSelect={signOut} disabled={signingOut}>
              <LogOut /> Sign out of IOFabrik{' '}
              <span className="ml-auto truncate text-xs text-theme-secondary" title={userEmail ?? undefined}>{userEmail}</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {isWindowsDesktop() && import.meta.env.MODE === 'production' && (
            <DropdownMenuItem onSelect={checkForUpdates} disabled={checkingUpdates}>
              <RefreshCw /> {checkingUpdates ? 'Checking for updates…' : 'Check for updates'}
            </DropdownMenuItem>
          )}
          <DropdownMenuCheckboxItem
            indicator="switch" checked={developerModeEnabled} disabled={!layoutReady || debugSettingsBusy}
            onSelect={event => event.preventDefault()} onCheckedChange={changeDeveloperMode}
          >
            <CodeXml /> Developer Mode
          </DropdownMenuCheckboxItem>
          {developerModeEnabled && (
            <DropdownMenuItem disabled={debugSettingsBusy} onSelect={() => openDialog('paths')}><FolderTree /> Data paths…</DropdownMenuItem>
          )}
          {version && <div className="px-2 py-1.5 text-xs text-theme-muted">IOFabrik v{version}</div>}
        </DropdownMenuContent>
      </DropdownMenu>

      {dialog === 'identity' && <GitIdentityDialog onClose={closeDialog} />}
      {dialog === 'github' && <GitHubDialog onClose={closeDialog} />}
      {dialog === 'paths' && <DataPathsDialog onClose={closeDialog} />}
      {dialog === 'stopLogging' && (
        <AlertDialog open onOpenChange={closeDialog} closeOnEscape={!debugSettingsBusy}>
          <AlertDialogContent size="md" aria-labelledby="stop-debug-logging">
            <AlertDialogHeader>
              <AlertDialogTitle id="stop-debug-logging">Stop debug logging?</AlertDialogTitle>
              <AlertDialogDescription>Turning off Developer Mode also stops debug logging.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-wrap">
              <AlertDialogCancel disabled={debugSettingsBusy}>Keep Developer Mode on</AlertDialogCancel>
              <AlertDialogAction variant="default" disabled={debugSettingsBusy} onClick={() => changeDeveloperMode(false, true)}>
                Stop logging and disable
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
