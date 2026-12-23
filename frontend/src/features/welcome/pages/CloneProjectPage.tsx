/**
 * CloneProjectPage - Clone an existing repository from GitHub.
 *
 * Two input modes:
 *  1. **Browse** — authenticate with GitHub, search/select from your repos (personal + org).
 *  2. **Manual URL** — paste an HTTPS or SSH clone URL directly.
 *
 * Destination folder is chosen via native folder picker.
 * On success the cloned repo is automatically opened.
 */
import {
  memo,
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
  type CSSProperties,
} from 'react';
import {
  Download,
  Github,
  FolderOpen,
  Check,
  Loader2,
  AlertCircle,
  Search,
  Lock,
  Globe,
  Star,
  GitFork,
} from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ICON_SIZES } from '../../../shared/constants';
import { openExternalUrl } from '../../../shared/runtime/browser';
import { ICON_STYLES } from '../../../shared/utils/gitHelpers';
import { useRepo } from '../../../context';
import GitHubDeviceFlowModal from '../../auth/components/GitHubDeviceFlowModal';
import { useGitHubDeviceFlow } from '../../auth/hooks/useGitHubDeviceFlow';
import ProjectCreationStepper, { type StepperStatus } from '../components/ProjectCreationStepper';
import { Button, Input, Select, Switch } from '../../../shared/ui';
import type { SelectOption } from '../../../shared/ui';
import { OpenFolderDialog } from '../../../../bindings/iofabrik/services/filedialogservice';
import { RepoListAccessible, RepoClone } from '../../../../bindings/iofabrik/services/githubservice';
import type { GitHubRepo } from '../../../../bindings/iofabrik/services/models';

// ============================================================================
// Types
// ============================================================================

/** Tracks which input mode the user is using. */
type InputMode = 'browse' | 'url';

/** A repo entry enriched with its display group (owner). */
interface GroupedRepo {
  repo: GitHubRepo;
  owner: string;
}

// ============================================================================
// Constants
// ============================================================================


/** Matches `https://github.com/owner/repo` or `git@github.com:owner/repo.git` */
const GIT_URL_RE =
  /^(?:https?:\/\/[^/]+\/[^/]+\/[^/]+(?:\.git)?|git@[^:]+:[^/]+\/[^/]+(?:\.git)?)$/i;

// ============================================================================
// Sub-components
// ============================================================================

/** SectionCard — shared card wrapper (same pattern as NewProjectPage). */
function SectionCard({
  title,
  className = '',
  children,
}: {
  title: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`bg-theme-surface border border-theme-default rounded-lg p-5 ${className}`}>
      <h3 className="text-sm font-medium text-theme-primary mb-4">{title}</h3>
      {children}
    </div>
  );
}

/** A single repo row in the search results list. */
function RepoRow({
  repo,
  isSelected,
  onSelect,
}: {
  repo: GitHubRepo;
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full text-left px-3 py-2.5 flex items-center gap-3 transition-colors rounded border border-l-2 border-transparent ${
        isSelected
          ? 'border-l-theme-accent bg-theme-muted'
          : 'hover:bg-theme-hover'
      }`}
    >
      {repo.private ? (
        <Lock size={13} className="text-theme-muted shrink-0" />
      ) : (
        <Globe size={13} className="text-theme-muted shrink-0" />
      )}

      <div className="flex-1 min-w-0">
        <p className="text-sm text-theme-primary font-medium truncate">
          {repo.fullName}
        </p>
        {repo.description && (
          <p className="text-xs text-theme-secondary truncate mt-0.5">
            {repo.description}
          </p>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0 text-xs text-theme-secondary">
        {repo.language && (
          <span className="hidden sm:inline">{repo.language}</span>
        )}
        {repo.stargazersCount > 0 && (
          <span className="flex items-center gap-0.5">
            <Star size={11} />
            {repo.stargazersCount}
          </span>
        )}
        {repo.forksCount > 0 && (
          <span className="flex items-center gap-0.5">
            <GitFork size={11} />
            {repo.forksCount}
          </span>
        )}
      </div>
    </button>
  );
}

// ============================================================================
// Main component
// ============================================================================

function CloneProjectPage(): JSX.Element {
  const {
    openRepo,
    ghAuthStatus,
    isCheckingGhAuth,
  } = useRepo();

  // ── Input mode ────────────────────────────────────────────────────────
  const [inputMode, setInputMode] = useState<InputMode>('browse');

  // ── GitHub auth (device flow modal) ───────────────────────────────────
  const {
    deviceFlow,
    startDeviceFlow,
    closeDeviceFlow,
    handleDeviceFlowOpenChange,
  } = useGitHubDeviceFlow({
    onStartError: (message) => setCloneError(message),
  });

  // ── Repository browsing state ─────────────────────────────────────────
  const [repos, setRepos] = useState<GroupedRepo[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [repoSearchQuery, setRepoSearchQuery] = useState('');
  const [selectedRepo, setSelectedRepo] = useState<GitHubRepo | null>(null);
  const [ownerFilter, setOwnerFilter] = useState(''); // '' = all
  const [repoLoadError, setRepoLoadError] = useState<string | null>(null);
  const repoLoadVersion = useRef(0);
  const repoScrollRef = useRef<HTMLDivElement>(null);
  const refreshAfterRepositorySetup = useRef(false);

  // ── Manual URL state ──────────────────────────────────────────────────
  const [manualUrl, setManualUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);

  // ── Destination folder state ──────────────────────────────────────────
  const [destPath, setDestPath] = useState('');
  const [isBrowsingDest, setIsBrowsingDest] = useState(false);
  const [isShallowClone, setIsShallowClone] = useState(true);

  // ── Clone progress state ──────────────────────────────────────────────
  const [isCloning, setIsCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [stepperStep, setStepperStep] = useState(0);
  const [stepperStatus, setStepperStatus] = useState<StepperStatus>('idle');

  // ── Derived ───────────────────────────────────────────────────────────
  const isLoggedIn = ghAuthStatus?.loggedIn === true;
  const ghUsername = ghAuthStatus?.username ?? '';
  const repositoryAccessUrl = ghAuthStatus?.repositoryAccessUrl;

  const ownerOptions = useMemo(() => {
    const options: SelectOption[] = [{ value: '', label: 'All' }];
    const personalOwner = ghUsername.toLowerCase();
    if (personalOwner) options.push({ value: personalOwner, label: `${ghUsername} (personal)` });
    const owners = new Map<string, string>();
    for (const { owner } of repos) owners.set(owner.toLowerCase(), owner);
    owners.delete(personalOwner);
    for (const [value, label] of [...owners].sort((a, b) => a[1].localeCompare(b[1]))) {
      options.push({ value, label });
    }
    return options;
  }, [ghUsername, repos]);

  // Whether the clone button should be enabled
  const canClone = useMemo(() => {
    if (isCloning) return false;
    if (!destPath) return false;

    if (inputMode === 'browse') {
      return !isLoadingRepos && !!selectedRepo;
    }
    // url mode
    return !!manualUrl.trim() && !urlError;
  }, [isCloning, isLoadingRepos, destPath, inputMode, selectedRepo, manualUrl, urlError]);

  // ── Filter repos by owner + search query ──────────────────────────────
  const filteredRepos = useMemo(() => {
    let list = repos;

    if (ownerFilter) {
      list = list.filter(r => r.owner.toLowerCase() === ownerFilter);
    }

    const q = repoSearchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        r =>
          r.repo.fullName.toLowerCase().includes(q) ||
          (r.repo.description && r.repo.description.toLowerCase().includes(q)),
      );
    }

    return list;
  }, [repos, ownerFilter, repoSearchQuery]);

  const virtualizeRepos = filteredRepos.length > 50;
  const repoRows = useVirtualizer({
    count: filteredRepos.length,
    getScrollElement: () => repoScrollRef.current,
    getItemKey: (index) => filteredRepos[index].repo.fullName,
    estimateSize: () => 60,
    overscan: 5,
    enabled: virtualizeRepos,
  });
  const visibleRepos = virtualizeRepos
    ? repoRows.getVirtualItems().map(({ index, start }) => ({ repo: filteredRepos[index].repo, index, start }))
    : filteredRepos.map(({ repo }, index) => ({ repo, index, start: undefined }));

  useEffect(() => {
    if (repoScrollRef.current) repoScrollRef.current.scrollTop = 0;
  }, [ownerFilter, repoSearchQuery]);

  const loadRepositories = useCallback(async () => {
    const version = ++repoLoadVersion.current;
    setIsLoadingRepos(true);
    setRepoLoadError(null);

    try {
      const result = await RepoListAccessible();
      if (version !== repoLoadVersion.current) return;
      setRepoLoadError(result.error || (result.success ? null : 'Could not load repositories. Refresh to try again.'));
      const byName = new Map((result.repos ?? []).map(repo => [repo.fullName.toLowerCase(), repo]));
      const entries = Array.from(byName.values(), repo => ({ repo, owner: repo.fullName.split('/')[0] }));
      entries.sort((a, b) => (b.repo.updatedAt ?? '').localeCompare(a.repo.updatedAt ?? '') || a.repo.fullName.localeCompare(b.repo.fullName));
      setRepos(entries);
      setSelectedRepo(selected => entries.find(({ repo }) => repo.fullName === selected?.fullName)?.repo ?? null);
      setOwnerFilter(owner => entries.some(entry => entry.owner.toLowerCase() === owner) ? owner : '');
    } catch {
      if (version !== repoLoadVersion.current) return;
      setRepoLoadError('Could not load repositories. Refresh to try again.');
      setRepos([]);
      setOwnerFilter('');
      setSelectedRepo(null);
    } finally {
      if (version === repoLoadVersion.current) setIsLoadingRepos(false);
    }
  }, []);

  useEffect(() => {
    refreshAfterRepositorySetup.current = false;
    setRepos([]);
    setOwnerFilter('');
    setRepoSearchQuery('');
    setSelectedRepo(null);
    setRepoLoadError(null);
    if (isLoggedIn) void loadRepositories();
    else setIsLoadingRepos(false);
    return () => { repoLoadVersion.current += 1; };
  }, [isLoggedIn, ghUsername, loadRepositories]);

  useEffect(() => {
    if (!isLoggedIn || inputMode !== 'browse') return;
    const refresh = (): void => {
      if (!refreshAfterRepositorySetup.current) return;
      refreshAfterRepositorySetup.current = false;
      void loadRepositories();
    };
    const handleVisibility = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [inputMode, isLoggedIn, loadRepositories]);

  const handleSetUpRepositoryAccess = useCallback(async () => {
    if (!repositoryAccessUrl) return;
    setCloneError(null);
    refreshAfterRepositorySetup.current = true;
    if (!(await openExternalUrl(repositoryAccessUrl))) {
      refreshAfterRepositorySetup.current = false;
      setCloneError('Could not open GitHub. Try again.');
    }
  }, [repositoryAccessUrl]);

  // ── GitHub auth handlers ──────────────────────────────────────────────

  const handleGitHubConnect = useCallback(async () => {
    setCloneError(null);
    await startDeviceFlow();
  }, [startDeviceFlow]);

  // ── Manual URL validation ─────────────────────────────────────────────

  const handleManualUrlChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setManualUrl(value);
      if (value.trim() && !GIT_URL_RE.test(value.trim())) {
        setUrlError('Enter a valid HTTPS or SSH git URL');
      } else {
        setUrlError(null);
      }
    },
    [],
  );

  // ── Destination folder browsing ───────────────────────────────────────

  const handleBrowseDest = useCallback(async () => {
    setIsBrowsingDest(true);
    try {
      const result = await OpenFolderDialog();
      if (result.selected && result.path) {
        setDestPath(result.path);
      }
    } catch (err) {
      console.error('Failed to open folder dialog:', err);
    } finally {
      setIsBrowsingDest(false);
    }
  }, []);

  // ── Stepper steps for clone flow ──────────────────────────────────────
  const cloneSteps = useMemo(() => [
    { id: 'clone', label: 'Cloning' },
    { id: 'done', label: 'Done' },
  ], []);

  // ── Clone ─────────────────────────────────────────────────────────────

  const handleClone = useCallback(async () => {
    if (!canClone) return;
    setIsCloning(true);
    setCloneError(null);
    setStepperStep(0);
    setStepperStatus('running');

    try {
      let repoIdentifier: string;

      if (inputMode === 'browse' && selectedRepo) {
        repoIdentifier = selectedRepo.fullName;
      } else {
        repoIdentifier = manualUrl.trim();
      }

      const result = await RepoClone(repoIdentifier, destPath, isShallowClone);

      if (result.success) {
        // Step 1: Done
        setStepperStep(1);
        setStepperStatus('success');

        // Auto-open the cloned repo
        const clonedPath = result.cloneDir;
        if (clonedPath) {
          await openRepo(clonedPath);
        }
      } else {
        setStepperStatus('error');
        setCloneError(result.error || 'Clone failed');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStepperStatus('error');
      setCloneError(msg);
    } finally {
      setIsCloning(false);
    }
  }, [canClone, inputMode, selectedRepo, manualUrl, destPath, isShallowClone, openRepo]);

  // ── Render ────────────────────────────────────────────────────────────

  return (
    <div className="flex-1 overflow-auto animate-screen-enter">
      <div className="max-w-2xl mx-auto p-8">
        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-2">
            <Download style={ICON_STYLES.md as CSSProperties} className="text-theme-muted" />
            <h2 className="text-xl text-theme-primary font-medium">Clone Project</h2>
          </div>
          <p className="text-theme-muted text-sm">
            Clone an existing repository from GitHub
          </p>
        </div>

        {/* Error banner */}
        {(repoLoadError || cloneError) && (
          <div className="border border-theme-default border-l-2 border-l-theme-error bg-theme-elevated rounded-lg p-4 flex items-start gap-3 mb-6">
            <AlertCircle className="text-theme-error shrink-0 mt-0.5" size={16} />
            <span className="text-theme-primary text-sm">{repoLoadError || cloneError}</span>
          </div>
        )}

        {/* ─── Section: Repository Source ─────────────────────────────── */}
        <SectionCard title="Repository" className="mb-6">
          {/* Mode tabs */}
          <div className="flex gap-1 p-0.5 bg-theme-elevated rounded-lg mb-4 w-fit">
            <button
              type="button"
              onClick={() => setInputMode('browse')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                inputMode === 'browse'
                  ? 'bg-theme-surface text-theme-primary shadow-sm'
                  : 'text-theme-muted hover:text-theme-secondary'
              }`}
            >
              Browse GitHub
            </button>
            <button
              type="button"
              onClick={() => setInputMode('url')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                inputMode === 'url'
                  ? 'bg-theme-surface text-theme-primary shadow-sm'
                  : 'text-theme-muted hover:text-theme-secondary'
              }`}
            >
              Paste URL
            </button>
          </div>

          {/* ── Browse mode ────────────────────────────────────────── */}
          {inputMode === 'browse' && (
            <div className="space-y-4">
              {/* GitHub account */}
              <div>
                <label className="block text-xs text-theme-secondary mb-1.5 font-medium">
                  GitHub Account
                </label>
                {isLoggedIn ? (
                  <div className="flex items-center gap-2 border border-theme-default bg-theme-elevated rounded px-3 py-2">
                    <Check size={14} className="text-theme-success" />
                    <Github size={14} className="text-theme-secondary" />
                    <span className="min-w-0 truncate text-sm text-theme-primary">@{ghUsername}</span>
                    <div className="ml-auto flex flex-wrap justify-end gap-2">
                      {repositoryAccessUrl && repos.length > 0 && (
                        <Button variant="ghost" size="sm" onClick={handleSetUpRepositoryAccess} disabled={isLoadingRepos || isCloning}>
                          Manage repository access
                        </Button>
                      )}
                      <Button variant="secondary" size="sm" onClick={loadRepositories} disabled={isLoadingRepos || isCloning}>
                        Refresh repositories
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleGitHubConnect}
                    disabled={isCheckingGhAuth || isCloning}
                  >
                    {isCheckingGhAuth ? (
                      <Loader2 className="animate-spin" size={14} />
                    ) : (
                      <Github style={{ width: ICON_SIZES.sm, height: ICON_SIZES.sm }} />
                    )}
                    <span className="ml-1.5">Connect GitHub Account</span>
                  </Button>
                )}
              </div>

              {/* Repo search + filter (shown after login) */}
              {isLoggedIn && (
                <>
                  {/* Owner filter + search */}
                  <div className="flex gap-2">
                    <div className="w-44 shrink-0">
                      <Select
                        value={ownerFilter}
                        onValueChange={setOwnerFilter}
                        options={ownerOptions}
                        placeholder="All owners"
                        disabled={isLoadingRepos || isCloning}
                      />
                    </div>
                    <div className="flex-1 relative">
                      <Search
                        size={14}
                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-theme-muted pointer-events-none"
                      />
                      <Input
                        value={repoSearchQuery}
                        onChange={(e) => setRepoSearchQuery(e.target.value)}
                        placeholder="Search repositories…"
                        className="pl-8 text-xs"
                        disabled={isLoadingRepos || isCloning}
                      />
                    </div>
                  </div>

                  {/* Repo list */}
                  <div ref={repoScrollRef} className="border border-theme-default rounded-lg max-h-64 overflow-y-auto">
                    {isLoadingRepos ? (
                      <div className="flex items-center justify-center py-10 gap-2 text-theme-muted text-sm">
                        <Loader2 className="animate-spin" size={16} />
                        Loading repositories…
                      </div>
                    ) : filteredRepos.length === 0 && !ownerFilter && !repoSearchQuery.trim() && !repoLoadError && repositoryAccessUrl ? (
                      <div className="space-y-3 px-4 py-8 text-center text-sm text-theme-muted">
                        <p>Give IOFabrik Desktop access to your repositories on GitHub, then return here.</p>
                        <Button variant="secondary" size="sm" onClick={handleSetUpRepositoryAccess} disabled={isCloning}>
                          Set up repository access
                        </Button>
                      </div>
                    ) : filteredRepos.length === 0 ? (
                      <div className="text-center py-10 text-theme-muted text-sm">
                        {repoSearchQuery.trim()
                          ? 'No repositories match your search'
                          : "No repositories found. Check your GitHub account and refresh. For organization repositories, ask an owner to check IOFabrik Desktop's access."}
                      </div>
                    ) : (
                      <div className="relative divide-y divide-theme-default" style={virtualizeRepos ? { height: repoRows.getTotalSize() } : undefined}>
                        {visibleRepos.map(({ repo, index, start }) => (
                          <div
                            key={repo.fullName}
                            data-index={index}
                            ref={virtualizeRepos ? repoRows.measureElement : undefined}
                            className={virtualizeRepos ? 'absolute inset-x-0 top-0' : undefined}
                            style={start === undefined ? undefined : { transform: `translateY(${start}px)` }}
                          >
                            <RepoRow
                              repo={repo}
                              isSelected={selectedRepo?.fullName === repo.fullName}
                              onSelect={() => setSelectedRepo(repo)}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Selected repo summary */}
                  {selectedRepo && (
                    <div className="flex items-center gap-2 border border-theme-default bg-theme-elevated rounded-lg px-3 py-2">
                      <Check size={14} className="text-theme-accent shrink-0" />
                      <span className="text-theme-primary text-xs truncate">
                        Selected: <strong>{selectedRepo.fullName}</strong>
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ── URL mode ───────────────────────────────────────────── */}
          {inputMode === 'url' && (
            <div>
              <label className="block text-xs text-theme-secondary mb-1.5 font-medium">
                Repository URL
              </label>
              <Input
                value={manualUrl}
                onChange={handleManualUrlChange}
                placeholder="https://github.com/owner/repo.git"
                className="text-xs"
                disabled={isCloning}
              />
              {urlError && (
                <p className="text-theme-error text-xs mt-1.5 flex items-center gap-1">
                  <AlertCircle size={12} />
                  {urlError}
                </p>
              )}
              <p className="text-theme-muted text-xs mt-1.5">
                Supports HTTPS and SSH URLs
              </p>
            </div>
          )}
        </SectionCard>

        {/* ─── Section: Destination ───────────────────────────────────── */}
        <SectionCard title="Destination" className="mb-8">
          <label className="block text-xs text-theme-secondary mb-1.5 font-medium">
            Clone Into
          </label>
          <div className="flex gap-2">
            <Input
              readOnly
              value={destPath}
              placeholder="Select a destination folder…"
              className="flex-1 text-xs cursor-pointer"
              onClick={handleBrowseDest}
            />
            <Button
              variant="secondary"
              onClick={handleBrowseDest}
              disabled={isBrowsingDest || isCloning}
            >
              {isBrowsingDest ? (
                <Loader2 className="animate-spin" size={14} />
              ) : (
                <FolderOpen style={ICON_STYLES.sm as CSSProperties} />
              )}
              <span className="ml-1.5">Browse</span>
            </Button>
          </div>
          <p className="text-theme-muted text-xs mt-1.5">
            A new folder with the repository name will be created here.
          </p>

          <div className="mt-5 pt-4 border-t border-theme-default">
            <div className="flex items-center justify-between">
              <label className="block text-xs text-theme-secondary font-medium">
                Shallow Clone
              </label>
              <Switch
                checked={isShallowClone}
                onCheckedChange={setIsShallowClone}
                disabled={isCloning}
              />
            </div>
            <p className="text-theme-muted text-xs mt-1.5">
              Download only the latest snapshot of the repository to clone faster.
            </p>
          </div>
        </SectionCard>

        {/* ─── Progress stepper (shown during/after clone) ────────────── */}
        {stepperStatus !== 'idle' && (
          <div className="bg-theme-surface border border-theme-default rounded-lg p-5 mb-6">
            <ProjectCreationStepper
              steps={cloneSteps}
              currentStep={stepperStep}
              status={stepperStatus}
              error={stepperStatus === 'error' ? cloneError ?? undefined : undefined}
            />
          </div>
        )}

        {/* ─── Clone button ──────────────────────────────────────────── */}
        <div className="flex items-center justify-end gap-3">
          <Button size="lg" onClick={handleClone} disabled={!canClone}>
            {isCloning ? (
              <>
                <Loader2 className="animate-spin" size={16} />
                <span className="ml-2">Cloning…</span>
              </>
            ) : (
              <>
                <Download style={ICON_STYLES.sm as CSSProperties} />
                <span className="ml-1.5">Clone Project</span>
              </>
            )}
          </Button>
        </div>

        {/* GitHub Device Flow Modal */}
        <GitHubDeviceFlowModal
          open={deviceFlow.isOpen}
          userCode={deviceFlow.userCode}
          verificationUrl={deviceFlow.verificationUrl}
          onComplete={closeDeviceFlow}
          onOpenChange={handleDeviceFlowOpenChange}
        />
      </div>
    </div>
  );
}

export default memo(CloneProjectPage);
