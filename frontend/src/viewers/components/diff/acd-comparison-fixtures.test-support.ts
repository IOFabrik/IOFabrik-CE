import { createHash } from 'node:crypto';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';

export const contentRoot = 'RSLogix5000Content';
export const descriptorPath = `${contentRoot}/Programs/P/P.xml`;
export const routinePath = `${contentRoot}/Programs/P/Routines/Logic.xml`;
export const stPath = `${contentRoot}/Programs/P/Routines/Logic.st`;
export const tagPath = `${contentRoot}/Tags/Value.xml`;
export const brokenPath = `${contentRoot}/Tags/Broken.xml`;
const optionsPath = `${contentRoot}/export-options.yaml`;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Controlled transport fixture. Backend source/signature verification is mocked explicitly. */
export function revision(value: number, sourcePath = 'Projects/Plant.ACD', extra: Record<string, string> = {}) {
  const files = {
    [`${contentRoot}/${contentRoot}.xml`]: '<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs/><Tags/><DataTypes/><AddOnInstructionDefinitions/></Controller></RSLogix5000Content>',
    [optionsPath]: 'schema_version: 2\nserialization_format: Xml\nxml_attribute_per_line: false\nomit_export_date: true\nunsafe_skip_dependency_check: false\n',
    [descriptorPath]: '<Program Name="P"><Tags/><Routines/></Program>',
    [routinePath]: '<Routine Name="Logic" Type="ST"><STContent/></Routine>',
    [stPath]: `Value := ${value};\n`,
    [tagPath]: `<Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="${value}"/></Data></Tag>`,
    '.gitattributes': '* -text\n',
    ...extra,
  };
  const sourceSha256 = hash(`Controlled ACD ${value}`);
  const manifest = JSON.stringify({ schemaVersion: 2, fixture: { testGenerated: true },
    source: { path: sourcePath, sizeBytes: 16, sha256: sourceSha256 },
    generator: { helperVersion: 'controlled', vendorRevision: '923a9675a53637515c8a5088ff7eed41a9b3eb82', formatVersion: 2,
      configurationSha256: hash(files[optionsPath]) },
    files: Object.entries(files).map(([path, content]) => ({ path, sizeBytes: Buffer.byteLength(content), sha256: hash(content) })),
  });
  return {
    state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, status: 'verified', revision: `captured-${value}`, sourcePath,
    previewPath: sourcePath.replace(/\.acd$/i, '.preview'), sourceSha256, sourceSizeBytes: 16, manifestSha256: hash(manifest), error: '',
    files: Object.entries({ ...files, 'manifest.json': manifest }).map(([path, content]) => ({ path, size: Buffer.byteLength(content), contentBase64: Buffer.from(content).toString('base64') })),
  };
}

/** Captured unified patch for these controlled text originals. No viewer reread is needed. */
export function capturedFixturePatch(previous: string, current: string, path: string, oldPath = path) {
  if (previous === current) return '';
  const lines = (value: string) => value ? value.replace(/\n$/, '').split('\n') : [];
  const before = lines(previous), after = lines(current);
  return `diff --git a/${oldPath} b/${path}\n--- a/${oldPath}\n+++ b/${path}\n@@ -${before.length ? 1 : 0},${before.length} +${after.length ? 1 : 0},${after.length} @@\n`
    + [...before.map(line => '-' + line), ...after.map(line => '+' + line)].join('\n') + '\n';
}

export function capture(previous = revision(1), current = revision(2), subjects = [stPath, tagPath]) {
  const files = subjects.map(path => ({ path: `${current.previewPath}/${path}`, name: path.split('/').pop()!, status: 'modified', oldPath: '' }));
  const text = (side: typeof previous, path: string) => {
    const relative = path.startsWith(`${side.previewPath}/`) ? path.slice(side.previewPath.length + 1) : undefined;
    const file = side.files.find(file => file.path === relative);
    return { state: file ? 'present' : 'absent', sourceKind: file ? ComparisonSourceKind.ComparisonSourceFile : ComparisonSourceKind.ComparisonSourceAbsent,
      path, revision: side.revision,
      content: file ? Buffer.from(file.contentBase64, 'base64').toString('utf8') : '', error: '' };
  };
  return {
    identity: `pair:${previous.sourcePath}:${current.sourcePath}`, oldRevision: previous, newRevision: current, files,
    fileDiffs: files.map(file => ({ file, oldRevision: text(previous, file.path), newRevision: text(current, file.path),
      oldContentBase64: Buffer.from(text(previous, file.path).content).toString('base64'),
      newContentBase64: Buffer.from(text(current, file.path).content).toString('base64'),
      fileDiff: { path: file.path, oldPath: '', status: file.status, rawDiff: capturedFixturePatch(text(previous, file.path).content, text(current, file.path).content, file.path), binary: false, hasError: false, error: '' } })),
    hasError: false, error: '',
  };
}
