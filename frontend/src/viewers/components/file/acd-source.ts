import type { VerifiedExplodedPreviewSource } from 'ladder-visualizer';

/** The app can bind selected bridge reads to the selected view's lifetime. */
export type CapturedACDSource = VerifiedExplodedPreviewSource & {
  withSignal?: (signal: AbortSignal) => VerifiedExplodedPreviewSource;
};
