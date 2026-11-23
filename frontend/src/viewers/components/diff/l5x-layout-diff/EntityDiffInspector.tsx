import { memo } from 'react';
import { ComparisonPropertyGrid, SourceAttributeInspector } from 'ladder-visualizer';
import { TagChangeTable } from './TagChangeTable';
import OrderedItems from '../../file/l5x/OrderedItems';
import type { DataTypeMemberDiff, NormalizedModule } from 'ladder-visualizer';
import type { L5XDiffAggregateChangeKind, L5XDiffMetadataEntity, L5XDiffRenderableEntity } from './types';
import { TaskProgramInspector } from './TaskProgramInspector';

import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';
import { ModuleSourceDetails } from './ModuleSourceDetails';
import { ConnectionRpiComparison } from './ConnectionRpiComparison';

type Entity = Exclude<L5XDiffRenderableEntity, { kind: 'routine' | 'navigation' }>;
const changeTone = (kind: L5XDiffAggregateChangeKind) => kind === 'added' ? 'text-theme-added'
  : kind === 'removed' ? 'text-theme-removed' : 'text-theme-modified';
const changeLabel = (kind: L5XDiffAggregateChangeKind) => kind === 'mixed' ? 'Changed' : kind.charAt(0).toUpperCase() + kind.slice(1);

export const DataTypeMemberChanges = memo(function DataTypeMemberChanges({ memberDiffs, ...documents }: {
  memberDiffs?: DataTypeMemberDiff[];
} & SourceDocuments) {
  if (!memberDiffs?.length) return null;
  return <OrderedItems items={memberDiffs} label="Changed members"
    summary={member => <span className={changeTone(member.kind)}>{member.name}: {changeLabel(member.kind)}</span>}>
    {member => <>
      {documents.oldDocument || documents.newDocument
        ? <SourceAttributeComparison {...documents} oldValue={member.oldMember} newValue={member.newMember} />
        : !!member.propertyChanges?.length && <ComparisonPropertyGrid rows={member.propertyChanges} />}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {[{ label: 'Previous member', value: member.oldMember, document: documents.oldDocument }, { label: 'Current member', value: member.newMember, document: documents.newDocument }].map(side =>
          <section key={side.label} aria-label={side.label} className="min-w-0">
            <h4 className="mb-2 text-xs font-semibold">{side.label}</h4>
            {side.value ? <div className="h-80"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={side.document} value={side.value} /></div>
              : <p className="text-xs text-theme-secondary">Not present</p>}
          </section>)}
      </div>
    </>}
  </OrderedItems>;
});

const MetadataComparison = memo(function MetadataComparison({ entity, ...documents }: { entity: L5XDiffMetadataEntity } & SourceDocuments) {
  const sides = [
    { label: 'Previous version', document: documents.oldDocument, value: entity.oldValue },
    { label: 'Current version', document: documents.newDocument, value: entity.newValue },
  ];
  return <>
    <SourceAttributeComparison {...documents}
      oldValue={entity.oldValue} newValue={entity.newValue} />
    {entity.target.kind === 'module' && (entity.propertyChanges?.some(change => change.property === 'connections')
      || entity.changeKind === 'added' || entity.changeKind === 'removed') && <ConnectionRpiComparison
      previous={(entity.oldValue as NormalizedModule | undefined)?.connections}
      current={(entity.newValue as NormalizedModule | undefined)?.connections} />}
    {entity.aoiDiff && <section aria-label="AOI declaration changes" className="space-y-2 text-xs">
      <div className="h-96 min-h-0"><TagChangeTable title="AOI parameter changes" pairs={(entity.aoiDiff.parameterDiffs ?? [])
        .map(diff => ({ previous: diff.oldParameter, current: diff.newParameter }))} {...documents} /></div>
      <div className="h-96 min-h-0"><TagChangeTable title="AOI local tag changes" pairs={(entity.aoiDiff.localTagDiffs ?? [])
        .map(diff => ({ previous: diff.oldTag, current: diff.newTag }))} {...documents} /></div>
    </section>}
    <DataTypeMemberChanges memberDiffs={entity.memberDiffs} {...documents} />
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      {sides.map(side => <section key={side.label} aria-label={side.label} className="min-w-0 space-y-3 rounded border border-theme-default p-3">
        <h3 className="text-xs font-semibold">{side.label}</h3>
        {side.value ? (entity.target.kind === 'module'
          ? <ModuleSourceDetails module={side.value as NormalizedModule} document={side.document} label={side.label} />
          : <div className="h-[28rem]"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={side.document} value={side.value} /></div>
        ) : <p className="text-xs text-theme-secondary">Not present</p>}
      </section>)}
    </div>
  </>;
});

export const EntityDiffInspector = memo(function EntityDiffInspector({ entity, ...documents }: { entity: Entity } & SourceDocuments) {
  const declaration = entity.kind !== 'metadata' && entity.kind !== 'task';
  return <section aria-label={`${entity.tab.title} comparison`} className={declaration
    ? 'flex h-full min-h-0 min-w-0 flex-col gap-4 overflow-hidden p-4 text-theme-primary'
    : 'h-full min-w-0 space-y-4 overflow-auto p-4 text-theme-primary'}>
    <header className="flex shrink-0 flex-wrap items-center gap-3 text-sm">
      <h2 className="font-semibold">{entity.tab.title}</h2>
      <span className={changeTone(entity.changeKind)}>{changeLabel(entity.changeKind)}</span>
    </header>
    {entity.kind === 'task' || (entity.kind === 'metadata' && entity.programDiff)
      ? <TaskProgramInspector entity={entity} {...documents} />
      : entity.kind === 'metadata' ? <MetadataComparison entity={entity} {...documents} />
      : entity.kind === 'parameter' ? <TagChangeTable title="Parameter changes" {...documents}
        pairs={[{ previous: entity.parameterDiff.oldParameter, current: entity.parameterDiff.newParameter }]} />
      : <TagChangeTable title={entity.kind === 'program-local-tags' ? 'Local tag changes' : 'Tag changes'} {...documents}
        pairs={(entity.kind === 'program-local-tags' ? entity.changedLocalTagDiffs : entity.changedTagDiffs)
          .map(diff => ({ previous: diff.oldTag, current: diff.newTag }))} />}
  </section>;
});
