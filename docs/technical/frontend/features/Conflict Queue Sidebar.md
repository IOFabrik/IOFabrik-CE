# Conflict queue sidebar

`features/conflict/` contains the persistent sidebar list of files that need a
conflict decision.

Whenever a merge, pull, rebase, cherry-pick or revert leaves files unmerged, the
Explorer sidebar shows a **Conflicts (N)** section between the primary panel and
the Timeline. The section stays hidden when there are no conflicts.

The backend [ConflictQueueService](../../backend/services/ConflictQueueService.md) owns the queue state. It sends a
full snapshot on the `conflictQueue:changed` event. The frontend replaces its
snapshot instead of applying individual changes.

## Files

| File | Role |
| --- | --- |
| `context/ConflictQueueContext.tsx` | Mirrors the backend snapshot; owns repository binding and refresh |
| `components/sidebar/ConflictQueueSection.tsx` | The sidebar section: header, error row, list |
| `components/sidebar/ConflictQueueRow.tsx` | A file row with its filename and tooltip |
| `lib/conflict-queue-presentation.ts` | Maps backend enums to user-facing wording |

## Provider

`ConflictQueueProvider` wraps `AppLayout` inside `IntegrationSessionProvider`,
`LayoutProvider`, and `RepoProvider`.

- Calls `SetRepository(repoPath)` when a repository opens and `ClearRepository()`
  when none is open.
- Applies a snapshot only when its `generation` is newer than the one held, so
  it drops late or duplicate events without tracking their origin.
- Ignores snapshots whose `repoPath` is not the repository being shown.
- Reads as empty when no provider is mounted, so a view can render an empty queue
  without a provider.

### Refresh after resolution

The conflict resolution workflow being deprecated stages resolutions without
publishing a repository mutation, so the backend does not invalidate the
queue. The provider therefore rescans whenever RepoContext's legacy
`conflictedFiles` list changes. Remove this compatibility refresh when the
replacement workflow publishes repository mutations.

## Presentation rules

- Rows show the filename. The tooltip and accessible name explain what happened,
  describe any limitation, and include the full path.
- Files the app cannot open, such as images, binaries, submodules, symlinks,
  oversized files, or non-UTF-8 files, stay listed and clickable with reduced
  emphasis. Clicking them opens the whole-file choice.
- Use the plain-language labels in
  [User-facing terminology](../../../product/User-Facing%20Terminology.md).
- A failed scan shows an inline warning and keeps the last good list.

## Click behaviour

Clicking a row opens the combine-changes modal, which currently resolves
conflicts. Change `ExplorerView.handleOpenConflict` when replacing it with the
planned standalone resolver.

Related: [ConflictQueueService](../../backend/services/ConflictQueueService.md) | [Explorer Feature](Explorer%20Feature.md) | [Context Providers](../Context%20Providers.md)
