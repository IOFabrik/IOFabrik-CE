import { memo } from 'react';
import { SourceAttributeInspector, type PlcDocument, type NormalizedController, type NormalizedTrend, type NormalizedTrendPen } from 'ladder-visualizer';
import { formatMetadataValue } from './metadata-model';
import OrderedItems from './OrderedItems';

const trendColumns = [
  { header: 'Description', render: (trend: NormalizedTrend) => formatMetadataValue(trend.description) },
  { header: 'Sample period', render: (trend: NormalizedTrend) => formatMetadataValue(trend.samplePeriod) },
  { header: 'Pens', render: (trend: NormalizedTrend) => trend.pens.length, className: 'text-right tabular-nums' },
];
const penColumns = ([['visible', 'Visible'], ['min', 'Minimum'], ['max', 'Maximum'], ['engineeringUnits', 'Engineering units']] as const)
  .map(([key, header]) => ({ header, render: (pen: NormalizedTrendPen) => formatMetadataValue(pen[key]),
    className: key === 'min' || key === 'max' ? 'text-right tabular-nums' : undefined }));

export const TrendDetails = memo(function TrendDetails({ trend, document }: { trend: NormalizedTrend; document?: PlcDocument }) {
  return <>
      <h3 className="text-xs font-semibold">Pens</h3>
      <OrderedItems items={trend.pens} label="Pens" summaryHeader="Name" summary={pen => formatMetadataValue(pen.name)} columns={penColumns}>
        {pen => <div className="h-80"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={document} value={pen} /></div>}
      </OrderedItems>
      <h3 className="text-xs font-semibold">Trend settings</h3>
      <div className="h-80"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={document} value={trend} /></div>
  </>;
});

function ControllerCollections({ controller, type, document }: {
  controller: NormalizedController; type: 'trends' | 'watch-lists';
  document?: PlcDocument;
}) {
  return type === 'trends' ? <OrderedItems items={controller.trends ?? []} label="Trends" summaryHeader="Name"
    summary={trend => formatMetadataValue(trend.name)} columns={trendColumns}>
    {trend => <TrendDetails trend={trend} document={document} />}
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
