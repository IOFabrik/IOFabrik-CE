import type { ReviewFile, ReviewVersion } from './review-state';

const root = 'RSLogix5000Content';
const program = `${root}/Programs/MainProgram`;

function startupVersion(preset: number, retryLimit: number): ReviewVersion {
  const content = [
    '<Routine Name="StartupDelay" Type="RLL">',
    '  <RLLContent>',
    ...Array.from({ length: 7 }, (_, index) => `    <Rung Number="${index}" Type="N"><Text><![CDATA[NOP();]]></Text></Rung>`),
    `    <Rung Number="7" Type="N"><Text><![CDATA[XIC(StartRequest)TON(StartDelay,${preset},0);]]></Text></Rung>`,
    '  </RLLContent>',
    '</Routine>',
    '',
  ].join('\n');
  const monitor = [
    `StartupTimeoutMs := ${preset};`,
    preset === 5000 ? 'StartupAlarm := StartupTimer.DN;' : 'StartupAlarm := StartupTimer.DN AND LineEnabled;',
    '',
  ].join('\n');

  return {
    state: 'present',
    fingerprint: `startup-${preset}-retries-${retryLimit}`,
    content,
    previewFiles: {
      [`${root}/export-options.yaml`]: [
        'schema_version: 2',
        'serialization_format: Xml',
        'xml_attribute_per_line: false',
        'omit_export_date: true',
        'unsafe_skip_dependency_check: false',
        '',
      ].join('\n'),
      [`${root}/${root}.xml`]: '<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="Line04"><Controller Name="Line04" ProcessorType="1756-L85E" MajorRev="34" MinorRev="11"><Programs/><Tasks/><Tags/></Controller></RSLogix5000Content>',
      [`${root}/Tasks/MainTask.xml`]: '<Task Name="MainTask" Type="CONTINUOUS"><ScheduledPrograms><ScheduledProgram Name="MainProgram"/></ScheduledPrograms></Task>',
      [`${program}/MainProgram.xml`]: '<Program Name="MainProgram" MainRoutineName="StartupDelay"><Routines/></Program>',
      [`${program}/Routines/StartupDelay.xml`]: content,
      [`${program}/Routines/StartupMonitor.xml`]: '<Routine Name="StartupMonitor" Type="ST"><STContent/></Routine>',
      [`${program}/Routines/StartupMonitor.st`]: monitor,
      [`${root}/Tags/StartRequest.xml`]: '<Tag Name="StartRequest" TagType="Base" DataType="BOOL"/>',
      [`${root}/Tags/StartDelay.xml`]: '<Tag Name="StartDelay" TagType="Base" DataType="TIMER"/>',
      [`${root}/Tags/StartupTimeoutMs.xml`]: '<Tag Name="StartupTimeoutMs" TagType="Base" DataType="DINT"/>',
      [`${root}/Tags/StartupAlarm.xml`]: '<Tag Name="StartupAlarm" TagType="Base" DataType="BOOL"/>',
      [`${root}/Tags/StartupTimer.xml`]: '<Tag Name="StartupTimer" TagType="Base" DataType="TIMER"/>',
      [`${root}/Tags/LineEnabled.xml`]: '<Tag Name="LineEnabled" TagType="Base" DataType="BOOL"/>',
      [`${root}/Tags/StartupRetryLimit.xml`]: `<Tag Name="StartupRetryLimit" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="${retryLimit}"/></Data></Tag>`,
      [`${root}/Tags/ReviewDiagnostics.xml`]: `<Tag Name="ReviewDiagnostics" TagType="Base" DataType="UnavailableReviewUDT"><Description>Review marker ${preset}</Description></Tag>`,
    },
  };
}

export const startupLadderConflict: ReviewFile = {
  id: 'startup-ladder',
  path: 'logic/Startup.ACD',
  format: 'acd',
  status: 'modified',
  conflicted: true,
  base: startupVersion(5000, 3),
  current: startupVersion(7000, 4),
  incoming: startupVersion(9000, 5),
};

export const startupLadderChange: ReviewFile = {
  ...startupLadderConflict,
  conflicted: false,
  current: startupLadderConflict.base,
  merged: startupLadderConflict.incoming,
};

function alarmLimitsVersion(timeout: number, resetCondition: string): ReviewVersion {
  const lines = [
    `AlarmTimeoutMs := ${timeout};`,
    '',
    `IF ${resetCondition} THEN`,
    '    AlarmActive := FALSE;',
    'END_IF;',
  ];
  const content = [
    '<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetName="Line04" TargetType="Controller">',
    '  <Controller Name="Line04">',
    '    <Programs><Program Name="MainProgram" MainRoutineName="AlarmLimits"><Routines>',
    '      <Routine Name="AlarmLimits" Type="ST"><STContent>',
    ...lines.map((line, index) => `        <Line Number="${index}"><![CDATA[${line}]]></Line>`),
    '      </STContent></Routine>',
    '      <Routine Name="OperatorReset" Type="ST"><STContent>',
    `        <Line Number="0"><![CDATA[ResetTimeoutMs := ${timeout};]]></Line>`,
    '        <Line Number="1"><![CDATA[ResetPermitted := ResetRequest AND LineStopped;]]></Line>',
    '      </STContent></Routine>',
    '    </Routines></Program></Programs>',
    '  </Controller>',
    '</RSLogix5000Content>',
    '',
  ].join('\n');

  return { state: 'present', fingerprint: `alarm-limits-${timeout}-${resetCondition}`, content };
}

export const alarmLimitsChange: ReviewFile = {
  id: 'alarm-limits',
  path: 'logic/AlarmLimits.L5X',
  format: 'l5x',
  status: 'modified',
  conflicted: false,
  base: alarmLimitsVersion(2500, 'ResetRequest'),
  current: alarmLimitsVersion(2500, 'ResetRequest AND LineStopped'),
  incoming: alarmLimitsVersion(3000, 'ResetRequest'),
  merged: alarmLimitsVersion(3000, 'ResetRequest AND LineStopped'),
};
