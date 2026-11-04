import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseL5XDocument } from '../../shared/l5x-document';
import { TagChangeTable } from './TagChangeTable';
import { tagChanges } from './tag-diff-rows';

function mixer(speed: string, mode: string, limit: string, description = '') {
  const source = `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="C">
    <Controller Name="C"><Tags><Tag Name="Mixer" TagType="Base" DataType="Drive">
    <Description><![CDATA[${description}]]></Description><Data Format="L5K"><![CDATA[[${speed},${mode},${limit}]]]></Data>
    <Data Format="Decorated"><Structure DataType="Drive">
      <DataValueMember Name="Speed" DataType="DINT" Value="${speed}" />
      <DataValueMember Name="Mode" DataType="INT" Value="${mode}" />
      <ArrayMember Name="Limits" DataType="DINT" Dimensions="[2,2]">
        <Element Index="[0,0]" Value="11"/><Element Index="[1,1]" Value="${limit}"/>
      </ArrayMember><DataValueMember Name="Stable" DataType="BOOL" Value="1"/>
    </Structure></Data></Tag></Tags></Controller></RSLogix5000Content>`;
  return parseL5XDocument(source).controller!.tags[0];
}

describe('stacked tag changes', () => {
  const previous = mixer('0100', '1', '5');
  const current = mixer('0120', '2', '0');

  it('renders exactly six adjacent revision lines for three changed leaves', () => {
    render(<TagChangeTable pairs={[{ previous, current }]} title="Tag changes" />);
    const rows = () => screen.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    expect(rows()).toEqual([
      ['− Previous', 'Mixer.Speed', 'DINT', '0100'], ['+ Current', 'Mixer.Speed', 'DINT', '0120'],
      ['− Previous', 'Mixer.Mode', 'INT', '1'], ['+ Current', 'Mixer.Mode', 'INT', '2'],
      ['− Previous', 'Mixer.Limits[1,1]', 'DINT', '5'], ['+ Current', 'Mixer.Limits[1,1]', 'DINT', '0'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Tag path' }));
    expect(rows().slice(0, 2).map(row => row[1])).toEqual(['Mixer.Limits[1,1]', 'Mixer.Limits[1,1]']);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '0120' } });
    expect(rows().map(row => row[3])).toEqual(['0100', '0120']);
  });

  it('uses only exported leaves on a whole addition or removal and keeps true parent edits', () => {
    const paths = ['Mixer.Speed', 'Mixer.Mode', 'Mixer.Limits[0,0]', 'Mixer.Limits[1,1]', 'Mixer.Stable'];
    expect(tagChanges({ current }).map(line => line.path)).toEqual(paths);
    expect(tagChanges({ previous }).map(line => line.path)).toEqual(paths);
    expect(tagChanges({ previous, current: mixer('0100', '1', '5', 'New description') })
      .map(line => [line.path, line.fields])).toEqual([['Mixer', ['description']]]);
  });

  it('groups multiple changed cells on a member inside an array of structures', () => {
    const member = (value: string, forceValue: string) => ({
      ...previous, data: [{ format: 'Decorated', values: [{
        kind: 'array' as const, dataType: 'Motor', dimensions: [5], elements: [{
          index: [3], structures: [{ kind: 'structure' as const, members: [
            { kind: 'atomic' as const, name: 'Enabled', dataType: 'BOOL', value, forceValue },
          ] }],
        }],
      }] }],
    });
    const rows = tagChanges({ previous: member('0', '1'), current: member('1', '0') });
    expect(rows.map(row => row.path)).toEqual(['Mixer[3].Enabled']);
    expect(rows[0].fields).toEqual(['value', 'forceValue']);
  });

  it('shows a raw-only change without guessing which member changed', () => {
    const raw = (text: string) => ({ ...previous, data: [{ format: 'Raw', text, values: [] }], value: undefined });
    const result = tagChanges({ previous: raw('00 00'), current: raw('00 01') });
    expect(result.map(line => line.path)).toEqual(['Mixer']);
    expect(result[0].previous).toMatchObject({ value: '00 00', format: 'Raw' });
    expect(result[0].current).toMatchObject({ value: '00 01', format: 'Raw' });
    expect(tagChanges({ previous: raw('00 00'), current }).map(line => line.path)).toEqual(['Mixer']);
    expect(tagChanges({ previous: { ...previous, data: undefined, value: undefined }, current }).map(line => line.path)).toEqual(['Mixer']);
  });
});
