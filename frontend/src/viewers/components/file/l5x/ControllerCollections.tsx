import { memo } from 'react';
import type { NormalizedController, NormalizedTrend, NormalizedTrendPen } from 'ladder-visualizer';
import { MetadataPropertyList } from './MetadataInspector';
import { formatMetadataValue } from './metadata-model';
import type { TabData } from './useTabs';
import OrderedItems from './OrderedItems';

const trendFields: Array<[keyof NormalizedTrend, string]> = [
  ['name', 'Name'], ['uid', 'UID'], ['description', 'Description'], ['samplePeriod', 'Sample period'],
  ['numberOfCaptures', 'Number of captures'], ['captureSizeType', 'Capture size type'], ['captureSize', 'Capture size'],
  ['startTriggerType', 'Start trigger type'], ['startTriggerTag1', 'Start trigger tag 1'],
  ['startTriggerOperation1', 'Start trigger operation 1'], ['startTriggerTargetType1', 'Start trigger target type 1'],
  ['startTriggerTargetValue1', 'Start trigger target value 1'], ['startTriggerTargetTag1', 'Start trigger target tag 1'],
  ['startTriggerLogicalOperation', 'Start trigger logical operation'], ['startTriggerTag2', 'Start trigger tag 2'],
  ['startTriggerOperation2', 'Start trigger operation 2'], ['startTriggerTargetType2', 'Start trigger target type 2'],
  ['startTriggerTargetValue2', 'Start trigger target value 2'], ['startTriggerTargetTag2', 'Start trigger target tag 2'],
  ['preSampleType', 'Pre-sample type'], ['preSamples', 'Pre-samples'],
  ['stopTriggerType', 'Stop trigger type'], ['stopTriggerTag1', 'Stop trigger tag 1'],
  ['stopTriggerOperation1', 'Stop trigger operation 1'], ['stopTriggerTargetType1', 'Stop trigger target type 1'],
  ['stopTriggerTargetValue1', 'Stop trigger target value 1'], ['stopTriggerTargetTag1', 'Stop trigger target tag 1'],
  ['stopTriggerLogicalOperation', 'Stop trigger logical operation'], ['stopTriggerTag2', 'Stop trigger tag 2'],
  ['stopTriggerOperation2', 'Stop trigger operation 2'], ['stopTriggerTargetType2', 'Stop trigger target type 2'],
  ['stopTriggerTargetValue2', 'Stop trigger target value 2'], ['stopTriggerTargetTag2', 'Stop trigger target tag 2'],
  ['postSampleType', 'Post-sample type'], ['postSamples', 'Post-samples'], ['trendxVersion', 'TrendX version'],
];
const penFields: Array<[keyof NormalizedTrendPen, string]> = [
  ['name', 'Name'], ['description', 'Description'], ['color', 'Color'], ['visible', 'Visible'],
  ['width', 'Width'], ['type', 'Type'], ['style', 'Style'], ['marker', 'Marker'],
  ['min', 'Minimum'], ['max', 'Maximum'], ['engineeringUnits', 'Engineering units'],
];
const trendColumns = [
  ...trendFields.filter(([key]) => key === 'description' || key === 'samplePeriod')
    .map(([key, header]) => ({ header, render: (trend: NormalizedTrend) => formatMetadataValue(trend[key]) })),
  { header: 'Pens', render: (trend: NormalizedTrend) => trend.pens.length, className: 'text-right tabular-nums' },
];
const penColumnFields = penFields.filter(([key]) => ['visible', 'min', 'max', 'engineeringUnits'].includes(key));
const penColumns = penColumnFields.map(([key, header]) => ({
  header, render: (pen: NormalizedTrendPen) => formatMetadataValue(pen[key]),
  className: key === 'min' || key === 'max' ? 'text-right tabular-nums' : undefined,
}));
const penDetails = penFields.filter(([key]) => key !== 'name' && !penColumnFields.some(([columnKey]) => columnKey === key));

export const TrendDetails = memo(function TrendDetails({ trend, onOpen }: {
  trend: NormalizedTrend; onOpen: (data: TabData, title: string) => void;
}) {
  return <>
    <h3 className="text-xs font-semibold">Pens</h3>
    <OrderedItems items={trend.pens} label="Pens" summaryHeader="Name" summary={pen => formatMetadataValue(pen.name)} columns={penColumns}>
      {pen => <MetadataPropertyList fields={penDetails.map(([key, label]) => ({ label, value: pen[key] }))} onOpen={onOpen} />}
    </OrderedItems>
    <h3 className="text-xs font-semibold">Trend settings</h3>
    <MetadataPropertyList fields={trendFields.map(([key, label]) => ({ label, value: trend[key] }))} onOpen={onOpen} />
  </>;
});

function ControllerCollections({ controller, type, onOpen }: {
  controller: NormalizedController; type: 'trends' | 'watch-lists';
  onOpen: (data: TabData, title: string) => void;
}) {
  return type === 'trends' ? <OrderedItems items={controller.trends ?? []} label="Trends" summaryHeader="Name"
    summary={trend => formatMetadataValue(trend.name)} columns={trendColumns}>
    {trend => <TrendDetails trend={trend} onOpen={onOpen} />}
  </OrderedItems> : <OrderedItems items={controller.quickWatchLists ?? []} label="Quick Watch Lists" summaryHeader="Name"
    summary={list => formatMetadataValue(list.name)}
    columns={[{ header: 'Watch tags', render: list => list.watchTags.length, className: 'text-right tabular-nums' }]}>
    {list => <>
      <h3 className="text-xs font-semibold">Watch tags</h3>
      <OrderedItems items={list.watchTags} label="Watch tags" summaryHeader="Tag" summary={tag => formatMetadataValue(tag.specifier)}
        columns={[{ header: 'Source scope', render: tag => formatMetadataValue(tag.scope) }]} />
    </>}
  </OrderedItems>;
}

export default memo(ControllerCollections);
