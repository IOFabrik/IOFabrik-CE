import { memo, useCallback, useMemo, useState, type CSSProperties } from 'react';
import { ConfigurationTable, TagTable, type ColumnDefinition, SourceAttributeInspector, type NormalizedTag } from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import DeclarationView from '../../file/l5x/DeclarationView';
import OrderedItems from '../../file/l5x/OrderedItems';
import { findL5XSourceElement } from '../../shared/l5x-document';
import { resolveMetadataTarget } from '../../file/l5x/metadata-model';
import type { L5XDiffAggregateChangeKind, L5XDiffMetadataEntity, L5XDiffRenderableEntity } from './types';
import { TaskProgramInspector } from './TaskProgramInspector';

import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';

type Entity = Exclude<L5XDiffRenderableEntity, { kind: 'routine' }>;
type TagsEntity = Extract<Entity, { kind: 'controller-tags' | 'program-tags' }>;
const changeTone = (kind: L5XDiffAggregateChangeKind) => kind === 'added' ? 'text-theme-added'
  : kind === 'removed' ? 'text-theme-removed' : 'text-theme-modified';
const changeLabel = (kind: L5XDiffAggregateChangeKind) => kind === 'mixed' ? 'Changed' : kind.charAt(0).toUpperCase() + kind.slice(1);

const TagComparison = memo(function TagComparison({ entity, ...documents }: { entity: TagsEntity } & SourceDocuments) {
  const [selection, setSelection] = useState<string | null>(null);
  const diffs = useMemo(() => new Map(entity.changedTagDiffs.map(diff => [diff.name, diff])), [entity.changedTagDiffs]);
  const columns = useMemo<ColumnDefinition<NormalizedTag>[]>(() => [
    { key: 'diffKind', header: 'Change', sortKey: 'name', render: tag => {
      const diff = diffs.get(tag.name);
      return diff ? <span className={changeTone(diff.kind)}>{changeLabel(diff.kind)}</span> : null;
    } },
    { key: 'inspectChanges', header: 'Details', sortable: false, render: tag => diffs.has(tag.name)
      ? <Button variant="ghost" size="sm" aria-label={`Inspect changes for ${tag.name}`}
        onClick={() => setSelection(tag.name)}>Inspect changes</Button> : null },
    { key: 'propertyChanges', header: 'Changed Fields', sortKey: 'name',
      render: tag => diffs.get(tag.name)?.propertyChanges?.map(change => change.property).join(', ') || '-' },
  ], [diffs]);
  const rowStyle = useCallback((tag: NormalizedTag): CSSProperties | undefined => {
    const kind = diffs.get(tag.name)?.kind;
    return kind ? { '--table-cell-bg': `var(--color-${kind}-bg)` } as CSSProperties : undefined;
  }, [diffs]);
  const select = useCallback((tag: NormalizedTag) => setSelection(diffs.has(tag.name) ? tag.name : null), [diffs]);
  const sides = useMemo(() => [
    { label: 'Previous version', tags: entity.oldTags.filter(tag => diffs.has(tag.name)), catalog: entity.oldDataTypes },
    { label: 'Current version', tags: entity.newTags.filter(tag => diffs.has(tag.name)), catalog: entity.newDataTypes },
  ], [entity, diffs]);
  const selected = selection ? diffs.get(selection) : undefined;
  return <>
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      {sides.map(side => <section key={side.label} aria-label={side.label} className="flex h-96 min-w-0 flex-col gap-2">
        <h3 className="text-xs font-semibold">{side.label}</h3>
        <TagTable tags={side.tags} dataTypes={side.catalog} extraColumns={columns} getRowStyle={rowStyle}
          onTagSelect={select} className="min-h-0 flex-1" />
      </section>)}
    </div>
    {selected ? <section aria-label={`${selected.name} changed fields`}>
      <h3 className="mb-2 text-xs font-semibold">{selected.name}: {changeLabel(selected.kind)}</h3>
      <SourceAttributeComparison {...documents} oldValue={selected.oldTag} newValue={selected.newTag} />
      {[selected.oldTag, selected.newTag].some(tag => tag?.data?.some(data => data.values.some(value => value.kind === 'configuration'))) &&
        <ConfigurationTable previousData={selected.oldTag?.data} data={selected.newTag?.data} compare />}
    </section> : <p className="text-xs text-theme-secondary">Select a tag to inspect its changed fields.</p>}
  </>;
});

const MetadataComparison = memo(function MetadataComparison({ entity, ...documents }: { entity: L5XDiffMetadataEntity } & SourceDocuments) {
  const sides = useMemo(() => [
    { label: 'Previous version', document: documents.oldDocument, controller: entity.oldController, aoi: entity.aoiDiff?.oldAOI },
    { label: 'Current version', document: documents.newDocument, controller: entity.newController, aoi: entity.aoiDiff?.newAOI },
  ].map(side => ({ ...side, model: side.controller ? resolveMetadataTarget(side.controller, entity.target) : null })), [entity, documents.oldDocument, documents.newDocument]);
  return <>
    <SourceAttributeComparison {...documents}
      oldValue={sides[0].model?.value} newValue={sides[1].model?.value} />
    {entity.aoiDiff && <section aria-label="AOI declaration summary" className="space-y-2 text-xs">
      {[['Parameters', entity.aoiDiff.parameterSummary], ['Local tags', entity.aoiDiff.localTagSummary]].map(([label, summary]) =>
        typeof summary === 'object' && summary && <p key={String(label)}>
          {String(label)}: {summary.added} added, {summary.removed} removed, {summary.modified} modified
        </p>)}
      <p className="text-theme-secondary">{entity.changeKind === 'modified' ? 'Declaration changes are reported as counts. ' : ''}Inspect the previous and current declarations below for their values and defaults.</p>
    </section>}
    {!!entity.memberDiffs?.length && <OrderedItems items={entity.memberDiffs} label="Changed members"
      summary={member => <span className={changeTone(member.kind)}>{member.name}: {changeLabel(member.kind)}</span>}>
      {member => <>
        <SourceAttributeComparison {...documents} oldValue={member.oldMember} newValue={member.newMember} />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {[{ label: 'Previous member', value: member.oldMember, document: documents.oldDocument }, { label: 'Current member', value: member.newMember, document: documents.newDocument }].map(side =>
            <section key={side.label} aria-label={side.label} className="min-w-0">
              <h4 className="mb-2 text-xs font-semibold">{side.label}</h4>
              {side.value ? <div className="h-80"><SourceAttributeInspector document={side.document} value={side.value} initialPath={findL5XSourceElement(side.document, side.value)?.sourcePath} /></div>
                : <p className="text-xs text-theme-secondary">Not present</p>}
            </section>)}
        </div>
      </>}
    </OrderedItems>}
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      {sides.map(side => <section key={side.label} aria-label={side.label} className="min-w-0 space-y-3 rounded border border-theme-default p-3">
        <h3 className="text-xs font-semibold">{side.label}</h3>
        {side.controller && side.model ? <>
          <div className="h-[28rem]"><SourceAttributeInspector document={side.document} value={side.model.value} /></div>
          {side.aoi && <>
            <h4 className="text-xs font-semibold">Parameters</h4>
            <DeclarationView document={side.document} declarations={side.aoi.parameters} catalog={side.controller.dataTypeCatalog ?? side.controller.dataTypes} />
            <h4 className="text-xs font-semibold">Local tags</h4>
            <DeclarationView document={side.document} declarations={side.aoi.localTags} catalog={side.controller.dataTypeCatalog ?? side.controller.dataTypes} />
          </>}
        </> : <p className="text-xs text-theme-secondary">Not present</p>}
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
    {entity.kind === 'task' || entity.kind === 'parameter' || (entity.kind === 'metadata' && entity.programDiff)
      ? <TaskProgramInspector entity={entity} {...documents} />
      : entity.kind === 'metadata' ? <MetadataComparison entity={entity} {...documents} />
      : entity.kind === 'program-local-tags' ? <OrderedItems items={entity.changedLocalTagDiffs} label="Changed local tags"
        summary={tag => <span className={changeTone(tag.kind)}>{tag.name}: {changeLabel(tag.kind)}</span>}>
        {tag => <>
          <SourceAttributeComparison {...documents} oldValue={tag.oldTag} newValue={tag.newTag} />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {[{ label: 'Previous version', declaration: tag.oldTag, catalog: entity.oldDataTypes, document: documents.oldDocument },
              { label: 'Current version', declaration: tag.newTag, catalog: entity.newDataTypes, document: documents.newDocument }].map(side =>
              <section key={side.label} aria-label={side.label} className="min-w-0 space-y-2">
                <h3 className="text-xs font-semibold">{side.label}</h3>
                {side.declaration ? <DeclarationView document={side.document} declarations={[side.declaration]} catalog={side.catalog} />
                  : <p className="text-xs text-theme-secondary">Not present</p>}
              </section>)}
          </div>
        </>}
      </OrderedItems> : <TagComparison entity={entity} {...documents} />}
  </section>;
});
