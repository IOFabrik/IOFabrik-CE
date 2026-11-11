import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { openExplodedPreview, type ExplodedPreviewRevision, type NormalizedRoutine } from 'ladder-visualizer';
import {
  GetWorkingCopyACDPreviewRevision,
  ReadWorkingCopyACDPreview,
} from '../../../../bindings/iofabrik/services/filesystemservice';
import type { ACDPreviewFile, ACDPreviewStatus } from '../../../../bindings/iofabrik/services/models';
import { useRepo } from '../../../context';
import { getACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { onEvent } from '../../../shared/runtime/events';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import type { ViewerProps } from '../../registry/viewer-registry';
import L5XDocumentStatus from '../shared/L5XDocumentStatus';
import L5XModeViewer from '../shared/L5XModeViewer';
import { toL5XDocumentResult, type L5XDocumentResult } from '../shared/l5x-document';
import { getPathFileName } from '../shared/path-utils';
import CodeMirrorTextViewer from '../text/CodeMirrorTextViewer';
import { L5XDocumentViewer } from './L5XViewer';

type PreviewFiles = ACDPreviewFile[];
type PreviewContent = {
  files: PreviewFiles;
  reason?: string;
  recovery?: string;
  document?: L5XDocumentResult;
  revision?: ExplodedPreviewRevision;
};

const captureFailures = {
  missing: 'No generated preview was found for this ACD.',
  stale: 'The preview belongs to a different version of this ACD.',
  untrusted: 'The preview has no trusted publisher signature.',
  invalid: 'The preview files do not match the signed manifest.',
  oversized: 'The preview exceeds the limit of 2,048 files or 10 MiB.',
  unsafe: 'The preview contains an unsafe path or file.',
  changed: 'The ACD or preview changed while it was being read.',
  unreadable: 'The ACD or preview could not be read.',
  '': 'The ACD or preview could not be read.',
} satisfies Record<Exclude<ACDPreviewStatus, ACDPreviewStatus.ACDPreviewVerified>, string>;

const normalizeWindowsPath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

function decodeBytes(base64: string) {
  return Uint8Array.from(atob(base64), byte => byte.charCodeAt(0));
}

async function parsePreview(files: PreviewFiles, signal: AbortSignal): Promise<PreviewContent> {
  if (!globalThis.crypto?.subtle) {
    return {
      files,
      reason: 'This app window cannot check the preview file hashes.',
      recovery: 'Use Open in Default App to inspect the ACD.',
    };
  }
  const byPath = new Map(files.map(file => [file.path, file.dataBase64]));
  try {
    const revision = await openExplodedPreview({
      entries: files.map(file => ({ path: file.path, sizeBytes: file.size })),
      async readBytes(path) {
        const base64 = byPath.get(path);
        if (base64 === undefined) throw new Error('Missing snapshot file');
        return decodeBytes(base64);
      },
    }, { signal });
    const document = toL5XDocumentResult(revision.parseResult);
    if (!revision.layout.available) return { files, document, reason: 'This preview uses an unsupported layout.' };
    if (document.status === 'failed' || !document.controller) {
      return { files, document, reason: 'The preview could not be read as a controller project.' };
    }
    return { files, document, revision };
  } catch {
    return { files, reason: 'The preview could not be read as a controller project.' };
  }
}

function getRoutineSource(revision: ExplodedPreviewRevision, routine: NormalizedRoutine): string | undefined {
  const resource = revision.parseResult.data?.resources.find(item => item.kind === 'routine' && item.data === routine);
  if (!resource) return;
  for (let index = 0; index < (routine.stContent?.length ?? 0); index++) {
    const origin = revision.resolveSource({ resourceId: resource.id, field: 'stContent.' + index + '.text' })
      .find(location => location.kind === 'structured-text');
    if (origin) return origin.filePath;
  }
  return revision.resolveSource(resource.sourcePath)[0]?.filePath;
}

function PreviewRaw({ files, path, onSelect }: { files: PreviewFiles; path: string; onSelect: (path: string) => void }) {
  const selectId = useId();
  const selected = files.find(file => file.path === path) ?? files[0];
  const bytes = useMemo(() => selected && decodeBytes(selected.dataBase64), [selected]);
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

  function downloadOriginal() {
    if (!selected || !bytes) return;
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = getPathFileName(selected.path);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  if (!selected || !bytes) return <p className="p-4 text-sm text-theme-secondary">No captured preview files to inspect.</p>;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-theme-default bg-viewer-header px-3 py-2">
        <label htmlFor={selectId} className="shrink-0 text-xs text-theme-secondary">Preview file</label>
        <select id={selectId} value={selected.path} onChange={event => onSelect(event.target.value)}
          className="min-w-0 flex-1 rounded border border-theme-default bg-theme-surface px-2 py-1 text-sm text-theme-primary">
          {files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
        </select>
        <Button size="sm" variant="secondary" className="shrink-0" onClick={downloadOriginal}>Download original</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {text === undefined
          ? <p className="p-4 text-sm text-theme-secondary">Download this file to inspect its original bytes.</p>
          : <CodeMirrorTextViewer content={text} />}
      </div>
    </div>
  );
}

function ACDPreviewViewer({ filePath }: ViewerProps) {
  const { repoPath, ldsdkEnabled, operationInProgress, generatePreview, previewNotification } = useRepo();
  const acdPath = getACDPreviewSourcePath(filePath, repoPath);
  const absolutePath = normalizeWindowsPath(filePath);
  const previewPath = absolutePath.replace(/\.acd$/, '.preview');
  const [refresh, setRefresh] = useState(0);
  const requestKey = JSON.stringify([repoPath, filePath, refresh]);
  const [loaded, setLoaded] = useState<{ key: string; content: PreviewContent }>();
  const [rawPath, setRawPath] = useState('');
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
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const save = (content: PreviewContent) => {
      if (!signal.aborted) setLoaded({ key: requestKey, content });
    };

    // Metadata polling covers nested files and Windows directory replacements
    // without keeping directory handles open or rehashing the ACD on every poll.
    let baseline: string | undefined;
    let timer: number;
    async function poll() {
      try {
        const before = baseline;
        const observed = await getRevision().cancelOn(signal);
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
      try {
        const snapshot = await ReadWorkingCopyACDPreview(repoPath, acdPath).cancelOn(signal);
        if (signal.aborted) return;
        baseline = snapshot.revision || baseline;
        const files = snapshot.files ?? [];
        if (snapshot.status !== 'verified') {
          const recovery = snapshot.status === 'changed' || snapshot.status === 'unreadable'
            ? 'Check that the project files are accessible, then try again.'
            : snapshot.status === 'oversized' || snapshot.status === 'unsafe'
              ? 'Use Open in Default App to inspect the ACD.'
              : undefined;
          save({ files, reason: captureFailures[snapshot.status] ?? captureFailures.unreadable, recovery });
          return;
        }
        save(await parsePreview(files, signal));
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
    };
  }, [repoPath, acdPath, requestKey, absolutePath, previewPath, invalidate]);

  const content = loaded?.key === requestKey ? loaded.content : undefined;
  const reason = acdPath ? content?.reason : captureFailures.unsafe;

  return (
    <L5XModeViewer key={filePath} filePath={filePath}
      actions={ldsdkEnabled && acdPath && (
        <Button size="sm" variant="secondary" onClick={() => void generatePreview(filePath)}
          disabled={operationInProgress || previewNotification?.status === 'running'}>Generate preview</Button>
      )}
      notice={reason && (
        <div role="status" className="shrink-0 space-y-1 border-b border-theme-default p-3 text-sm text-theme-secondary">
          <p className="font-medium text-theme-primary">Cannot open ACD preview</p>
          <p>{reason}</p>
          {!!content?.files.length && <p>Use Raw to inspect the captured files.</p>}
          <p>{acdPath
            ? content?.recovery ?? 'Generate a fresh preview where the SDK is available, then try again.'
            : 'Select an eligible ACD in this project.'}</p>
          {acdPath && <Button size="sm" variant="secondary" onClick={invalidate}>Retry</Button>}
        </div>
      )}
      pretty={(showRaw, _, showPretty) => {
        if (reason) return null;
        if (!content?.document || !content.revision) {
          return <div className="flex h-full"><LoadingState message="Checking ACD preview…" /></div>;
        }
        const revision = content.revision;
        return <L5XDocumentViewer filePath={filePath} documentResult={content.document} onShowRaw={showRaw}
          onShowPretty={showPretty} renderRoutineSource={routine => {
            const path = getRoutineSource(revision, routine);
            return path && <Button size="sm" variant="ghost" onClick={() => {
              setRawPath(path);
              showRaw();
            }}>View original</Button>;
          }} />;
      }}
      raw={content || reason
        ? <PreviewRaw files={content?.files ?? []} path={rawPath} onSelect={setRawPath} />
        : <div className="flex h-full"><LoadingState message="Checking ACD preview…" /></div>}
      footerContent={content?.document && (
        <>
          {content.document.status === 'partial' && <p>This preview shows part of the project. Some items may be unavailable.</p>}
          <L5XDocumentStatus result={content.document} label="ACD preview" />
        </>
      )}
    />
  );
}

export default memo(ACDPreviewViewer);
