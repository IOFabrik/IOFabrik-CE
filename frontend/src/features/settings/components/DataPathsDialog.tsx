import { useEffect, useState } from 'react';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../../shared/ui';
import { GetDataLocations } from '../../../../bindings/iofabrik/services/settingsservice';
import type { DataLocations } from '../../../../bindings/iofabrik/services/models';

const locations = [
  ['Config', 'roamingConfigDir'],
  ['Repository settings', 'repositorySettingsDir'],
  ['Settings file', 'settingsFile'],
  ['Logs', 'logsDir'],
  ['Cache', 'cacheDir'],
  ['Tools', 'toolsBinDir'],
  ['WebView2', 'webView2Dir'],
] as const;

export default function DataPathsDialog({ onClose }: { onClose: () => void }) {
  const [paths, setPaths] = useState<DataLocations | null>();
  useEffect(() => {
    void GetDataLocations().then(setPaths).catch(() => setPaths(null));
  }, []);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent size="xl" aria-label="Data paths" containerClassName="pointer-events-none" className="pointer-events-auto">
        <DialogHeader><DialogTitle>Data paths</DialogTitle></DialogHeader>
        <div className="max-h-[55vh] overflow-y-auto px-6 pb-4 text-sm">
          {paths ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3">
              {locations.map(([label, key]) => paths[key] && (
                <div className="contents" key={key}>
                  <dt className="text-theme-secondary">{label}</dt>
                  <dd className="select-text break-all font-mono text-theme-primary">{paths[key]}</dd>
                </div>
              ))}
            </dl>
          ) : <p role="status">{paths === null ? 'Could not load data paths. Reopen this dialog to try again.' : 'Loading data paths…'}</p>}
        </div>
        <DialogFooter><Button onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
