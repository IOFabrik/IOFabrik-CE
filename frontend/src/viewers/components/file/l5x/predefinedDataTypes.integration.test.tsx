import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { diffControllers, TagTable } from 'ladder-visualizer';
import { parseL5XDocument } from '../../shared/l5x-document';
import { buildOrganizerTree } from '../../shared/l5x-organizer-model';
import { DataTypeTable } from './DataTypeTable';
import MetadataInspector from './MetadataInspector';

const wrap = (body = '') => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="C"><Controller Name="C">${body}</Controller></RSLogix5000Content>`;

describe('predefined catalog through the application package', () => {
  it('exposes reference types in navigation without fabricating source resources or diffs', async () => {
    const parsed = parseL5XDocument(wrap());
    const catalog = parsed.controller!.dataTypeCatalog!;
    expect(catalog).toHaveLength(169);
    expect(parsed.controller!.dataTypes).toEqual([]);
    expect(parsed.data!.resources.filter(resource => resource.kind === 'dataType')).toEqual([]);
    const assets = buildOrganizerTree(parsed.controller!).find(node => node.label === 'Assets')!;
    const types = assets.children?.find(node => node.label === 'Data Types')!;
    expect(types.children?.find(node => node.label === 'Predefined')?.children?.some(node => node.label === 'MESSAGE')).toBe(true);
    expect(diffControllers(parsed.controller!, parseL5XDocument(wrap()).controller!).dataTypes).toEqual([]);
    render(<MetadataInspector controller={parsed.controller!} document={parsed.data} target={{ kind: 'data-type', name: 'MESSAGE' }} />);
    expect(screen.getByText(/Catalog definition \(Predefined\)/)).toBeVisible();
    const table = within(screen.getByRole('table', { name: 'Normalized properties' }));
    expect(table.getAllByRole('row')[1]).toHaveTextContent('nameMESSAGE');
    fireEvent.click(screen.getByText('provenance', { selector: 'summary' }));
    expect((await screen.findAllByRole('row', { name: /\.pdf/ }))[0]).toBeVisible();
  });

  it('preserves exported empty declarations over bundled structures', () => {
    const parsed = parseL5XDocument(wrap('<DataTypes><DataType Name="MESSAGE" Family="NoFamily" Class="User"><Members /></DataType></DataTypes>'));
    const message = parsed.controller!.dataTypeCatalog!.find(type => type.name === 'MESSAGE')!;
    expect(message.resolution).toBe('Declared');
    expect(message.members).toEqual([]);
    render(<DataTypeTable dataType={message} />);
    expect(screen.getByText('No members are defined for this data type.')).toBeVisible();
  });

  it('shows array extents while keeping nested datatype navigation', () => {
    const parsed = parseL5XDocument(wrap());
    const catalog = parsed.controller!.dataTypeCatalog!;
    const memberOwner = catalog.find(type => type.members.some(member => (member.dimensions?.length ?? 0) > 0))!;
    const member = memberOwner.members.find(member => (member.dimensions?.length ?? 0) > 0)!;
    const select = vi.fn();
    render(<DataTypeTable dataType={memberOwner} allDataTypes={catalog} onDataTypeSelect={select} />);
    const label = member.dataType + member.dimensions!.map(size => `[${size}]`).join('');
    expect(screen.getAllByText(label)[0]).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: `Open ${member.dataType}` })[0]);
    expect(select).toHaveBeenCalledWith(catalog.find(type => type.name === member.dataType));
  });

  it('uses observed exported members and values instead of filling the bundled MESSAGE layout', () => {
    const parsed = parseL5XDocument(wrap('<Tags><Tag Name="Message" TagType="Base" DataType="MESSAGE"><Data Format="Decorated"><Structure DataType="MESSAGE"><DataValueMember Name="ObservedOnly" DataType="DINT" Value="007" /></Structure></Data></Tag></Tags>'));
    expect(parsed.controller!.dataTypeCatalog!.find(type => type.name === 'MESSAGE')!.members.map(member => member.name)).toEqual(['ObservedOnly']);
    render(<TagTable tags={parsed.controller!.tags} dataTypes={parsed.controller!.dataTypeCatalog} />);
    fireEvent.click(screen.getByRole('button', { name: /Expand Message/ }));
    expect(screen.getByText('Message.ObservedOnly')).toBeVisible();
    expect(screen.getByText('007')).toBeVisible();
  });
});
