import { act, render, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ExplorerTab } from '../shared/constants';
import { LayoutProvider, useLayout } from './LayoutContext';

vi.mock('../../bindings/iofabrik/services/settingsservice', () => ({
  GetAppSettings: vi.fn(async () => ({ onboardingStatus: 'paused' })), UpdateAppSettings: vi.fn(),
}));
vi.mock('../shared/hooks/useWindowSize', () => ({ useWindowSize: () => ({ shouldCollapseSidebar: () => false }) }));
let layout: ReturnType<typeof useLayout>;
function Probe() {
  const value = useLayout();
  useEffect(() => { layout = value; }, [value]);
  return null;
}
const review = (id: string, path: string): ExplorerTab => ({ id, type: 'diff', title: path, filePath: `/repo/${path}`,
  diffContext: { type: 'working', relativePath: path, absolutePath: `/repo/${path}` } });
const text: ExplorerTab = { id: 'text', type: 'file', title: 'Controller.L5X', filePath: '/repo/Controller.L5X', viewerId: 'text' };
const ids = () => layout.explorerTabs.map(tab => tab.id);
async function openTabs() {
  render(<LayoutProvider><Probe /></LayoutProvider>);
  await waitFor(() => expect(layout?.layoutReady).toBe(true));
  act(() => {
    layout.openExplorerTab(review('l5x', 'Controller.L5X'));
    layout.openExplorerTab(review('acd', 'Plant.ACD'));
    layout.openExplorerTab(text);
    layout.registerPlcReview('l5x', '/repo');
    layout.registerPlcReview('acd', '/repo');
    layout.setActiveExplorerTab('l5x');
  });
}
beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});

it('retains loaded PLC reviews and active investigation when repository inputs change', async () => {
  await openTabs();
  act(() => { window.dispatchEvent(new CustomEvent('iofabrik:explorer-previews-invalidated', { detail: { repoPath: '/repo' } })); });
  expect(ids()).toContain('l5x');
  expect(ids()).toContain('acd');
  expect(ids()).not.toContain('text');
  expect(layout.activeExplorerTab).toBe('l5x');
});

it('closes an affected ordinary preview without closing its captured PLC review', async () => {
  await openTabs();
  act(() => { window.dispatchEvent(new CustomEvent('iofabrik:explorer-previews-invalidated', {
    detail: { repoPath: '/repo', relativePath: 'Controller.L5X' },
  })); });
  expect(ids()).toContain('l5x');
  expect(ids()).toContain('acd');
  expect(ids()).not.toContain('text');
  expect(layout.activeExplorerTab).toBe('l5x');
});

it('still closes every unpinned review on actual project teardown', async () => {
  await openTabs();
  act(() => { window.dispatchEvent(new CustomEvent('iofabrik:explorer-close-all-previews')); });
  expect(ids()).toEqual(['file-browser']);
  expect(layout.activeExplorerTab).toBe('file-browser');
});

it('ignores unrelated project invalidation and releases registrations independently', async () => {
  await openTabs();
  let first!: () => void;
  let second!: () => void;
  act(() => {
    first = layout.registerPlcReview('extra', '/repo');
    second = layout.registerPlcReview('extra', '/repo');
    layout.openExplorerTab(review('extra', 'Other.L5X'));
  });
  act(() => {
    first();
    window.dispatchEvent(new CustomEvent('iofabrik:explorer-previews-invalidated', { detail: { repoPath: '/unrelated' } }));
  });
  expect(ids()).toContain('text');
  expect(ids()).toContain('extra');
  act(() => { window.dispatchEvent(new CustomEvent('iofabrik:explorer-previews-invalidated', { detail: { repoPath: '/repo' } })); });
  expect(ids()).toContain('extra');
  act(() => {
    second();
    window.dispatchEvent(new CustomEvent('iofabrik:explorer-previews-invalidated', { detail: { repoPath: '/repo', relativePath: 'Other.L5X' } }));
  });
  expect(ids()).not.toContain('extra');
  expect(ids()).toContain('l5x');
});
