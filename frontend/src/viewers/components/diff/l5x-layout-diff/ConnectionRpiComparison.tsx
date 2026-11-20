import { memo } from 'react';
import type { ModuleConnection } from 'ladder-visualizer';

/** The module comparison supplies these arrays. Their positions do not establish connection pairs. */
export const ConnectionRpiComparison = memo(function ConnectionRpiComparison({ previous, current }: {
  previous?: readonly ModuleConnection[]; current?: readonly ModuleConnection[];
}) {
  return <section aria-label="Connection RPI comparison" className="min-w-0 space-y-2 text-xs">
    <h3 className="font-semibold">Connection RPI</h3>
    <p className="text-theme-secondary">Connections are shown separately in each version's export order.</p>
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      {[{ label: 'Previous version', connections: previous }, { label: 'Current version', connections: current }].map(side =>
        <section key={side.label} aria-label={`${side.label} connection settings`} className="min-w-0 space-y-2">
          <h4 className="font-semibold">{side.label}</h4>
          {!side.connections ? <p className="text-theme-secondary">Not present in this version.</p>
            : !side.connections.length ? <p className="text-theme-secondary">No connections supplied.</p>
              : <div className="overflow-x-auto"><table aria-label={`${side.label} connections`} className="w-full text-left">
                <thead><tr>{['Connection', 'RPI', 'Type', 'Input data type', 'Output data type', 'Unicast'].map(label =>
                  <th key={label} className="whitespace-nowrap border-b border-theme-default p-2 font-semibold">{label}</th>)}</tr></thead>
                <tbody>{side.connections.map((connection, index) => <tr key={index}>
                  {[connection.name,
                    connection.rpiMicroseconds === undefined ? undefined : `${connection.rpiMicroseconds.toLocaleString('en-US')} microseconds`,
                    connection.type, connection.inputDataType, connection.outputDataType, connection.unicast?.toString()].map((value, column) =>
                    <td key={column} className="whitespace-nowrap border-b border-theme-default p-2">{value === '' ? 'Empty' : value ?? 'Not supplied'}</td>)}
                </tr>)}</tbody>
              </table></div>}
        </section>)}
    </div>
  </section>;
});
