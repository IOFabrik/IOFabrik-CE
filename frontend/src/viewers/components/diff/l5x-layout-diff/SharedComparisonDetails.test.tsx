import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { diffControllers } from 'ladder-visualizer';
import { parseL5XDocument } from '../../shared/l5x-document';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { EntityDiffInspector } from './EntityDiffInspector';

// Controlled native XML shapes. Values are literal source oracles, not comparator output.
const moduleXml = (name: string, address: string) => `<Module Name="${name}" CatalogNumber="1756-CNB" ParentModule="Local" ParentModPortId="1"><Ports><Port Id="1" Type="ICP" Address="1" Upstream="true"/><Port Id="2" Type="ControlNet" Address="${address}" Upstream="false"/></Ports></Module>`;
const documentXml = (modules: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Modules>${modules}</Modules></Controller></RSLogix5000Content>`;

describe('shared comparison original details', () => {
  it('reveals both native module port addresses while retaining the unchanged port', () => {
    const previous = parseL5XDocument(documentXml(moduleXml('Bridge', '5')));
    const current = parseL5XDocument(documentXml(moduleXml('Bridge', '15')));
    const model = buildL5XDiffLayoutViewModel({ oldController: previous.controller!, newController: current.controller!,
      diff: diffControllers(previous.controller!, current.controller!) });
    const entity = Object.values(model.entitiesByTabId).find(item => item.kind === 'metadata' && item.target.kind === 'module');
    if (!entity || entity.kind !== 'metadata') throw new Error('Expected actual module comparison');
    render(<EntityDiffInspector entity={{ ...entity, oldValue: previous.controller!.modules[0], newValue: current.controller!.modules[0] }}
      oldDocument={previous.data} newDocument={current.data} />);
    for (const [side, changedAddress] of [['Previous version', '5'], ['Current version', '15']]) {
      const ports = within(screen.getByRole('region', { name: `${side} module ports` }));
      expect(within(ports.getByRole('region', { name: `${side} Port 1 exported properties` })).getByRole('row', { name: 'Address 1' })).toBeVisible();
      expect(within(ports.getByRole('region', { name: `${side} Port 2 exported properties` })).getByRole('row', { name: `Address ${changedAddress}` })).toBeVisible();
    }
  });

});
