import { EditorView } from '@codemirror/view';
import { fireEvent, screen, within } from '@testing-library/react';
import { expect } from 'vitest';
import { ComparisonSourceKind, FileComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, capturedFixturePatch, contentRoot, revision } from './acd-comparison-fixtures.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';

export const controllerRootPath = `${contentRoot}/${contentRoot}.xml`;
export const controllerSource = (name = 'C', processor = '1756-L73') =>
  `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetName="${name}" TargetType="Controller"><Controller Name="${name}" ProcessorType="${processor}"><Tags/><Programs/><AddOnInstructionDefinitions/><DataTypes/><Modules/><Tasks/></Controller></RSLogix5000Content>`;

export function capturedControllerPair(format: 'ACD' | 'L5X', previous: string, current: string, unavailablePrevious = false) {
  if (format === 'ACD') {
    const pair = capture(revision(1, undefined, { [controllerRootPath]: previous }), revision(1, undefined, { [controllerRootPath]: current }), [controllerRootPath]);
    if (unavailablePrevious) {
      pair.oldRevision = { ...pair.oldRevision, state: 'unavailable', status: 'missing', files: [] };
      pair.fileDiffs[0].oldRevision = { ...pair.fileDiffs[0].oldRevision, state: 'unavailable', sourceKind: ComparisonSourceKind.ComparisonSourceUnavailable, content: '' };
      pair.fileDiffs[0].oldContentBase64 = '';
    }
    return { filePath: pair.files[0].path, pair };
  }
  const filePath = 'Projects/Plant.L5X';
  return { filePath, pair: FileComparisonCapture.createFrom({ identity: `controller:${previous}:${current}:${unavailablePrevious}`,
    oldRevision: { state: unavailablePrevious ? 'unavailable' : 'present', sourceKind: unavailablePrevious ? 'unavailable' : 'file', content: unavailablePrevious ? '' : previous, path: filePath, revision: 'previous', error: '' },
    newRevision: { state: 'present', sourceKind: 'file', content: current, path: filePath, revision: 'current', error: '' },
    files: [{ path: filePath, name: 'Plant.L5X', status: 'modified' }],
    fileDiff: { path: filePath, status: 'modified', rawDiff: capturedFixturePatch(previous, current, filePath), binary: false, hasError: false, error: '' }, hasError: false, error: '',
  }) };
}

export async function selectCurrentController(name: string) {
  // The first comparison loads the viewer module before it can render the search box.
  const search = await screen.findByRole('textbox', { name: 'Find changed entry' }, { timeout: 5000 });
  fireEvent.change(search, { target: { value: `Controller ${name}` } });
  const navigation = within(screen.getByRole('navigation', { name: 'Changed project entries' }));
  fireEvent.click((await navigation.findAllByRole('button', { name: `Controller ${name}` }))[0]);
}

export async function expectExactControllerRaw(format: 'ACD' | 'L5X', previous: string, current: string) {
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  if (format === 'ACD') {
    expect((await screen.findByRole('button', { name: 'Download current original' })).parentElement).toHaveTextContent(controllerRootPath);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('previous'))).toBe(previous);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('current'))).toBe(current);
  } else {
    for (const [label, source] of [['Previous version', previous], ['Current version', current]]) {
      const editor = await within(screen.getByRole('region', { name: `${label} original source` })).findByRole('textbox', { name: 'File content' });
      expect(EditorView.findFromDOM(editor)!.state.sliceDoc()).toBe(source);
    }
  }
}
