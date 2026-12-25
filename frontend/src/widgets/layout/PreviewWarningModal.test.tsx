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

it('says so when the ACD could not be checked', () => {
  repo.previewWarning = { acd: null, answer };
  render(<PreviewWarningModal />);
  expect(screen.getByRole('alertdialog')).toHaveTextContent('could not check whether this ACD is older');
  expect(screen.queryByRole('list')).toBeNull();
});

it('stays hidden without a warning', () => {
  repo.previewWarning = null;
  render(<PreviewWarningModal />);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});
