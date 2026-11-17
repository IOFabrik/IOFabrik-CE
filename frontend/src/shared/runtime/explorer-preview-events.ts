/** Repository invalidation retains loaded PLC reviews; project teardown closes them. */
export const EXPLORER_PREVIEWS_INVALIDATED_EVENT = 'iofabrik:explorer-previews-invalidated';
export const CLOSE_ALL_PREVIEW_TABS_EVENT = 'iofabrik:explorer-close-all-previews';

export interface ExplorerPreviewsInvalidated {
  repoPath: string;
  relativePath?: string;
}
