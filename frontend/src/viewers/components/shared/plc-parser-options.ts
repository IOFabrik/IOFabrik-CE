// Match Go's maxViewerBytes and maxWorkingPreviewFiles. Keep the parser's XML node and depth guards.
export const plcParserOptions = { resourceLimits: { maxSourceBytes: 150_000_000, maxFiles: 10_000 } } as const;
