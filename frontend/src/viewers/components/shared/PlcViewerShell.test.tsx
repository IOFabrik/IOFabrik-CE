import { useEffect, useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileCode, Folder } from 'lucide-react';
import PlcModeViewer from './PlcModeViewer';
import { PlcNavigationTree } from './PlcNavigationTree';
import PlcViewerShell from './PlcViewerShell';

vi.mock('./ViewerHeader', () => ({ ViewerHeader: ({ extraContent }: { extraContent: React.ReactNode }) => <header>{extraContent}</header> }));

interface BlockNode {
  key: string;
  label: string;
  children?: BlockNode[];
  view?: { address: string };
  defaultExpanded?: boolean;
}

const sharedBlock: BlockNode = { key: 'block', label: 'Motor', view: { address: 'iec:blocks/Motor' },
  children: [{ key: 'declaration', label: 'Variables', view: { address: 'iec:blocks/Motor/variables' } }] };
const tree: BlockNode[] = [
  { key: 'online', label: 'Online', defaultExpanded: true, children: [sharedBlock] },
  { key: 'offline', label: 'Offline', defaultExpanded: true, children: [sharedBlock] },
];

function StatefulContent() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>Selection {count}</button>;
}

describe('common PLC presentation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('accepts vendor view references and gives repeated entries separate expansion with shared selection', () => {
    const onSelect = vi.fn();
    render(<PlcNavigationTree tree={tree} selectedId="iec:blocks/Motor" onSelect={onSelect}
      getSelectionId={node => node.view?.address} getIcon={node => node.view ? FileCode : Folder}
      label="Blocks" searchLabel="Find block" />);
    const nav = within(screen.getByRole('navigation', { name: 'Blocks' }));
    const motors = nav.getAllByRole('button', { name: 'Motor' });
    expect(motors.every(motor => motor.getAttribute('aria-pressed') === 'true')).toBe(true);
    fireEvent.click(nav.getAllByRole('button', { name: 'Expand Motor' })[0]);
    expect(onSelect).not.toHaveBeenCalled();
    expect(nav.getAllByRole('button', { name: 'Variables' })).toHaveLength(1);
    expect(nav.getAllByRole('button', { name: 'Expand Motor' })).toHaveLength(1);
    fireEvent.click(motors[1]);
    expect(onSelect).toHaveBeenCalledWith(sharedBlock);
    expect(nav.getAllByRole('button', { name: 'Variables' })).toHaveLength(1);
    fireEvent.change(screen.getByRole('textbox', { name: 'Find block' }), { target: { value: 'Variables' } });
    expect(nav.getAllByRole('button', { name: 'Variables' })).toHaveLength(2);
    fireEvent.change(screen.getByRole('textbox', { name: 'Find block' }), { target: { value: 'missing' } });
    expect(nav.getByText('No matching entries. Try another name.')).toBeVisible();
  });

  it('composes vendor tabs and panes without owning view selection or unmounting content on collapse', () => {
    const onTabSelect = vi.fn();
    const onTabClose = vi.fn();
    function VendorViewer() {
      const [showNavigator, setShowNavigator] = useState(true);
      return <PlcViewerShell navigator={<nav aria-label="Blocks">Blocks</nav>}
        showNavigator={showNavigator} onToggleNavigator={() => setShowNavigator(current => !current)}
        tabs={[{ id: 'iec:blocks/Motor', title: 'Motor' }, { id: 'iec:blocks/Pump', title: 'Pump' }]}
        activeTabId="iec:blocks/Motor" tabsLabel="IEC views" onTabSelect={onTabSelect} onTabClose={onTabClose}>
        <StatefulContent />
      </PlcViewerShell>;
    }
    render(<VendorViewer />);
    fireEvent.click(screen.getByRole('button', { name: 'Selection 0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide navigator' }));
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Selection 1' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show navigator' }));
    expect(screen.getByRole('navigation', { name: 'Blocks' })).toBeVisible();
    const tabs = within(screen.getByRole('tablist', { name: 'IEC views' }));
    const pump = tabs.getByRole('tab', { name: /Pump/ });
    fireEvent.keyDown(pump, { key: ' ' });
    expect(onTabSelect).toHaveBeenCalledWith('iec:blocks/Pump');
    fireEvent.click(within(pump).getByRole('button', { name: 'Close tab' }));
    expect(onTabClose).toHaveBeenCalledWith('iec:blocks/Pump');
    expect(onTabSelect).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(tabs.getByRole('tab', { name: /Motor/ }), { button: 1 });
    expect(onTabClose).toHaveBeenLastCalledWith('iec:blocks/Motor');
  });

  it('retains Pretty state and notices while loading Raw only on demand', () => {
    const raw = vi.fn(() => <p>Original source</p>);
    const Raw = raw;
    render(<PlcModeViewer filePath="/repo/Machine.plc" pretty={<StatefulContent />} raw={<Raw />}
      notice={<p>Export notice</p>} footerContent={<p>Capture details</p>} />);
    expect(raw).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Selection 0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByText('Original source')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Selection 1', hidden: true })).not.toBeVisible();
    expect(screen.getByText('Export notice')).toBeVisible();
    expect(screen.getByText('Capture details')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.getByRole('button', { name: 'Selection 1' })).toBeVisible();
  });

  it('keeps parser notices when a review shows the viewer without its header', () => {
    function Reporter({ report }: { report: (notices: React.ReactNode) => void }) {
      useEffect(() => report(<p>Parser notice</p>), [report]);
      return null;
    }
    render(<PlcModeViewer filePath="/repo/Machine.plc" showHeader={false} pretty={(_showRaw, report) => <Reporter report={report} />} raw={null} />);
    expect(screen.getByText('Parser notice')).toBeVisible();
  });

  it('keeps source inspection available when the Pretty renderer fails', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function Broken(): JSX.Element { throw new Error('Fixture renderer failed'); }
    render(<PlcModeViewer filePath="/repo/Machine.plc" pretty={<Broken />} raw={<p>Original source</p>} />);
    expect(screen.getByRole('heading', { name: 'Unable to display file' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByText('Original source')).toBeVisible();
  });
});
