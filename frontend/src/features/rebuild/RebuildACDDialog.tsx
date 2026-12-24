import { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { BuildACD, OpenBuiltACD } from '../../../bindings/iofabrik/services/previewgenerationservice';
import type { ACDBuild, ACDRebuild, ACDRebuildPlan } from '../../../bindings/iofabrik/services/models';
import { useRepo } from '../../context';
import { ICON_SIZES } from '../../shared/constants';
import { onEvent } from '../../shared/runtime/events';
import { isWindowsDesktop } from '../../shared/runtime/window';
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Badge, Button,
} from '../../shared/ui';

const fileName = (path: string): string => path.split('/').pop() || path;
const contentName = (path: string): string => path.replace(/^RSLogix5000Content\//, '');
const uncheckedNames: Record<string, string> = {
  safetyLock: 'Safety lock and safety signature',
  missingFiles: 'Missing files. The Git history does not record both merged versions, so IOFabrik cannot prove that no file is missing.',
  deletedNames: 'Names of deleted items. The search for them in the merged files did not finish.',
  newerACD: 'Changes in the current ACD. It was saved after its last preview, so the new ACD does not contain its latest changes. You can still find the current ACD in History.',
};

type Stage =
  | { name: 'offer' }
  | { name: 'building'; message: string }
  | { name: 'built'; unchecked: readonly string[]; opened: boolean; openError?: string }
  | { name: 'failed'; message: string; differences: readonly string[] };

interface RebuildACDDialogProps {
  repoPath: string;
  plan: ACDRebuildPlan;
  /** Explains why the project needs a new ACD. */
  reason: string;
  /** Lets the engineer continue without a new ACD. */
  skip?: { label: string; note: (project: ACDRebuild) => string };
  closeLabel: string;
  saving: boolean;
  blockedReason?: string;
  error?: string;
  /** Receives the projects that the engineer confirmed, after the last decision. */
  onSave: (verified: string[]) => void;
  onClose: () => void;
}

/** Builds one ACD at a time and asks the engineer to verify each one in Studio 5000. */
export function RebuildACDDialog({
  repoPath, plan, reason, skip, closeLabel, saving, blockedReason, error, onSave, onClose,
}: RebuildACDDialogProps): JSX.Element {
  const { ldsdkEnabled } = useRepo();
  const id = useId();
  const [index, setIndex] = useState(0);
  const [verified, setVerified] = useState<readonly string[]>([]);
  const [stage, setStage] = useState<Stage>({ name: 'offer' });
  const operation = useRef<string>();
  useEffect(() => () => { operation.current = undefined; }, []);

  const project = plan.projects[index];
  const name = fileName(project.project);
  const last = index === plan.projects.length - 1;
  const unavailable = project.blocked
    || (isWindowsDesktop() && ldsdkEnabled ? undefined : 'Rebuilding an ACD requires Windows with Logix Designer SDK.');

  const build = async (): Promise<void> => {
    const operationId = crypto.randomUUID();
    operation.current = operationId;
    setStage({ name: 'building', message: 'Checking the project and preview tools…' });
    const unsubscribe = onEvent('preview-progress', ({ data }: { data: { operationId: string; message?: string } }) => {
      const { message } = data;
      if (data.operationId === operationId && operation.current === operationId && message) setStage({ name: 'building', message });
    });
    let result: Pick<ACDBuild, 'success' | 'error' | 'differences' | 'unchecked'>;
    try {
      result = await BuildACD(repoPath, plan.tree, project.project, operationId);
    } catch {
      result = { success: false, error: 'The rebuild did not finish. Select Rebuild ACD to try again.', differences: [], unchecked: [] };
    } finally {
      unsubscribe();
    }
    if (operation.current !== operationId) return;
    setStage(result.success ? { name: 'built', unchecked: [...project.unchecked, ...result.unchecked ?? []], opened: false }
      : { name: 'failed', message: result.error || 'The ACD could not be rebuilt.', differences: result.differences ?? [] });
  };

  const open = async (): Promise<void> => {
    const result = await OpenBuiltACD(repoPath, plan.tree, project.project)
      .catch(() => ({ success: false, error: 'The copy could not be opened. Try again.' }));
    setStage(current => current.name !== 'built' ? current
      : { ...current, opened: current.opened || result.success, openError: result.success ? undefined : result.error });
  };

  const decide = (confirmed: boolean): void => {
    const next = confirmed ? [...verified, project.project] : [...verified];
    if (last) {
      onSave(next);
      return;
    }
    setVerified(next);
    setIndex(index + 1);
    setStage({ name: 'offer' });
  };

  const building = stage.name === 'building';
  // A build cannot be cancelled, so closing would only hide it.
  const busy = building || saving;
  const title = {
    offer: `Rebuild ${name}?`, building: `Rebuilding ${name}`, built: `Verify ${name} in Studio 5000`, failed: `${name} was not rebuilt`,
  }[stage.name];
  const description = {
    offer: reason,
    building: 'Logix Designer SDK builds the ACD and then reads it again. This can take several minutes. Nothing is saved yet.',
    built: 'Open the copy in Studio 5000 and run Verify. IOFabrik saves the ACD that it built. Changes that you save in the copy are not added.',
    failed: stage.name === 'failed' ? stage.message : '',
  }[stage.name];

  return <AlertDialog open closeOnEscape={!busy} onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <AlertDialogContent size="lg" aria-labelledby={id} aria-describedby={id + '-description'}
      className="flex max-h-[calc(100dvh-2rem)] flex-col text-theme-primary">
      <AlertDialogHeader className="shrink-0">
        {plan.projects.length > 1 && <p className="text-xs text-theme-muted">Project {index + 1} of {plan.projects.length}</p>}
        <AlertDialogTitle id={id} className="break-words">{title}</AlertDialogTitle>
        <AlertDialogDescription id={id + '-description'}>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <div className="flex min-h-0 flex-col gap-3 overflow-auto px-6 pb-4 text-sm text-theme-secondary">
        {stage.name === 'offer' && <>
          {unavailable && <p role="status">{unavailable}</p>}
          {!project.inGit && !unavailable && <p>
            Git does not track this ACD, so IOFabrik leaves it unchanged. The new ACD is saved beside it as {name.replace(/\.[^.]+$/, '')}-rebuilt.ACD.
          </p>}
          {skip && <p>{skip.note(project)}</p>}
        </>}
        {stage.name === 'building' && <p role="status" className="flex items-center gap-2">
          <Loader2 size={ICON_SIZES.sm} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" /> {stage.message}
        </p>}
        {stage.name === 'built' && <>
          <div className="flex items-start gap-2">
            {stage.unchecked.length > 0 ? <Badge variant="warning" className="shrink-0">Not fully verified</Badge>
              : <Badge variant="success" className="shrink-0">Verified</Badge>}
            <p>{stage.unchecked.length > 0 ? 'IOFabrik found no differences, but it could not check these items. Check them in Studio 5000.'
              : 'IOFabrik compared the new ACD with the merged files and found no differences.'}</p>
          </div>
          {stage.unchecked.length > 0 && <ul className="list-disc pl-5">
            {stage.unchecked.map(item => <li key={item} className="break-words">{uncheckedNames[item] ?? contentName(item)}</li>)}
          </ul>}
          {stage.openError && <p role="alert" className="text-theme-error">{stage.openError}</p>}
        </>}
        {stage.name === 'failed' && stage.differences.length > 0 && <div>
          <p className="font-medium text-theme-primary">Files that differ</p>
          <ul className="mt-1 list-disc pl-5">
            {stage.differences.map(item => <li key={item} className="break-words">{contentName(item)}</li>)}
          </ul>
        </div>}
        {project.mentions.length > 0 && <div>
          <p className="font-medium text-theme-primary">Deleted items that the merged files still mention</p>
          <p>A name can match by coincidence. Check these items before you save.</p>
          <ul className="mt-1 list-disc pl-5">
            {project.mentions.map(item => <li key={item.name} className="break-words">
              {item.name} in {item.files.map(contentName).join(', ')}
            </li>)}
          </ul>
        </div>}
        {blockedReason && !saving && <p role="status">{blockedReason}</p>}
        {error && <p role="alert" className="text-theme-error">{error}</p>}
      </div>
      <AlertDialogFooter className="shrink-0 flex-wrap">
        <Button variant="secondary" disabled={busy} onClick={onClose}>{closeLabel}</Button>
        {skip && !building && <Button variant={unavailable ? 'default' : 'secondary'} disabled={saving || Boolean(blockedReason)}
          onClick={() => decide(false)}>{skip.label}</Button>}
        {(stage.name === 'offer' || stage.name === 'failed') && !unavailable &&
          <Button disabled={saving || Boolean(blockedReason)} onClick={() => void build()}>Rebuild ACD</Button>}
        {stage.name === 'built' && <>
          <Button variant={stage.opened ? 'secondary' : 'default'} disabled={saving} onClick={() => void open()}>
            <ExternalLink size={ICON_SIZES.sm} aria-hidden="true" /> Open copy in Studio 5000
          </Button>
          <Button disabled={!stage.opened || Boolean(blockedReason)} loading={saving} onClick={() => decide(true)}>Yes, I verified it</Button>
        </>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
