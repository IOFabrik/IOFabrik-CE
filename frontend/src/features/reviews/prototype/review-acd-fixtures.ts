/** Controlled exploded preview exports for the offline review prototype. */
export function reviewAcdPreview(logic: string, interlocks?: string): Readonly<Record<string, string>> {
  const root = 'RSLogix5000Content';
  const program = `${root}/Programs/MainProgram`;
  const routines = `${program}/Routines`;
  return {
    [`${root}/export-options.yaml`]: 'schema_version: 2\nserialization_format: Xml\nxml_attribute_per_line: false\nomit_export_date: true\nunsafe_skip_dependency_check: false\n',
    [`${root}/${root}.xml`]: '<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="LineController"><Controller Name="LineController"><Programs/><Tags/><DataTypes/><AddOnInstructionDefinitions/></Controller></RSLogix5000Content>',
    [`${program}/MainProgram.xml`]: '<Program Name="MainProgram" MainRoutineName="Logic"><Tags/><Routines/></Program>',
    [`${routines}/Logic.xml`]: '<Routine Name="Logic" Type="ST"><STContent/></Routine>',
    [`${routines}/Logic.st`]: logic,
    ...(interlocks === undefined ? {} : {
      [`${routines}/Interlocks.xml`]: '<Routine Name="Interlocks" Type="ST"><STContent/></Routine>',
      [`${routines}/Interlocks.st`]: interlocks,
    }),
  };
}
