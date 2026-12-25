import { resolve } from 'node:path';
import { loadViewerExports } from './viewer-bridge.mjs';

/** Load the selected viewer's real parsers, schema and bounded video index in an operator process. */
export async function videoFrameTools(viewerRoot, scratch) {
  return loadViewerExports({
    viewerRoot,
    outfile: resolve(scratch, 'viewer-video-tools.mjs'),
    transport: 'anonymous-fetch',
    cacheBust: true,
    exports: {
      'src/utils/manifestValidation.ts': ['validateColmapManifest'],
      'src/parsers/cameras.ts': ['parseCamerasBinary'],
      'src/parsers/images.ts': ['parseImagesBinary'],
      'src/dataset/video/videoInput.ts': ['createVideoInput', 'readVideoTrack'],
      'src/dataset/video/videoFrameSelection.ts': ['indexVideoTrack'],
      'src/dataset/video/encodedVideoWindow.ts': ['readEncodedVideoWindow'],
    },
    extraContents: "export { EncodedPacketSink } from 'mediabunny';",
  });
}
