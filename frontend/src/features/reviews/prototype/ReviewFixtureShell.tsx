import { useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, GitBranch, Moon, Sun } from 'lucide-react';
import { useLayout } from '../../../context';
import { ICON_SIZES, VIEWS, type ViewType } from '../../../shared/constants';
import { Button, Switch, Table, TableBody } from '../../../shared/ui';
import { RecoveryNotice } from '../../../shared/ui/RecoveryBanner';
import { ActivityBarNavigation } from '../../../widgets/layout/ActivityBar';
import { AppShell } from '../../../widgets/layout/AppLayout';
import { MainPanel } from '../../../widgets/layout/MainArea';
import { SidebarPanel } from '../../../widgets/layout/Sidebar';
import { SyncAction, TopBarFrame } from '../../../widgets/layout/TopBar';
import { windowControlProps } from '../../../widgets/layout/WindowControls';
import ExplorerStatusPanel from '../../explorer/components/ExplorerStatusPanel';
import TargetBranchDrawer from '../../merge/components/modal/TargetBranchDrawer';
import { ChangeRequestRow, ChangeRequestTableHeader } from '../pages/ReviewsPage';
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
const branchOptions = [
  { name: branch, isCurrent: true },
  ...mergeSubjects.map((subject) => ({ name: subject.currentBranch, isCurrent: false })),
];
const fixtureRequest = {
  number: 315,
  title: changeRequest.title,
  url: changeRequest.requestUrl ?? '',
  state: 'OPEN',
  isDraft: false,
  author: { login: 'automation-team' },
  headRefName: changeRequest.incomingBranch,
  headRefOid: '',
  baseRefName: changeRequest.currentBranch,
  baseRefOid: '',
  reviewDecision: 'REVIEW_REQUIRED',
  mergeStateStatus: 'DIRTY',
  isCrossRepository: false,
  createdAt: '2026-12-04T10:00:00Z',
  updatedAt: '2026-12-04T10:00:00Z',
  reviewers: [],
};

export default function ReviewFixtureShell(): JSX.Element {
  const { activeView, setActiveView, setSidebarCollapsed, theme, setTheme, developerModeEnabled, setDeveloperModeEnabled } = useLayout();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [choosingTarget, setChoosingTarget] = useState(false);
  const [mergeTarget, setMergeTarget] = useState(mergeSubjects[0]!.currentBranch);
  const selectedMerge = mergeSubjects.find(subject => subject.currentBranch === mergeTarget);
  const mergeLauncher = useRef<HTMLDivElement>(null);
  const mergeButton = useRef<HTMLButtonElement>(null);
  const requestButton = useRef<HTMLButtonElement>(null);
  const syncButton = useRef<HTMLButtonElement>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const isDark = theme === 'dark'
    || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const showingRequests = activeView === VIEWS.REVIEWS && !entry;

  function openReview(subject: ReviewSubject): void {
    setEntry({ subject, returnView: entry?.returnView ?? activeView });
    setActiveView(VIEWS.REVIEWS);
    setSidebarCollapsed(false);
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

  function returnHome(): void {
    setChoosingTarget(false);
    requestAnimationFrame(() => mergeLauncher.current?.querySelector('button')?.focus());
  }

  function renderShell({ sidebar, main }: { sidebar: ReactNode; main: ReactNode }): JSX.Element {
    const inReviews = Boolean(entry) || showingRequests;
    return (
      <AppShell
        topBar={(
          <TopBarFrame>
            <div {...windowControlProps} className="flex items-center gap-2 text-theme-secondary">
              <span>Repository:</span>
              <span className="font-medium text-theme-primary">Mixer Station</span>
              <span className="ml-1">Branch:</span>
              <span className="flex items-center gap-1 font-medium text-theme-primary">
                <GitBranch size={ICON_SIZES.sm} aria-hidden="true" />
                {branch}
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
                syncing={false}
                disabled={false}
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
          </TopBarFrame>
        )}
        notices={(
          <RecoveryNotice
            stuckType="merge"
            message="An interrupted merge is available to review in this fixture."
            onResolve={() => openReview(recovery)}
            resolveRef={recoveryButton}
          />
        )}
        activityBar={<ActivityBarNavigation isGitRepo views={taskViews} onNavigate={() => setEntry(null)} />}
        sidebar={(
          <SidebarPanel title={inReviews ? 'Reviews' : 'Home'} keepMounted={inReviews} childScroll={Boolean(entry)}>
            {sidebar ?? (showingRequests ? <NoReviewSelected /> : (
              <div ref={mergeLauncher}>
                <ExplorerStatusPanel
                  status="ready"
                  branchName={branch}
                  sharedUpdateStatus="ready"
                  onOpenCombineChanges={() => {
                    setChoosingTarget(true);
                    requestAnimationFrame(() => mergeButton.current?.focus());
                  }}
                />
              </div>
            ))}
          </SidebarPanel>
        )}
      >
        <MainPanel>
          {main ?? (showingRequests ? (
            <section className="min-h-0 overflow-auto p-5" aria-labelledby="fixture-request-list">
              <h1 className="mb-4 text-lg font-semibold" id="fixture-request-list">Change Requests</h1>
              <div className="overflow-auto rounded-lg border border-theme-default bg-theme-surface px-6 pb-6">
                <Table className="bg-theme-surface">
                  <ChangeRequestTableHeader />
                  <TableBody>
                    <ChangeRequestRow request={fixtureRequest} buttonRef={requestButton} onSelect={() => openReview(changeRequest)} />
                  </TableBody>
                </Table>
              </div>
            </section>
          ) : choosingTarget ? (
            <section className="max-w-xl space-y-4 p-5" aria-labelledby="fixture-merge-heading">
              <Button variant="ghost" size="sm" onClick={returnHome}>
                <ArrowLeft size={ICON_SIZES.sm} />
                Back to Home
              </Button>
              <h1 className="text-lg font-semibold" id="fixture-merge-heading">Choose where to merge</h1>
              <p className="text-sm text-theme-secondary">Bring changes from <strong>{branch}</strong> into another branch.</p>
              <TargetBranchDrawer variant="panel" options={branchOptions} selectedBranch={mergeTarget} onSelect={setMergeTarget} />
              <Button ref={mergeButton} disabled={!selectedMerge} onClick={() => selectedMerge && openReview(selectedMerge)}>Review files</Button>
            </section>
          ) : (
            <section className="space-y-2 p-5" aria-labelledby="fixture-project-heading">
              <h1 className="text-lg font-semibold" id="fixture-project-heading">Mixer Station</h1>
              <p className="text-sm text-theme-secondary">Review offline sample changes from Merge, Change Requests, Sync, or an interrupted merge.</p>
            </section>
          ))}
        </MainPanel>
      </AppShell>
    );
  }

  return <ReviewPrototype subject={entry?.subject ?? null} onBack={closeReview} renderShell={renderShell} />;
}

function NoReviewSelected(): JSX.Element {
  return (
    <div className="flex flex-col items-center gap-3 p-6 text-center">
      <div aria-hidden="true" className="grid h-8 w-12 grid-cols-[1fr_2fr] gap-1 rounded border border-theme-default p-1">
        <div className="rounded-sm bg-theme-muted" />
        <div className="rounded-sm bg-blue-500/25" />
      </div>
      <p className="text-sm font-medium">No review selected</p>
      <p className="text-sm text-theme-muted">Open a Change Request to see changed files.</p>
    </div>
  );
}
