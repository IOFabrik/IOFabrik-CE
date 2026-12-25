import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { PreviewWarningModal } from './PreviewWarningModal';

const repo = vi.hoisted(() => ({ previewWarning: null as object | null }));
vi.mock('../../context', () => ({ useRepo: () => repo }));

const answer = vi.fn();
beforeEach(() => { answer.mockReset(); });

it('names the files that the older ACD would replace', () => {
  const files = Array.from({ length: 12 }, (_, index) => `RSLogix5000Content/Tags/Tag${index}.xml`);
  repo.previewWarning = { acd: { project: 'Lines/Filler.ACD', files }, answer };
  render(<PreviewWarningModal />);
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Filler.ACD is out of date and does not match 12 saved project files.');
  expect(screen.getByText('Tags/Tag0.xml')).toBeVisible();
  expect(screen.getByText('2 more')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(answer).toHaveBeenLastCalledWith(false);
  fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
  expect(answer).toHaveBeenLastCalledWith(true);
});

// The original can be older than the rebuilt ACD, or a newer version of it.
it('names the rebuilt ACD without assuming which ACD is newer', () => {
  repo.previewWarning = { rebuilt: 'Filler-rebuilt.ACD', answer };
  render(<PreviewWarningModal />);
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('The project files were generated from Filler-rebuilt.ACD');
  expect(dialog).toHaveTextContent('If you already replaced this ACD with Filler-rebuilt.ACD and then changed it, generate the preview.');
  expect(dialog).toHaveTextContent('keep a copy of this ACD, then replace it');
  expect(dialog).not.toHaveTextContent('older');
  expect(screen.queryByRole('list')).toBeNull();
});

it('says so when the ACD could not be checked', () => {
  repo.previewWarning = { answer };
  render(<PreviewWarningModal />);
  expect(screen.getByRole('alertdialog')).toHaveTextContent('could not check whether this ACD is older');
  expect(screen.queryByRole('list')).toBeNull();
});

it('stays hidden without a warning', () => {
  repo.previewWarning = null;
  render(<PreviewWarningModal />);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});
