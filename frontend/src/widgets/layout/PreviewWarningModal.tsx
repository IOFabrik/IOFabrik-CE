import { useRepo } from '../../context';
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button,
} from '../../shared/ui';

const LISTED_FILES = 10;

/** Explains what Generate preview would replace when the ACD is out of date. */
export function PreviewWarningModal(): JSX.Element | null {
  const { previewWarning } = useRepo();
  if (!previewWarning) return null;
  const { acd, answer } = previewWarning;
  const count = acd.files.length === 1 ? '1 saved project file' : `${acd.files.length} saved project files`;

  return <AlertDialog open onOpenChange={open => { if (!open) answer(false); }}>
    <AlertDialogContent size="lg" aria-labelledby="preview-warning" aria-describedby="preview-warning-description" className="text-theme-primary">
      <AlertDialogHeader>
        <AlertDialogTitle id="preview-warning">Replace project files with older content?</AlertDialogTitle>
        <AlertDialogDescription id="preview-warning-description">
          {acd.project.split('/').pop()} is out of date and does not match {count}. This happens after a merge without a new ACD.
          A new preview replaces the merged content of these files with the content of the ACD.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ul className="max-h-48 list-disc overflow-auto px-6 pb-4 pl-11 text-sm text-theme-secondary">
        {acd.files.slice(0, LISTED_FILES).map(file => <li key={file} className="break-words">{file.replace(/^RSLogix5000Content\//, '')}</li>)}
        {acd.files.length > LISTED_FILES && <li>{acd.files.length - LISTED_FILES} more</li>}
      </ul>
      <AlertDialogFooter>
        <Button variant="secondary" onClick={() => answer(false)}>Cancel</Button>
        <Button variant="destructive" onClick={() => answer(true)}>Generate preview</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
