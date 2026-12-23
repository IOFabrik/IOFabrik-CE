import { decodeBytes } from '../shared/base64-bytes';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  indexExplodedPreview,
  type ExplodedPreviewIndex,
  type VerifiedExplodedPreviewSource,
} from 'ladder-visualizer';
import {
  GetWorkingCopyACDPreviewRevision,
  ReadWorkingCopyACDPreview,
  ReadWorkingCopyACDPreviewFile,
  ReadWorkingCopyACDPreviewXMLHeader,
  ReadWorkingCopyACDPreviewXMLMetadata,
  ReadWorkingCopyACDPreviewXMLSchema,
  ReadWorkingCopyACDPreviewXMLDeclaration, ReadWorkingCopyACDPreviewXMLDeclarationSchema, ReadWorkingCopyACDPreviewXMLProperties,
  ReleaseWorkingCopyACDPreview,
} from '../../../../bindings/iofabrik/services/filesystemservice';
import type { ACDComparisonRevision, ACDPreviewFile, ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../bindings/iofabrik/services/models';
import { useRepo } from '../../../context';
import { findOutOfDateACD, getACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { onEvent } from '../../../shared/runtime/events';
import { bindPreviewRead } from '../../../shared/runtime/preview-reads';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import { plcParserOptions } from '../shared/plc-parser-options';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import type { ViewerProps } from '../../registry/viewer-registry';
import { L5XNavigationTree } from '../shared/L5XEntityNavigator';
import PlcModeViewer from '../shared/PlcModeViewer';
import L5XProjectOrganizer from '../shared/L5XProjectOrganizer';
import { getPathFileName } from '../shared/path-utils';
import CodeMirrorTextViewer from '../text/CodeMirrorTextViewer';
import { CapturedRawFiles, OriginalDownload } from '../shared/CapturedRawFiles';
import ACDSelectedRoutine from './ACDSelectedRoutine';
import ACDSelectedContent from './ACDSelectedContent';
import { acdBrowseEntry, acdSelectionSource, acdSelectionTitle, buildACDOrganizer, type ACDBrowseEntry } from './acd-organizer';
import type { ACDContentSelection } from './ACDSelectedContent';
import PlcViewerShell from '../shared/PlcViewerShell';
import { PlcProblemState } from '../shared/PlcProblemState';
import type { CapturedACDSource } from './acd-source';
import { capturedACDSource } from '../diff/captured-acd-source';
import type { ACDRoutineSelection, PlcDisplayMode } from '../../registry/diff-registry';

type PreviewContent = {
  files: ACDPreviewFile[];
  source?: VerifiedExplodedPreviewSource;
  index?: ExplodedPreviewIndex;
  reason?: string;
  recovery?: string;
};

const captureFailures = {
  missing: 'No generated preview was found for this ACD.',
  stale: 'The preview belongs to a different version of this ACD.',
  untrusted: 'The preview has no trusted publisher signature.',
  invalid: 'The preview files do not match the signed manifest.',
  oversized: 'This preview contains too many files or exceeds the size limit. Open the project in Logix Designer.',
  unsafe: 'The preview contains an unsafe path or file.',
  changed: 'The ACD or preview changed while it was being read.',
  unreadable: 'The ACD or preview could not be read.',
  busy: 'Too many ACD previews are open. Close a preview and try again.',
  merged: 'The preview files are not checked against an ACD.',
  '': 'The ACD or preview could not be read.',
} satisfies Record<Exclude<ACDPreviewStatus, ACDPreviewStatus.ACDPreviewVerified>, string>;

const outOfDateReason = 'Out of date: rebuild needed. This ACD does not contain all of the saved project files, for example after a merge without a new ACD.';

const normalizeWindowsPath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

function createSource(project: string, acd: string, snapshot: ACDPreviewSnapshot, signal: AbortSignal): CapturedACDSource {
  return {
    withSignal: selectedSignal => createSource(project, acd, snapshot, AbortSignal.any([signal, selectedSignal])),
    entries: snapshot.files.map(file => ({ path: file.path, sizeBytes: file.size })),
    async readBytes(path, { offset, length }) {
      return decodeBytes(await bindPreviewRead(ReadWorkingCopyACDPreviewFile(project, acd, snapshot.snapshotId, path, offset, length), signal));
    },
    async readXmlHeader(path, maxBytes) {
      return decodeBytes(await bindPreviewRead(ReadWorkingCopyACDPreviewXMLHeader(project, acd, snapshot.snapshotId, path, maxBytes), signal));
    },
    async readXmlMetadata(path, selectedPaths, maxBytes) {
      return decodeBytes(await bindPreviewRead(ReadWorkingCopyACDPreviewXMLMetadata(project, acd, snapshot.snapshotId, path, [...selectedPaths], maxBytes), signal));
    },
    async readXmlDeclaration(path, kind, name, maxBytes) {
      return decodeBytes(await bindPreviewRead(ReadWorkingCopyACDPreviewXMLDeclaration(project, acd, snapshot.snapshotId, path, kind, name, maxBytes), signal));
    },
    async readXmlDeclarationSchema(path, kind, name, maxBytes) {
      return decodeBytes(await bindPreviewRead(ReadWorkingCopyACDPreviewXMLDeclarationSchema(project, acd, snapshot.snapshotId, path, kind, name, maxBytes), signal));
    },
    async readXmlProperties(path, kind, maxBytes) {
      return decodeBytes(await bindPreviewRead(ReadWorkingCopyACDPreviewXMLProperties(project, acd, snapshot.snapshotId, path, kind, maxBytes), signal));
    },
    async readXmlSchema(path, maxBytes) {
      return decodeBytes(await bindPreviewRead(ReadWorkingCopyACDPreviewXMLSchema(project, acd, snapshot.snapshotId, path, maxBytes), signal));
    },
  };
}

const PreviewRawFile = memo(function PreviewRawFile({ file, source }: {
  file: ACDPreviewFile;
  source: VerifiedExplodedPreviewSource;
}) {
  const [result, setResult] = useState<{ bytes: Uint8Array } | { error: true }>();
  useEffect(() => {
    const controller = new AbortController();
    const selectedSource = source.withSignal?.(controller.signal) ?? source;
    void selectedSource.readBytes(file.path, { offset: 0, length: file.size }).then(bytes => {
      if (!controller.signal.aborted) setResult({ bytes });
    }, () => {
      if (!controller.signal.aborted) setResult({ error: true });
    });
    return () => controller.abort();
  }, [file, source]);

  const bytes = result && 'bytes' in result ? result.bytes : undefined;
  const text = useMemo(() => {
    if (!bytes) return;
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    try {
      const decoded = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
      if (!decoded.includes('\0')) return decoded;
    } catch {
      // Keep the original bytes available for files the text viewer cannot decode.
    }
  }, [bytes]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-theme-default bg-viewer-header px-3 py-2">
        <p className="min-w-0 flex-1 break-all text-xs text-theme-primary">{file.path}</p>
        <OriginalDownload path={file.path} bytes={bytes} />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {!result && <LoadingState message="Loading original…" />}
        {result && !bytes && <p role="status" className="p-4 text-sm text-theme-secondary">The original file could not be read. Close and reopen the preview to capture it again.</p>}
        {bytes && (text === undefined
          ? <p className="p-4 text-sm text-theme-secondary">Download this file to inspect its original bytes.</p>
          : <CodeMirrorTextViewer content={text} />)}
      </div>
    </div>
  );
});

const PreviewRaw = memo(function PreviewRaw({ content, path, onSelect, filePath }: {
  content?: PreviewContent; path: string; onSelect: (path: string) => void; filePath: string;
}) {
  const files = useMemo(() => content?.files.map(file => ({ id: file.path,
    path: `${getPathFileName(filePath).replace(/\.acd$/i, '.preview')}/${file.path}` })) ?? [], [content?.files, filePath]);
  const selected = content?.files.find(file => file.path === path) ?? content?.files[0];
  if (!selected || !content?.source) return <p role="status" className="p-4 text-sm text-theme-secondary">
    {content?.files.length ? 'Captured preview files are unavailable. Retry after the project files are available.' : 'No captured preview files to inspect.'}
  </p>;
  return <CapturedRawFiles files={files} selectedId={selected.path} onSelect={onSelect}>
    <PreviewRawFile key={selected.path} file={selected} source={content.source} />
  </CapturedRawFiles>;
});

function PreviewTab({ index, source, entry, showRaw, onOpen, fbdSheetIndex, onFbdSheetIndexChange, onSelectionChange }: {
  index: ExplodedPreviewIndex;
  source: VerifiedExplodedPreviewSource;
  entry: ACDBrowseEntry;
  showRaw: (path?: string) => void;
  onOpen: (selection: ACDContentSelection) => void;
  fbdSheetIndex?: number;
  onFbdSheetIndexChange: (id: string, sheetIndex: number) => void;
  onSelectionChange?: (path?: string) => void;
}) {
  const { selection } = entry;
  const changeSheet = useCallback((sheetIndex: number) => onFbdSheetIndexChange(entry.id, sheetIndex), [entry.id, onFbdSheetIndexChange]);
  return selection.kind === 'routine'
    ? <ACDSelectedRoutine index={index} source={source} selection={selection.entry} showRaw={() => showRaw(acdSelectionSource(index, selection))}
      fbdSheetIndex={fbdSheetIndex} onFbdSheetIndexChange={changeSheet} />
    : <ACDSelectedContent index={index} source={source} selection={selection} showRaw={path => showRaw(path ?? acdSelectionSource(index, selection))} onOpen={onOpen} onSelectionChange={onSelectionChange} />;
}

function CheckingPreview({ showProgress }: { showProgress: boolean }) {
  return <div className="flex h-full"><LoadingState message="Checking preview…" showProgress={showProgress} /></div>;
}

function PreviewPanel({ filePath, revisionKey, content, eligible, canRegenerate, regenerating, generate, rebuild, retry, capturedMode, onDisplayModeChange, routineSelection }: {
  filePath: string;
  revisionKey: string;
  content?: PreviewContent;
  eligible: boolean;
  canRegenerate: boolean;
  regenerating: boolean;
  generate: () => void;
  rebuild?: () => void;
  retry: () => void;
  capturedMode?: PlcDisplayMode;
  onDisplayModeChange?: (mode: PlcDisplayMode) => void;
  routineSelection?: ACDRoutineSelection;
}) {
  // Keep only UI descriptors across revisions. Resolve every entity in the new index.
  const [tabs, setTabs] = useState<{ id: string; title: string; fbdSheetIndex?: number }[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showNavigator, setShowNavigator] = useState(true);
  const organizer = useMemo(() => content?.index ? buildACDOrganizer(content.index) : undefined, [content?.index]);
  const changeSheet = useCallback((id: string, fbdSheetIndex: number) => {
    setTabs(current => current.map(tab => tab.id === id && tab.fbdSheetIndex !== fbdSheetIndex ? { ...tab, fbdSheetIndex } : tab));
  }, []);
  const reportRoutine = routineSelection?.onSelect;
  const open = useCallback((entry: ACDBrowseEntry) => {
    setTabs(current => current.some(tab => tab.id === entry.id) ? current : [...current, { id: entry.id, title: acdSelectionTitle(entry.selection) }]);
    setActiveId(entry.id);
  }, []);
  useEffect(() => {
    const active = activeId ? organizer?.selections.get(activeId) : undefined;
    if (active?.selection.kind === 'routine') reportRoutine?.(active.id);
  }, [activeId, organizer, reportRoutine]);
  const initialized = useRef(false);
  const initialRoutineId = routineSelection?.id;
  useEffect(() => {
    if (capturedMode === undefined || !organizer || initialized.current) return;
    initialized.current = true;
    const restored = initialRoutineId ? organizer.selections.get(initialRoutineId) : undefined;
    const routine = restored ?? [...organizer.selections.values()].find(entry => entry.selection.kind === 'routine');
    if (routine) open(routine);
  }, [capturedMode, initialRoutineId, open, organizer]);
  const onOpen = useCallback((selection: ACDContentSelection) => {
    if (content?.index) open(acdBrowseEntry(content.index, selection));
  }, [content?.index, open]);
  const close = useCallback((id: string) => {
    const position = tabs.findIndex(tab => tab.id === id);
    const remaining = tabs.filter(tab => tab.id !== id);
    setTabs(remaining);
    if (activeId === id) {
      const next = remaining[Math.max(0, position - 1)];
      setActiveId(next?.id ?? null);
    }
  }, [tabs, activeId]);
  const [rawPath, setRawPath] = useState('');
  const [collectionSource, setCollectionSource] = useState<{ index?: ExplodedPreviewIndex; id: string | null; path?: string }>();
  const onCollectionSelectionChange = useCallback((path?: string) => {
    setCollectionSource(path ? { index: content?.index, id: activeId, path } : undefined);
  }, [activeId, content?.index]);
  const showRawForSelection = useCallback((showRaw: () => void, path?: string) => {
    const entry = activeId && organizer?.selections.get(activeId);
    const expanded = collectionSource?.index === content?.index && collectionSource?.id === activeId ? collectionSource?.path : undefined;
    const sourcePath = path ?? expanded ?? (entry && content?.index ? acdSelectionSource(content.index, entry.selection) : undefined);
    if (sourcePath) setRawPath(sourcePath);
    showRaw();
  }, [activeId, collectionSource, content?.index, organizer]);
  const reason = eligible ? content?.reason : captureFailures.unsafe;
  const recoveryActions = (
    <div className="flex flex-wrap justify-center gap-2 pt-2">
      {rebuild && <Button onClick={rebuild} disabled={regenerating}>Rebuild ACD</Button>}
      {canRegenerate && <Button variant={rebuild ? 'secondary' : 'default'} onClick={generate} disabled={regenerating}>Generate Preview</Button>}
      {eligible && <Button variant="secondary" onClick={retry}>Retry</Button>}
    </div>
  );
  const problem = (showRaw?: () => void) => reason && (
    <PlcProblemState title="Cannot open ACD preview"
      onShowRaw={content?.files.length && content.source ? showRaw : undefined} actions={recoveryActions}>
        <p>{reason}</p>
        {content?.recovery && <p>{content.recovery}</p>}
    </PlcProblemState>
  );
  const showLoadingProgress = isPreviewProgressFile(filePath);

  return (
    <PlcModeViewer key={revisionKey} filePath={filePath} showLoadingProgress={showLoadingProgress}
      onViewRaw={showRawForSelection} displayMode={capturedMode} onDisplayModeChange={onDisplayModeChange}
      showHeader={capturedMode === undefined}
      actions={canRegenerate && !reason && (
        <Button size="sm" variant="secondary" onClick={generate} disabled={regenerating}>
          Generate preview
        </Button>
      )}
      pretty={showRaw => {
        if (reason) return problem(() => showRawForSelection(showRaw));
        if (!content?.index || !content.source) return <CheckingPreview showProgress={showLoadingProgress} />;
        const index = content.index, source = content.source;
        const navigator = <L5XProjectOrganizer programs={[]} className="flex-1">
          <L5XNavigationTree tree={organizer?.tree ?? []} selectedId={activeId} onSelect={node => {
            const entry = node.selectionId && organizer?.selections.get(node.selectionId);
            if (entry) open(entry);
          }} />
        </L5XProjectOrganizer>;
        return <PlcViewerShell navigator={navigator} showNavigator={showNavigator} onToggleNavigator={() => setShowNavigator(value => !value)}
          tabs={tabs.map(tab => ({ id: tab.id, title: organizer?.selections.has(tab.id) ? acdSelectionTitle(organizer.selections.get(tab.id)!.selection) : tab.title }))} activeTabId={activeId}
          onTabSelect={id => { const entry = organizer?.selections.get(id); if (entry) open(entry); else setActiveId(id); }} onTabClose={close}>
          {tabs.map(tab => <div key={tab.id} hidden={tab.id !== activeId} className="h-full min-h-0 flex-col overflow-hidden"
            style={{ display: tab.id === activeId ? 'flex' : 'none' }}>
            {organizer?.selections.has(tab.id) ? <PreviewTab index={index} source={source} entry={organizer.selections.get(tab.id)!} onOpen={onOpen}
              onSelectionChange={tab.id === activeId ? onCollectionSelectionChange : undefined}
              fbdSheetIndex={tab.fbdSheetIndex} onFbdSheetIndexChange={changeSheet}
              showRaw={path => showRawForSelection(showRaw, path)} />
              : <p role="status" className="p-4 text-sm text-theme-secondary">This entry is unavailable in the current preview. Select another entry or close this tab.</p>}
          </div>)}
          {!tabs.length && <p className="p-4 text-sm text-theme-secondary">Select an entry in the Project Organizer.</p>}
        </PlcViewerShell>;
      }}
      raw={content || reason ? (
        reason && !content?.files.length ? problem() : (
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            {reason && <div role="status" className="shrink-0 border-b border-theme-default p-3 text-center text-sm text-theme-secondary">
              <p>{reason}</p>
              {recoveryActions}
            </div>}
            <div className="min-h-0 flex-1 overflow-hidden">
              <PreviewRaw content={content} path={rawPath} onSelect={setRawPath} filePath={filePath} />
            </div>
          </div>
        )
      ) : <CheckingPreview showProgress={showLoadingProgress} />}
      footerContent={!!content?.index?.diagnostics.length && (
        <details>
          <summary>Preview notices</summary>
          <ul>{content.index.diagnostics.map((diagnostic, index) =>
            <li key={index}>{diagnostic.path} · {diagnostic.message}</li>)}</ul>
        </details>
      )}
    />
  );
}

/** Browse an immutable ACD result through the same file preview panel. */
export function CapturedACDPreview({ filePath, revision, mode, onDisplayModeChange, routineSelection }: {
  filePath: string;
  revision: ACDComparisonRevision;
  mode: PlcDisplayMode;
  onDisplayModeChange: (mode: PlcDisplayMode) => void;
  routineSelection?: ACDRoutineSelection;
}): JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ revision: ACDComparisonRevision; content: PreviewContent }>();
  useEffect(() => {
    const controller = new AbortController();
    let dispose: (() => void) | undefined;
    setLoaded(undefined);
    void (async () => {
      try {
        const reader = capturedACDSource(revision, controller.signal, 'bytes');
        dispose = reader.dispose;
        const index = await indexExplodedPreview(reader.source, { ...plcParserOptions, signal: controller.signal });
        const files = reader.source.entries.map(file => ({ path: file.path, size: file.sizeBytes }));
        if (!controller.signal.aborted) setLoaded({ revision, content: { files, source: reader.source, index,
          reason: index.available ? undefined : 'A generated preview is unavailable for this result.' } });
      } catch {
        if (!controller.signal.aborted) setLoaded({ revision, content: { files: [], reason: 'The captured result could not be opened.' } });
      }
    })();
    return () => { controller.abort(); dispose?.(); };
  }, [attempt, revision]);
  return <PreviewPanel filePath={filePath} revisionKey={filePath}
    content={loaded?.revision === revision ? loaded.content : undefined} capturedMode={mode} onDisplayModeChange={onDisplayModeChange}
    routineSelection={routineSelection}
    eligible canRegenerate={false} regenerating={false} generate={() => {}} retry={() => setAttempt(current => current + 1)} />;
}

function ACDPreviewViewer({ filePath }: ViewerProps) {
  const { repoPath, ldsdkEnabled, operationInProgress, generatePreview, previewNotification, outOfDateACDs, rebuildACD } = useRepo();
  const acdPath = getACDPreviewSourcePath(filePath, repoPath);
  const outOfDate = findOutOfDateACD(outOfDateACDs, filePath, repoPath);
  const absolutePath = normalizeWindowsPath(filePath);
  const previewPath = absolutePath.replace(/\.acd$/, '.preview');
  const [refresh, setRefresh] = useState(0);
  const requestKey = JSON.stringify([repoPath, filePath, refresh]);
  const [loaded, setLoaded] = useState<{ key: string; content: PreviewContent }>();
  const active = useRef<AbortController>();
  const invalidate = useCallback(() => {
    active.current?.abort();
    setRefresh(version => version + 1);
  }, []);

  const publicationId = (previewNotification?.published || previewNotification?.status === 'success')
    && normalizeWindowsPath(previewNotification.repoPath) === normalizeWindowsPath(repoPath ?? '')
    && normalizeWindowsPath(previewNotification.filePath) === absolutePath
    ? previewNotification.operationId : undefined;
  const lastPublication = useRef(publicationId);
  useEffect(() => {
    if (!publicationId || publicationId === lastPublication.current) return;
    lastPublication.current = publicationId;
    invalidate();
  }, [publicationId, invalidate]);

  useEffect(() => {
    if (!repoPath || !acdPath) return;
    const getRevision = () => GetWorkingCopyACDPreviewRevision(repoPath, acdPath);
    const release = (id: string) => {
      if (id) void ReleaseWorkingCopyACDPreview(repoPath, acdPath, id).catch(() => {});
    };
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const save = (content: PreviewContent) => {
      if (!signal.aborted) setLoaded({ key: requestKey, content });
    };

    let snapshotId = '';
    let baseline: string | undefined;
    let timer: number;
    async function poll() {
      try {
        const before = baseline;
        const observed = await bindPreviewRead(getRevision(), signal);
        if (!signal.aborted && before === baseline) {
          if (baseline !== undefined && observed !== baseline) invalidate();
          else baseline = observed;
        }
      } catch {
        // A later poll or an explicit Retry can recover the connection.
      } finally {
        if (!signal.aborted) timer = window.setTimeout(poll, 2000);
      }
    }

    const unsubscribe = onEvent('files-changed', ({ data }: { data?: { path?: string; eventType?: string } }) => {
      if (!data?.path) return;
      const changed = normalizeWindowsPath(data.path);
      if (changed === absolutePath || changed === previewPath || changed.startsWith(previewPath + '/')
        || ((data.eventType === 'rename' || data.eventType === 'remove') && absolutePath.startsWith(changed + '/'))) {
        invalidate();
      }
    });

    const load = async () => {
      const project = repoPath;
      const acd = acdPath;
      try {
        // Let the capture return its handle even if the viewer closes first.
        const snapshot = await ReadWorkingCopyACDPreview(project, acd);
        if (signal.aborted) {
          release(snapshot.snapshotId);
          return;
        }
        snapshotId = snapshot.snapshotId;
        baseline = snapshot.revision || baseline;
        const files = snapshot.files;
        const source = snapshotId ? createSource(project, acd, snapshot, signal) : undefined;
        if (snapshot.status !== 'verified' || !source) {
          const recovery = snapshot.status === 'changed' || snapshot.status === 'unreadable'
            ? 'Check that the project files are accessible, then try again.'
            : snapshot.status === 'oversized' || snapshot.status === 'unsafe'
              ? 'Use Open in Default App to inspect the ACD.'
              : undefined;
          save({ files, source, reason: snapshot.status === 'verified' ? captureFailures.unreadable : captureFailures[snapshot.status], recovery });
          return;
        }
        try {
          const index = await indexExplodedPreview(source, { ...plcParserOptions, signal });
          save({ files, source, index,
            reason: index.available ? undefined : 'This preview uses an unsupported layout.' });
        } catch {
          save({ files, source, reason: 'The preview metadata could not be read.' });
        }
      } catch {
        save({ files: [], reason: captureFailures.unreadable });
      }
    };

    void load();
    timer = window.setTimeout(poll, 2000);
    return () => {
      unsubscribe();
      controller.abort();
      window.clearTimeout(timer);
      release(snapshotId);
    };
  }, [repoPath, acdPath, requestKey, absolutePath, previewPath, invalidate]);

  const content = loaded?.key === requestKey ? loaded.content : undefined;
  return <PreviewPanel key={JSON.stringify([repoPath, filePath])} filePath={filePath} revisionKey={requestKey}
    content={outOfDate && content?.reason === captureFailures.invalid ? { ...content, reason: outOfDateReason, recovery: undefined } : content}
    eligible={!!acdPath} canRegenerate={!!(ldsdkEnabled && acdPath)}
    regenerating={operationInProgress || previewNotification?.status === 'running'}
    generate={() => void generatePreview(filePath)} rebuild={outOfDate && (() => rebuildACD(outOfDate.project))} retry={invalidate} />;
}

export default memo(ACDPreviewViewer);
