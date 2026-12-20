import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { parseDiff } from 'react-diff-view';
import DiffViewer from './DiffViewer';

vi.mock('react-diff-view', () => ({ parseDiff: vi.fn(), Diff: vi.fn(), Hunk: vi.fn() }));
vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) =>
  <pre data-testid="patch">{content}</pre> }));

it('uses the entire patch without building a table for thousands of lines', async () => {
  const rawDiff = 'before\n' + '+line\n'.repeat(5000) + '+last';
  render(<DiffViewer fileDiff={{ path: 'report.csv', status: 'added', rawDiff }} />);
  expect((await screen.findByTestId('patch')).textContent).toBe(rawDiff);
  expect(parseDiff).not.toHaveBeenCalled();
});

it('keeps the original patch visible even if the table parser fails', async () => {
  vi.mocked(parseDiff).mockImplementationOnce(() => { throw new Error('invalid patch'); });
  render(<DiffViewer fileDiff={{ path: 'a', status: 'modified', rawDiff: 'unparsed' }} />);
  expect(await screen.findByTestId('patch')).toHaveTextContent('unparsed');
  expect(screen.queryByText('No changes to display')).toBeNull();
});
