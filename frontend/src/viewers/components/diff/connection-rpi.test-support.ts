/** Controlled schema probe. This is not a Studio export or capture-signature fixture. */
export const moduleConnectionSource = (connections: string) => `<Module Name="Device" CatalogNumber="1756-EN2T" Inhibited="false" MajorFault="false"><Communications><Connections>${connections}</Connections></Communications></Module>`;
export const rpiConnection = (rpi: number, name = 'Main') => `<Connection Name="${name}" RPI="${rpi}" Type="Input" Unicast="false"><InputTag DataType="InputRecord"/><OutputTag DataType="OutputRecord"/></Connection>`;
export const connectionDocument = (module: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetName="C" TargetType="Controller"><Controller Name="C"><Modules>${module}</Modules></Controller></RSLogix5000Content>`;
