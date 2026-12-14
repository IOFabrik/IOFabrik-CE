import { useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronRight, FileCode, Files, FileText, FolderGit2, GitBranch, GitPullRequest, Merge, Moon, RefreshCw, Search, Sun, TriangleAlert } from 'lucide-react';
import { useLayout } from '../../../context';
import { ICON_SIZES, VIEWS, type ViewType } from '../../../shared/constants';
import { Button, Input, Select, Switch, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../../shared/ui';
import { ActivityBarNavigation } from '../../../widgets/layout/ActivityBar';
import { AppShell } from '../../../widgets/layout/AppLayout';
import { MainPanel } from '../../../widgets/layout/MainArea';
import { SidebarPanel } from '../../../widgets/layout/Sidebar';
import { SyncAction, TopBarFrame } from '../../../widgets/layout/TopBar';
import { windowControlProps } from '../../../widgets/layout/WindowControls';
import { reviewStatusFromDecision, reviewStatusLabel } from '../lib/change-request-presentation';
import { reviewSubjects } from './review-fixtures';
import { ReviewPrototype } from './ReviewPrototype';
import type { ReviewSubject } from './review-state';

type Entry = { subject: ReviewSubject; returnView: ViewType };

const taskViews = [VIEWS.EXPLORER, VIEWS.REVIEWS];
const mergeSubjects = reviewSubjects.filter((review) => review.kind === 'merge');
const changeRequest = reviewSubjects.find((review) => review.kind === 'change-request')!;
const sync = reviewSubjects.find((review) => review.kind === 'sync')!;
const recovery = reviewSubjects.find((review) => review.kind === 'merge-recovery')!;
const branch = sync.currentBranch;
const fixtureRequest = {
  ...changeRequest.request!,
  reviewStatus: reviewStatusFromDecision(changeRequest.request?.reviewDecision),
  updatedAt: '2026-12-04T10:00:00Z',
};
const fixtureUpdatedDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  .format(Date.parse(fixtureRequest.updatedAt));

export default function ReviewFixtureShell(): JSX.Element {
  const { activeView, setActiveView, setSidebarCollapsed, theme, setTheme, developerModeEnabled, setDeveloperModeEnabled } = useLayout();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [mergeTarget, setMergeTarget] = useState(mergeSubjects[0]!.currentBranch);
  const [requestSearch, setRequestSearch] = useState('');
  const [requestAuthor, setRequestAuthor] = useState('all');
  const [requestReview, setRequestReview] = useState('all');
  const mergeButton = useRef<HTMLButtonElement>(null);
  const requestButton = useRef<HTMLButtonElement>(null);
  const syncButton = useRef<HTMLButtonElement>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const isDark = theme === 'dark'
    || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const showingRequests = activeView === VIEWS.REVIEWS && !entry;

  function openReview(subject: ReviewSubject): void {
    setEntry({ subject, returnView: entry?.returnView ?? activeView });
    if (subject.kind !== 'sync') setActiveView(VIEWS.REVIEWS);
    setSidebarCollapsed(false);
  }

  function selectMergeTarget(target: string): void {
    const subject = mergeSubjects.find((candidate) => candidate.currentBranch === target);
    if (!subject) return;
    setMergeTarget(target);
    openReview(subject);
  }

  function closeReview(): void {
    if (!entry) return;
    const focusTarget = {
      merge: mergeButton,
      'change-request': requestButton,
      sync: syncButton,
      'merge-recovery': recoveryButton,
    }[entry.subject.kind];
    setEntry(null);
    setActiveView(entry.returnView);
    setSidebarCollapsed(false);
    requestAnimationFrame(() => focusTarget.current?.focus());
  }

  const requestMatchesFilter = (requestAuthor === 'all' || requestAuthor === fixtureRequest.author)
    && (requestReview === 'all' || requestReview === fixtureRequest.reviewStatus)
    && [changeRequest.title, String(fixtureRequest.number), fixtureRequest.author, changeRequest.currentBranch, changeRequest.incomingBranch]
      .some((value) => value.toLocaleLowerCase().includes(requestSearch.trim().toLocaleLowerCase()));

  function renderShell({ sidebar, main, dialog, onSimulateBranchUpdate }: {
    sidebar: ReactNode;
    main: ReactNode;
    dialog?: ReactNode;
    onSimulateBranchUpdate?: () => void;
  }): JSX.Element {
    const inReviews = (Boolean(entry) && !dialog) || showingRequests;
    return (
      <>
        <AppShell
          topBar={(
            <TopBarFrame>
              <div {...windowControlProps} className="flex min-w-0 items-center gap-2 text-theme-secondary">
                <span>Repository:</span>
                <span className="flex min-w-0 items-center gap-1.5 rounded-md bg-theme-muted px-2.5 py-1.5 text-theme-primary">
                  <FolderGit2 size={ICON_SIZES.sm} aria-hidden="true" className="shrink-0" />
                  <span className="truncate">Mixer Station</span>
                </span>
                <span className="ml-1">Branch:</span>
                <span className="flex min-w-0 items-center gap-1.5 rounded-md bg-theme-muted px-2.5 py-1.5 text-theme-primary">
                  <GitBranch size={ICON_SIZES.sm} aria-hidden="true" className="shrink-0" />
                  <span className="truncate">{branch}</span>
                </span>
              </div>
              <span role="separator" aria-orientation="vertical" className="mx-1 h-4 w-px shrink-0 bg-theme-muted" />
              <div {...windowControlProps} className="flex shrink-0 items-center gap-1">
                <SyncAction
                  buttonRef={syncButton}
                  onClick={() => openReview(sync)}
                  description="Review shared mixer updates."
                  incoming={2}
                  outgoing={1}
                  syncing={Boolean(dialog)}
                  disabled={Boolean(dialog)}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={isDark ? 'Use light theme' : 'Use dark theme'}
                  title={isDark ? 'Use light theme' : 'Use dark theme'}
                  onClick={() => setTheme(isDark ? 'light' : 'dark')}
                >
                  {isDark ? <Sun size={ICON_SIZES.sm} /> : <Moon size={ICON_SIZES.sm} />}
                </Button>
              </div>
              <label {...windowControlProps} className="flex shrink-0 items-center gap-2 text-xs text-theme-muted">
                <span>Developer Mode</span>
                <Switch checked={developerModeEnabled} onCheckedChange={setDeveloperModeEnabled} />
              </label>
              <span className="text-xs text-theme-muted">Review fixtures</span>
              {onSimulateBranchUpdate && (
                <Button {...windowControlProps} variant="ghost" size="sm" onClick={onSimulateBranchUpdate}>Simulate branch update</Button>
              )}
            </TopBarFrame>
          )}
          activityBar={<ActivityBarNavigation isGitRepo views={taskViews} onNavigate={() => setEntry(null)} />}
          sidebar={(
            <SidebarPanel title={inReviews ? 'Reviews' : 'Home'} keepMounted={inReviews} childScroll>
              {inReviews ? sidebar ?? <NoReviewSelected /> : (
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex-1 overflow-y-auto px-4 pb-4 text-sm">
                    <h3 className="mb-3 font-semibold">Project files</h3>
                    <ProjectFileGroup title="PLC" names={['Startup.ACD', 'AlarmLimits.L5X', 'shift-checklist.txt']} />
                    <ProjectFileGroup title="Docs" names={['Mixer Inspection.pdf']} />
                  </div>
                  <div className="shrink-0 border-t border-theme-default p-4">
                    <Button ref={mergeButton} size="sm" variant="secondary" disabled={Boolean(dialog)}
                      onClick={() => selectMergeTarget(mergeTarget)}>
                      <Merge size={ICON_SIZES.sm} aria-hidden="true" />
                      Merge
                    </Button>
                  </div>
                </div>
              )}
            </SidebarPanel>
          )}
        >
          <MainPanel>
            {inReviews && main ? main : showingRequests ? (
              <>
                <header className="shrink-0 border-b border-theme-default px-4 py-3">
                  <h1 className="text-base font-semibold">Change Requests</h1>
                </header>
                <div className="min-h-0 overflow-auto p-5">
                  <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-theme-default bg-theme-surface px-3.5 py-3">
                    <div className="relative min-w-40 flex-1">
                      <Search size={ICON_SIZES.sm} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-theme-muted" />
                      <Input value={requestSearch} onChange={(event) => setRequestSearch(event.target.value)} aria-label="Search Change Requests"
                        placeholder="Search Change Requests" className="border border-theme-default bg-theme-base pl-9" />
                    </div>
                    <Select value={requestAuthor} onValueChange={setRequestAuthor} className="w-36 bg-theme-base"
                      options={[{ value: 'all', label: 'All authors' }, { value: fixtureRequest.author, label: fixtureRequest.author }]} />
                    <Select value={requestReview} onValueChange={setRequestReview} className="w-36 bg-theme-base"
                      options={[
                        { value: 'all', label: 'All review states' },
                        { value: 'pending', label: reviewStatusLabel('pending') },
                        { value: 'approved', label: reviewStatusLabel('approved') },
                      ]} />
                    <Select value="updated" disabled className="w-36 bg-theme-base" options={[{ value: 'updated', label: 'Recently updated' }]} />
                    <span title="Refreshing Change Requests requires a connected repository">
                      <Button variant="ghost" size="icon" aria-label="Refresh Change Requests" disabled>
                        <RefreshCw size={ICON_SIZES.sm} aria-hidden="true" />
                      </Button>
                    </span>
                    <span title="Creating a Change Request requires a connected repository">
                      <Button size="sm" disabled>
                        <GitPullRequest size={ICON_SIZES.sm} aria-hidden="true" />
                        Create Change Request
                      </Button>
                    </span>
                  </div>
                  <div className="overflow-auto rounded-lg border border-theme-default bg-theme-base">
                    <Table>
                      <TableHeader className="bg-theme-surface">
                        <TableRow className="hover:bg-theme-surface">
                          <TableHead className="w-[48%]">Change Request</TableHead>
                          <TableHead>Author</TableHead>
                          <TableHead>Review</TableHead>
                          <TableHead colSpan={2}>Updated</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {requestMatchesFilter ? (
                          <TableRow>
                            <TableCell className="min-w-52">
                              <button ref={requestButton} type="button" className="rounded-sm text-left font-semibold hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-theme-primary"
                                onClick={() => openReview(changeRequest)}>
                                {changeRequest.title} <span className="font-normal text-theme-muted">#{fixtureRequest.number}</span>
                              </button>
                              <p className="mt-1 break-words font-mono text-xs text-theme-secondary">{changeRequest.incomingBranch} → {changeRequest.currentBranch}</p>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">{fixtureRequest.author}</TableCell>
                            <TableCell className="whitespace-nowrap">{reviewStatusLabel(fixtureRequest.reviewStatus)}</TableCell>
                            <TableCell className="whitespace-nowrap text-theme-muted"><time dateTime={fixtureRequest.updatedAt}>{fixtureUpdatedDate}</time></TableCell>
                            <TableCell><ChevronRight size={ICON_SIZES.sm} className="text-theme-muted" aria-hidden="true" /></TableCell>
                          </TableRow>
                        ) : (
                          <TableRow>
                            <TableCell colSpan={5} className="py-8 text-center text-theme-muted">No Change Requests match the search and filters.</TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              </>
            ) : (
              <>
                <header className="shrink-0 border-b border-theme-default px-5 py-4">
                  <h1 className="text-sm font-semibold">Mixer Station</h1>
                </header>
                {!dialog && (
                  <section aria-labelledby="fixture-recovery-heading" className="mx-5 mt-3.5 flex flex-wrap items-center gap-3 rounded-md border border-theme-default p-3">
                    <TriangleAlert size={ICON_SIZES.md} className="shrink-0 text-orange-600 dark:text-orange-400" aria-hidden="true" />
                    <div className="min-w-48 flex-1">
                      <h2 id="fixture-recovery-heading" className="text-sm font-semibold">Interrupted merge</h2>
                      <p className="text-sm text-theme-secondary">Resume the merge already in progress.</p>
                    </div>
                    <Button ref={recoveryButton} size="sm" variant="secondary" onClick={() => openReview(recovery)}>
                      Resume merge
                      <ArrowRight size={ICON_SIZES.sm} className="text-orange-600 dark:text-orange-400" aria-hidden="true" />
                    </Button>
                  </section>
                )}
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-theme-secondary">
                  <Files size={ICON_SIZES.lg} aria-hidden="true" />
                  <p>No file selected.</p>
                </div>
              </>
            )}
          </MainPanel>
        </AppShell>
        {dialog}
      </>
    );
  }

  return <ReviewPrototype subject={entry?.subject ?? null} onBack={closeReview} renderShell={renderShell}
    mergeTargets={mergeSubjects.map((subject) => subject.currentBranch)} onMergeTargetChange={selectMergeTarget} />;
}

function ProjectFileGroup({ title, names }: { title: string; names: string[] }): JSX.Element {
  return (
    <div className="mb-5">
      <h4 className="mb-1 text-xs text-theme-secondary">{title}</h4>
      <ul>
        {names.map((name) => {
          const Icon = /.(ACD|L5X)$/.test(name) ? FileCode : FileText;
          return (
            <li key={name} className="flex min-h-9 items-center gap-2">
              <Icon size={ICON_SIZES.sm} aria-hidden="true" />
              {name}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function NoReviewSelected(): JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-6 text-center">
      <div aria-hidden="true" className="mb-2 grid h-[46px] w-[72px] grid-cols-[1fr_2fr] overflow-hidden rounded border-2 border-current text-theme-secondary">
        <div className="border-r-2 border-current bg-theme-muted p-1.5"><div className="h-px w-2 bg-current" /></div>
        <div className="grid place-items-center"><div className="h-3.5 w-6 rounded-sm border border-blue-600 bg-blue-500/10 dark:border-blue-400" /></div>
      </div>
      <p className="text-sm font-semibold">No review selected</p>
      <p className="text-sm text-theme-secondary">Open a review to see changed files.</p>
    </div>
  );
}
