import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { diffDocuments } from 'ladder-visualizer';
import { L5XOriginalSource } from './L5XOriginalSource';

vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) =>
  <pre aria-label="Read-only original text">{content}</pre> }));

it('passes each exact original revision to the existing read-only text surface and preserves the Git diff option', async () => {
  const oldSource = '<?xml version="1.0"?>\r\n<!-- before -->\r\ninvalid XML  ';
  const newSource = oldSource.replace('before', 'after') + '\n';
  const comparison = diffDocuments({ state: 'present', source: oldSource }, { state: 'present', source: newSource });
  render(<L5XOriginalSource comparison={comparison} patch={<p>Existing Git text diff</p>} />);
  await screen.findAllByLabelText('Read-only original text');
  expect(within(screen.getByRole('region', { name: 'Previous version original source' })).getByLabelText('Read-only original text').textContent).toBe(oldSource);
  expect(within(screen.getByRole('region', { name: 'Current version original source' })).getByLabelText('Read-only original text').textContent).toBe(newSource);
  fireEvent.click(screen.getByRole('button', { name: 'Text diff' }));
  expect(screen.getByText('Existing Git text diff')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Original text' }));
  expect(await screen.findAllByLabelText('Read-only original text')).toHaveLength(2);
});

it('keeps absence, unavailability and a present empty file distinct', async () => {
  const comparison = diffDocuments({ state: 'absent' }, { state: 'unavailable', reason: 'read failed' });
  const view = render(<L5XOriginalSource comparison={comparison} patch={null} />);
  expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent('File absent in this revision.');
  expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent('This revision is unavailable.');
  view.rerender(<L5XOriginalSource comparison={diffDocuments({ state: 'present', source: '' }, { state: 'present', source: '<bad' })} patch={null} />);
  expect(await screen.findAllByLabelText('Read-only original text')).toHaveLength(2);
  expect(within(screen.getByRole('region', { name: 'Previous version original source' })).getByLabelText('Read-only original text').textContent).toBe('');
});
