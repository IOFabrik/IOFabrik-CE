import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ExplodedPreviewDeclaration, ExplodedPreviewIndex, VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import ACDSelectedContent from './ACDSelectedContent';

const sourcePath = 'RSLogix5000Content/DataTypes/Pair.xml';
const attributes = { Name: 'Pair', Family: 'NoFamily', Class: 'User', FutureType: '010.0' };
const entry: ExplodedPreviewDeclaration = { kind: 'dataType', name: 'Pair', scope: 'controller', sourcePath, attributes };
const index: ExplodedPreviewIndex = { available: true, declarations: [entry], diagnostics: [], tasks: [], programs: [], aois: [], unscheduledPrograms: [] };
const selection = { kind: 'declaration' as const, entry };
const bytes = Uint8Array.from(new TextEncoder().encode('<DataType Name="Pair" Family="NoFamily" Class="User" FutureType="010.0"><Members><Member Name="Count" DataType="DINT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write"/></Members></DataType>'));
const source = (): VerifiedExplodedPreviewSource => ({ entries: [{ path: sourcePath, sizeBytes: bytes.length }],
  readBytes: vi.fn(async (_path, range) => bytes.slice(range.offset, range.offset + range.length)) });
afterEach(cleanup);

it('opens a selected exported datatype in table and switches to Other with keyboard controls', async () => {
  render(<ACDSelectedContent index={index} source={source()} selection={selection} showRaw={vi.fn()} />);
  const tabs = await screen.findByRole('tablist', { name: 'Pair views' });
  expect(within(tabs).getByRole('tab', { name: 'table' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('row', { name: /Count DINT/ })).toBeVisible();
  expect(screen.queryByRole('row', { name: 'FutureType 010.0' })).not.toBeInTheDocument();
  fireEvent.keyDown(within(tabs).getByRole('tab', { name: 'table' }), { key: 'ArrowRight' });
  expect(within(tabs).getByRole('tab', { name: 'other' })).toHaveFocus();
  expect(within(tabs).getByRole('tab', { name: 'other' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('row', { name: 'FutureType 010.0' })).toBeVisible();
  expect(screen.queryByRole('row', { name: /Count DINT/ })).not.toBeInTheDocument();
});

it('retains the existing datatype subview when the mounted semantic tab is reused', async () => {
  const captured = source(), showRaw = vi.fn();
  const { rerender } = render(<ACDSelectedContent index={index} source={captured} selection={selection} showRaw={showRaw} />);
  const other = await screen.findByRole('tab', { name: 'other' });
  fireEvent.click(other);
  expect(screen.getByRole('row', { name: 'FutureType 010.0' })).toBeVisible();
  const reads = vi.mocked(captured.readBytes).mock.calls.length;
  rerender(<ACDSelectedContent index={index} source={captured} selection={selection} showRaw={showRaw} onOpen={vi.fn()} />);
  expect(screen.getByRole('tab', { name: 'other' })).toHaveAttribute('aria-selected', 'true');
  expect(captured.readBytes).toHaveBeenCalledTimes(reads);
  fireEvent.click(screen.getByRole('button', { name: 'View original' }));
  expect(showRaw).toHaveBeenCalledWith(sourcePath);
});
