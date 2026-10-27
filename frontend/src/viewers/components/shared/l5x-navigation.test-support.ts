import { parseL5XDocument } from './l5x-document';

/** Synthetic export; no customer project data. */
export const navigationSource = (value = '7') => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="Navigation">
<Controller Name="Navigation" Use="Target">
<Tags>
 <Tag Name="MotionGroup" DataType="MOTION_GROUP" TagType="Base"><Data Format="MotionGroup"><MotionGroupParameters/></Data></Tag>
 <Tag Name="AxisX" DataType="AXIS_VIRTUAL" TagType="Base"><Data Format="Axis"><AxisParameters MotionGroup="MotionGroup"/></Data></Tag>
 <Tag Name="FreeAxis" DataType="AXIS_VIRTUAL" TagType="Base"><Data Format="Axis"><AxisParameters MotionGroup=""/></Data></Tag>
 <Tag Name="UnknownAxis" DataType="AXIS_VIRTUAL" TagType="Base"/>
</Tags>
<Tasks><Task Name="MainTask" Type="CONTINUOUS"><ScheduledPrograms><ScheduledProgram Name="MainProgram"/></ScheduledPrograms></Task></Tasks>
<Programs>
 <Program Name="Folder" UId="10" UseAsFolder="true"/>
 <Program Name="MainProgram" UId="20" ParentUId="10" UseAsFolder="false">
  <Tags><Tag Name="Shared" DataType="DINT" TagType="Base" Usage="Input"><Data Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="${value}"/></Data></Tag></Tags>
  <LocalTags><LocalTag Name="Shared" DataType="DINT" Usage="Local"><DefaultData Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="0"/></DefaultData></LocalTag></LocalTags>
  <Parameters><Parameter Name="Shared" DataType="BOOL" Usage="Output" TagType="Base"/></Parameters>
  <Routines><Routine Name="a1_MainRoutine" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text>OTE(Shared);</Text></Rung></RLLContent></Routine></Routines>
 </Program>
</Programs>
<AddOnInstructionDefinitions/><DataTypes/>
<Trends><Trend Name="Speed"><Pens/></Trend></Trends>
<Modules>
 <Module Name="Local" CatalogNumber="1756-L73" Category="Processor" ParentModule="Local" ParentModPortId="1" Inhibited="false" MajorFault="false" SafetyEnabled="false"><Ports><Port Id="1" Type="ICP" Address="0" Upstream="false"><Bus Size="17"/></Port></Ports></Module>
 <Module Name="InputCard" CatalogNumber="1756-IB16" ParentModule="Local" ParentModPortId="1" Inhibited="false" MajorFault="false" SafetyEnabled="false"><Ports><Port Id="1" Type="ICP" Address="2" Upstream="true"/></Ports></Module>
</Modules>
</Controller></RSLogix5000Content>`;

export function navigationDocument(source = navigationSource()) {
  const result = parseL5XDocument(source);
  if (!result.controller || !result.data) throw new Error('Fixture must retain controller context');
  return { controller: result.controller, document: result.data };
}
