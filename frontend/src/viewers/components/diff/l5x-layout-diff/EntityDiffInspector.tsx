import { memo, useMemo } from 'react';
import { SourceAttributeInspector } from 'ladder-visualizer';
import { TagChangeTable } from './TagChangeTable';
import { pairDeclarations } from './tag-diff-rows';
import OrderedItems from '../../file/l5x/OrderedItems';
import { resolveMetadataTarget } from '../../file/l5x/metadata-model';
import type { L5XDiffAggregateChangeKind, L5XDiffMetadataEntity, L5XDiffRenderableEntity } from './types';
import { TaskProgramInspector } from './TaskProgramInspector';

import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';

type Entity = Exclude<L5XDiffRenderableEntity, { kind: 'routine' | 'navigation' }>;
const changeTone = (kind: L5XDiffAggregateChangeKind) => kind === 'added' ? 'text-theme-added'
  : kind === 'removed' ? 'text-theme-removed' : 'text-theme-modified';
const changeLabel = (kind: L5XDiffAggregateChangeKind) => kind === 'mixed' ? 'Changed' : kind.charAt(0).toUpperCase() + kind.slice(1);

const MetadataComparison = memo(function MetadataComparison({ entity, ...documents }: { entity: L5XDiffMetadataEntity } & SourceDocuments) {
  const sides = useMemo(() => [
    { label: 'Previous version', document: documents.oldDocument, controller: entity.oldController },
    { label: 'Current version', document: documents.newDocument, controller: entity.newController },
  ].map(side => ({ ...side, model: side.controller ? resolveMetadataTarget(side.controller, entity.target) : null })), [entity, documents.oldDocument, documents.newDocument]);
  return <>
    <SourceAttributeComparison {...documents}
      oldValue={sides[0].model?.value} newValue={sides[1].model?.value} />
    {entity.aoiDiff && <section aria-label="AOI declaration summary" className="space-y-2 text-xs">
      {[['Parameters', entity.aoiDiff.parameterSummary], ['Local tags', entity.aoiDiff.localTagSummary]].map(([label, summary]) =>
        typeof summary === 'object' && summary && <p key={String(label)}>
          {String(label)}: {summary.added} added, {summary.removed} removed, {summary.modified} modified
        </p>)}
      <TagChangeTable title="AOI parameter changes" pairs={pairDeclarations(entity.aoiDiff.oldAOI?.parameters, entity.aoiDiff.newAOI?.parameters)} {...documents} />
      <TagChangeTable title="AOI local tag changes" pairs={pairDeclarations(entity.aoiDiff.oldAOI?.localTags, entity.aoiDiff.newAOI?.localTags)} {...documents} />
    </section>}
    {!!entity.memberDiffs?.length && <OrderedItems items={entity.memberDiffs} label="Changed members"
      summary={member => <span className={changeTone(member.kind)}>{member.name}: {changeLabel(member.kind)}</span>}>
      {member => <>
        <SourceAttributeComparison {...documents} oldValue={member.oldMember} newValue={member.newMember} />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {[{ label: 'Previous member', value: member.oldMember, document: documents.oldDocument }, { label: 'Current member', value: member.newMember, document: documents.newDocument }].map(side =>
            <section key={side.label} aria-label={side.label} className="min-w-0">
              <h4 className="mb-2 text-xs font-semibold">{side.label}</h4>
              {side.value ? <div className="h-80"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={side.document} value={side.value} /></div>
                : <p className="text-xs text-theme-secondary">Not present</p>}
            </section>)}
        </div>
      </>}
    </OrderedItems>}
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      {sides.map(side => <section key={side.label} aria-label={side.label} className="min-w-0 space-y-3 rounded border border-theme-default p-3">
        <h3 className="text-xs font-semibold">{side.label}</h3>
        {side.controller && side.model ? (
          <div className="h-[28rem]"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={side.document} value={side.model.value} /></div>
        ) : <p className="text-xs text-theme-secondary">Not present</p>}
      </section>)}
    </div>
  </>;
});

export const EntityDiffInspector = memo(function EntityDiffInspector({ entity, ...documents }: { entity: Entity } & SourceDocuments) {
  return <section aria-label={`${entity.tab.title} comparison`} className="h-full min-w-0 space-y-4 overflow-auto p-4 text-theme-primary">
    <header className="flex flex-wrap items-center gap-3 text-sm">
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
