import { useState } from 'react';
import type { BackgroundMediaState, FileEntry, OpenMode } from '../../shared/types';
import type { MediaPlaybackSnapshot } from './MediaPlayer';

export function usePreviewWindows() {
  const [previews, setPreviews] = useState<Array<{
    id: string;
    focus: number;
    sessionId: string;
    entry: FileEntry;
    mode: OpenMode;
    initialMediaState?: Partial<MediaPlaybackSnapshot> | null;
  }>>([]);
  const previewBlocking = !window.portsideDesktop && previews.length > 0;
  const [quickLookTarget, setQuickLookTarget] = useState<{
    sessionId: string;
    entry: FileEntry;
  } | null>(null);
  const [backgroundMedia, setBackgroundMedia] = useState<BackgroundMediaState | null>(null);
  return { previews, setPreviews, previewBlocking, quickLookTarget, setQuickLookTarget, backgroundMedia, setBackgroundMedia };
}
