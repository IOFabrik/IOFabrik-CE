import { contentRoot, descriptorPath } from './acd-comparison-fixtures.test-support';

export const declarationCollectionScenarios = [
  { label: 'controller tags', scope: 'controller', kind: 'tag', split: true },
  { label: 'program parameters', scope: 'program', kind: 'parameter' },
  { label: 'program tags', scope: 'program', kind: 'tag', split: true },
  { label: 'program local tags', scope: 'program', kind: 'localTag' },
  { label: 'AOI parameters', scope: 'aoi', kind: 'parameter' },
  { label: 'AOI local tags', scope: 'aoi', kind: 'localTag' },
] as const;

export const aoiPath = `${contentRoot}/AddOnInstructionDefinitions/Calc/Calc.xml`;
export const declaration = (kind: 'tag' | 'parameter' | 'localTag', name: string, dataType = 'DINT') => {
  const element = kind === 'tag' ? 'Tag' : kind === 'parameter' ? 'Parameter' : 'LocalTag';
  return `<${element} Name="${name}" DataType="${dataType}"${kind === 'tag' ? ' TagType="Base"' : kind === 'parameter' ? ' Usage="Input"' : ''}/>`;
};
export const definition = (parameters: string, locals = '', name = 'Calc') =>
  `<AddOnInstructionDefinition Name="${name}"><Parameters>${parameters}</Parameters><LocalTags>${locals}</LocalTags><Routines/></AddOnInstructionDefinition>`;

/** The split ACD exports and monolithic L5X carry the same two declarations. */
export function declarationCollectionFixture(scenario: typeof declarationCollectionScenarios[number]) {
  const ownerPath = scenario.scope === 'aoi' ? aoiPath : descriptorPath;
  const path = 'split' in scenario
    ? `${contentRoot}/${scenario.scope === 'controller' ? '' : 'Programs/P/'}Tags/Tag10.xml` : ownerPath;
  const body = (dataType: string) => declaration(scenario.kind, 'Tag10', dataType) + declaration(scenario.kind, 'Tag20');
  const owner = (dataType: string) => scenario.scope === 'aoi'
    ? definition(scenario.kind === 'parameter' ? body(dataType) : '', scenario.kind === 'localTag' ? body(dataType) : '')
    : `<Program Name="P"><Tags>${scenario.kind === 'tag' ? body(dataType) : ''}</Tags><Parameters>${scenario.kind === 'parameter' ? body(dataType) : ''}</Parameters><LocalTags>${scenario.kind === 'localTag' ? body(dataType) : ''}</LocalTags><Routines/></Program>`;
  const files = (dataType: string) => 'split' in scenario
    ? { [path]: declaration(scenario.kind, 'Tag10', dataType), [path.replace('Tag10.xml', 'Tag20.xml')]: declaration(scenario.kind, 'Tag20') }
    : { [path]: owner(dataType) };
  const l5x = (dataType: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetName="C" TargetType="Controller" ContainsContext="false"><Controller Name="C">${scenario.scope === 'controller'
    ? `<Tags>${body(dataType)}</Tags>` : scenario.scope === 'program' ? `<Programs>${owner(dataType)}</Programs>`
      : `<AddOnInstructionDefinitions>${owner(dataType)}</AddOnInstructionDefinitions>`}</Controller></RSLogix5000Content>`;
  return { path, previousFiles: files('DINT'), currentFiles: files('REAL'), previousL5X: l5x('DINT'), currentL5X: l5x('REAL'),
    collectionLabel: scenario.scope === 'controller' ? 'Controller Tags' : scenario.scope === 'program' ? 'Parameters and Local Tags'
      : scenario.kind === 'parameter' ? 'Parameters' : 'Local Tags' };
}
