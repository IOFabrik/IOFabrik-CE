/** Produce one unified hunk from the small captured prototype fixtures. */
export function fixturePatch(before: string, after: string): string {
  if (before === after) return '';
  const oldLines = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newLines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const commonLengths = Array.from({ length: oldLines.length + 1 }, () => new Uint32Array(newLines.length + 1));
  for (let oldIndex = oldLines.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newLines.length - 1; newIndex >= 0; newIndex -= 1) {
      commonLengths[oldIndex][newIndex] = oldLines[oldIndex] === newLines[newIndex]
        ? 1 + commonLengths[oldIndex + 1][newIndex + 1]
        : Math.max(commonLengths[oldIndex + 1][newIndex], commonLengths[oldIndex][newIndex + 1]);
    }
  }

  const lines: { prefix: ' ' | '+' | '-'; content: string }[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldLines.length || newIndex < newLines.length) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      lines.push({ prefix: ' ', content: oldLines[oldIndex] });
      oldIndex += 1;
      newIndex += 1;
    } else if (oldIndex < oldLines.length && (newIndex === newLines.length
      || commonLengths[oldIndex + 1][newIndex] >= commonLengths[oldIndex][newIndex + 1])) {
      lines.push({ prefix: '-', content: oldLines[oldIndex] });
      oldIndex += 1;
    } else {
      lines.push({ prefix: '+', content: newLines[newIndex] });
      newIndex += 1;
    }
  }

  const first = lines.findIndex(line => line.prefix !== ' ');
  let end = lines.length;
  while (lines[end - 1]?.prefix === ' ') end -= 1;
  const start = Math.max(0, first - 3);
  const visible = lines.slice(start, end + 3);
  const oldCount = visible.filter(line => line.prefix !== '+').length;
  const newCount = visible.filter(line => line.prefix !== '-').length;
  return [
    'diff --git a/captured b/captured', '--- a/captured', '+++ b/captured',
    `@@ -${oldCount ? start + 1 : start},${oldCount} +${newCount ? start + 1 : start},${newCount} @@`,
    '',
  ].join('\n') + visible.map(({ prefix, content }) => content.endsWith('\n')
    ? prefix + content
    : `${prefix}${content}\n\\ No newline at end of file\n`).join('');
}
