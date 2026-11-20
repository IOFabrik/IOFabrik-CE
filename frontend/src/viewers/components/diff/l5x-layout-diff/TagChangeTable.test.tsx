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

  it('finds unvisited alias, dimensions and original exported header metadata without extracting values', () => {
    const source = (marker: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Tags>${Array.from({ length: 600 }, (_, index) =>
      `<Tag Name="Tag${index}" TagType="Alias" DataType="DINT"${index === 599 ? ` AliasFor="RemoteTarget" Dimensions="317,19" VendorFlag="${marker}"` : ' AliasFor="Other"'}/>`).join('')}</Tags></Controller></RSLogix5000Content>`;
    const before = parseL5XDocument(source('OldHeaderOnly')), after = parseL5XDocument(source('CurrentHeaderOnly'));
    let reads = 0;
    for (const tag of [...before.controller!.tags, ...after.controller!.tags])
      Object.defineProperty(tag, 'data', { configurable: true, get() { reads += 1; return []; } });
    render(<TagChangeTable title="Tag changes" pairs={after.controller!.tags.map((current, index) => ({ current, previous: before.controller!.tags[index] }))}
      oldDocument={before.data} newDocument={after.data} />);
    expect(reads).toBe(0);
    for (const value of ['OldHeaderOnly', 'RemoteTarget', '317,19']) {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Filter tag changes' }), { target: { value } });
      expect(screen.getByRole('button', { name: 'Expand Tag599' })).toBeVisible();
      expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
      expect(reads).toBe(0);
    }
  });

  it('renders adjacent paired semantic rows in default Name order and searches metadata only', () => {
    render(<TagChangeTable pairs={[{ previous, current }]} title="Tag changes" />);
    const rows = () => within(screen.getByRole('table', { name: 'Member changes' })).getAllByRole('row').slice(1)
      .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    expect(rows()).toEqual([
      ['− Previous', 'Mixer.Limits[1,1]', 'DINT', '5'], ['+ Current', 'Mixer.Limits[1,1]', 'DINT', '0'],
      ['− Previous', 'Mixer.Mode', 'INT', '1'], ['+ Current', 'Mixer.Mode', 'INT', '2'],
      ['− Previous', 'Mixer.Speed', 'DINT', '0100'], ['+ Current', 'Mixer.Speed', 'DINT', '0120'],
    ]);
    fireEvent.click(within(screen.getByRole('table', { name: 'Member changes' })).getByRole('button', { name: 'Sort by Tag path' }));
    expect(rows().slice(0, 2).map(row => row[1])).toEqual(['Mixer.Speed', 'Mixer.Speed']);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter tag changes' }), { target: { value: '0120' } });
    expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
  });

  it('keeps exported tag properties reachable from child-only diffs across a rerender', () => {
    const view = render(<TagChangeTable pairs={[{ previous, current }]} title="Tag changes" />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Inspect Mixer properties for Mixer.Speed' })[0]);
    view.rerender(<TagChangeTable pairs={[{ previous, current }]} title="Tag changes" />);
    expect(screen.getByText(/Exported attributes are unavailable/)).toBeVisible();
    expect(within(screen.getByRole('table', { name: 'Member changes' })).getAllByRole('row')).toHaveLength(7);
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

  it('retains the scalar value when an added DINT also has a bit comment', () => {
    const counter = { ...previous, name: 'Counter', dataType: 'DINT', data: undefined, value: 12,
      comments: [{ operand: '.0', values: ['Enabled'], localizedTexts: [] }] };
    const rows = tagChanges({ current: counter });
    expect(rows.map(row => row.path)).toEqual(['Counter', 'Counter.0']);
    expect(rows[0].current?.value).toBe(12);
  });

  it('keeps operand comments inspectable when only one revision exports decorated values', () => {
    const comment = (text: string) => [{ operand: '.Speed', values: [text], localizedTexts: [] }];
    const raw = { ...previous, data: [{ format: 'Raw', text: '00', values: [] }], comments: comment('Old') };
    const rows = tagChanges({ previous: raw, current: { ...current, comments: comment('New') } });
    expect(rows.map(row => row.path)).toEqual(['Mixer', 'Mixer.Speed']);
    expect(rows[1].fields).toEqual(['comments']);
    expect(rows[1].previous?.value).toBeUndefined();
    expect(rows[1].current?.value).toBeUndefined();
  });

  it('shows the actual length and force format when the exported payload is identical', () => {
    const value = (length: number, format: string) => ({ ...previous,
      data: [{ format: 'String', text: 'abc', length, values: [] }], forceData: [{ format, value: '0' }] });
    const rows = tagChanges({ previous: value(3, 'Raw'), current: value(4, 'L5K') });
    expect(rows).toHaveLength(1);
    expect(rows[0].previous).toMatchObject({ length: 3, forceFormat: 'Raw' });
    expect(rows[0].current).toMatchObject({ length: 4, forceFormat: 'L5K' });
    expect(rows[0].fields).toEqual(expect.arrayContaining(['length', 'forceFormat']));
    expect(rows[0].fields).not.toContain('sourceData');
  });

  it('keeps localized alarm messages, class, and parameters separate when an entire alarm is added', () => {
    const alarm = (text: string) => parseL5XDocument(`<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="C">
      <Controller Name="C"><Tags><Tag Name="Trip" TagType="Base" DataType="ALARM_DIGITAL"><Data Format="Alarm">
      <AlarmDigitalParameters Severity="750"/><AlarmConfig><Messages>
      <Message Type="Condition" ID="1"><Text Lang="en-US">${text}</Text></Message>
      <Message Type="Condition" ID="1"><Text Lang="de-DE">Motor</Text></Message>
      </Messages><AlarmClass>Process</AlarmClass></AlarmConfig></Data></Tag></Tags></Controller></RSLogix5000Content>`).controller!.tags[0];
    const previous = alarm('Motor'), current = alarm('Motor trip');
    const added = tagChanges({ current });
    expect(added.map(row => row.current?.value)).toEqual(expect.arrayContaining(['750', 'Process', 'Motor trip', 'Motor']));
    const changed = tagChanges({ previous, current });
    expect(changed).toHaveLength(1);
    expect(changed[0].path).toContain('Trip.AlarmConfig.Messages');
    expect(changed[0].path).toContain('en-US');
    expect(changed[0].previous?.value).toBe('Motor');
    expect(changed[0].current?.value).toBe('Motor trip');
  });

  it('shows a representation header change even when no text or child values were exported', () => {
    const record = (format: string) => ({ ...previous, data: [{ format, values: [] }], value: undefined });
    const rows = tagChanges({ previous: record('Raw'), current: record('L5K') });
    expect(rows).toHaveLength(1);
    expect(rows[0].previous?.representations).toEqual([{ format: 'Raw' }]);
    expect(rows[0].current?.representations).toEqual([{ format: 'L5K' }]);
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
