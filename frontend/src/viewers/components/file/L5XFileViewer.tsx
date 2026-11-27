import { lazy, memo } from 'react';
import type { ViewerProps } from '../../registry/viewer-registry';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import PlcModeViewer from '../shared/PlcModeViewer';
import TextViewer from './TextViewer';

const L5XViewer = lazy(() => import('./L5XViewer'));

function L5XFileViewer(props: ViewerProps): JSX.Element {
  return (
    <PlcModeViewer
      key={props.filePath}
      filePath={props.filePath}
      showLoadingProgress={isPreviewProgressFile(props.filePath)}
      pretty={(onShowRaw, onParserNoticesChange, onShowPretty) => <L5XViewer {...props} onShowRaw={onShowRaw} onParserNoticesChange={onParserNoticesChange} onShowPretty={onShowPretty} />}
      raw={<TextViewer {...props} />}
    />
  );
}

export default memo(L5XFileViewer);
