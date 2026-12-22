import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { UserProfile } from '../../../../bindings/iofabrik/services/models';
import { GetUserProfile } from '../../../../bindings/iofabrik/services/settingsservice';
import { useRepo } from '../../../context';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Dialog, DialogContent,
  DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label,
} from '../../../shared/ui';

export default function GitIdentityDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const { saveGitIdentity } = useRepo();
  const nameInput = useRef<HTMLInputElement>(null);
  const [original, setOriginal] = useState<UserProfile | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(true);
  const keepEditing = useCallback(() => setEditing(true), []);
  // After a partial write, even the original values may need to be saved again.
  const dirty = original !== null && (error !== '' || name.trim() !== original.name || email.trim() !== original.email);
  const canSave = dirty && name.trim() !== '' && email.trim() !== '' && !saving;

  useEffect(() => {
    if (original || error) return;
    let active = true;
    void GetUserProfile('').then((profile) => {
      if (!active) return;
      setOriginal(profile);
      setName(profile.name);
      setEmail(profile.email);
    }).catch(() => {
      if (active) setError('Could not load your Git identity. Try again.');
    });
    return () => { active = false; };
  }, [original, error]);

  // The dialog sets its initial focus before the fields have loaded.
  useEffect(() => {
    if (original) nameInput.current?.focus();
  }, [original]);

  useEffect(() => {
    if (!editing && !dirty) onClose();
  }, [editing, dirty, onClose]);

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      const result = await saveGitIdentity('', { name: name.trim(), email: email.trim() });
      if (result.success) {
        onClose();
        return;
      }
    } catch {
      // Bridge failures and unsuccessful writes both leave the draft available for retry.
    }
    setSaving(false);
    setError('Could not save your Git identity. Your name may have changed. Check both fields and try again.');
  }

  if (!editing && dirty) {
    return (
      <AlertDialog open onOpenChange={keepEditing}>
        <AlertDialogContent size="sm" aria-labelledby="discard-identity" aria-describedby="discard-identity-impact">
          <AlertDialogHeader>
            <AlertDialogTitle id="discard-identity">Discard identity edits?</AlertDialogTitle>
            <AlertDialogDescription id="discard-identity-impact">
              {error ? 'Closing discards unsaved edits. Any changes already saved to Git will remain.' : 'Your changes to the name and email will be lost.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>Discard edits</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <Dialog open onOpenChange={saving ? undefined : setEditing}>
      <DialogContent size="sm" aria-labelledby="git-identity-title" containerClassName="pointer-events-none" className="pointer-events-auto">
        <DialogHeader>
          <DialogTitle id="git-identity-title">Git identity</DialogTitle>
          <DialogDescription>This name and email are the defaults for new saves in all repositories. A repository can override them.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save}>
          <div className="space-y-4 px-6 pb-4">
            {original ? (
              <>
                <div>
                  <Label htmlFor="git-name">Name</Label>
                  <Input ref={nameInput} id="git-name" required disabled={saving} value={name} onChange={(event) => setName(event.target.value)} />
                </div>
                <div>
                  <Label htmlFor="git-email">Email</Label>
                  <Input id="git-email" type="email" required disabled={saving} value={email} onChange={(event) => setEmail(event.target.value)} />
                </div>
              </>
            ) : !error && <p role="status" className="text-sm text-theme-muted">Loading Git identity…</p>}
            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={saving} onClick={() => setEditing(false)}>Cancel</Button>
            {original ? (
              <Button type="submit" disabled={!canSave} loading={saving}>{saving ? 'Saving…' : 'Save Changes'}</Button>
            ) : error && <Button type="button" onClick={() => setError('')}>Try again</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
