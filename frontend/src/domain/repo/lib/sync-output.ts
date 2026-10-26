function stripTerminalFormatting(output: string): string {
  return output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

/** Render Git's rewritten progress lines as readable, read-only log text. */
export function formatSyncOutput(output: string): string {
  return stripTerminalFormatting(output)
    .split(/\r?\n/)
    .map((line) => {
      const frames = line.replace(/\r+$/, '').split('\r');
      return frames[frames.length - 1];
    })
    .join('\n');
}

/** Normalize only incoming output and the unfinished line during live updates. */
export function createSyncOutput(): (chunk: string) => string {
  let completed = '';
  let pending = '';
  return (chunk) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) completed += `${formatSyncOutput(line)}\n`;
    pending = stripTerminalFormatting(pending);
    const lastLine = formatSyncOutput(pending);
    // Retain a trailing return so the next chunk can overwrite the current line.
    pending = lastLine + (pending.endsWith('\r') ? '\r' : '');
    return completed + lastLine;
  };
}
