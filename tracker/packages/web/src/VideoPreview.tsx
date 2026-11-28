import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';

const supportsCredentiallessIframe =
  typeof HTMLIFrameElement !== 'undefined' && 'credentialless' in HTMLIFrameElement.prototype;

function buildEmbedUrl(videoId: string, widgetId: string): string {
  const params = new URLSearchParams({ enablejsapi: '1', widgetid: widgetId });
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)) {
    params.set('origin', window.location.origin);
  }
  return `${YOUTUBE_EMBED_ORIGIN}/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

function sendYouTubeMessage(targetWindow: Window, widgetId: string, message: Record<string, unknown>) {
  targetWindow.postMessage(
    JSON.stringify({ ...message, id: widgetId, channel: 'widget' }),
    YOUTUBE_EMBED_ORIGIN,
  );
}

function parseYouTubeEvent(data: unknown): Record<string, unknown> | null {
  let payload: unknown = data;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return payload as Record<string, unknown>;
}

function parseYouTubeErrorCode(record: Record<string, unknown>): number | null {
  if (record.event === 'onError' && typeof record.info === 'number') {
    return record.info;
  }
  if (
    (record.event === 'infoDelivery' || record.event === 'initialDelivery') &&
    record.info &&
    typeof record.info === 'object'
  ) {
    const info = record.info as Record<string, unknown>;
    if (typeof info.errorCode === 'number') return info.errorCode;
  }
  return null;
}

function describeYouTubeEmbedError(code: number): string | null {
  if (code === 100) {
    return 'This video is unavailable or private.';
  }
  if (code > 0) {
    return 'This video cannot be played in the embedded preview. Use Watch on YouTube below.';
  }
  return null;
}

export interface VideoPreviewProps {
  videoId: string;
  title: string;
  channelTitle?: string;
  skipWatchWarning: boolean;
  onSkipWatchWarningChange: (skip: boolean) => void;
  meta?: React.ReactNode;
}

export function VideoPreview(props: VideoPreviewProps) {
  return <VideoPreviewForVideo key={props.videoId} {...props} />;
}

function VideoPreviewForVideo({
  videoId,
  title,
  channelTitle,
  skipWatchWarning,
  onSkipWatchWarningChange,
  meta,
}: VideoPreviewProps) {
  const [showPlayer, setShowPlayer] = useState(false);
  const [embedError, setEmbedError] = useState<string | null>(null);
  const [confirmWatch, setConfirmWatch] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const thumbButtonRef = useRef<HTMLButtonElement>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const pendingFocusRef = useRef<'open' | 'close' | null>(null);
  const widgetId = useId();

  useEffect(() => {
    const target = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (target === 'open' && showPlayer) {
      playerRef.current?.focus();
    } else if (target === 'close' && !showPlayer) {
      thumbButtonRef.current?.focus();
    }
  }, [showPlayer]);

  useLayoutEffect(() => {
    if (!showPlayer || embedError) return;
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE_EMBED_ORIGIN) return;
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;
      const payload = parseYouTubeEvent(event.data);
      if (!payload) return;
      if (payload.event === 'readyToListen') {
        // The widget can start listening after the iframe's load event.
        sendYouTubeMessage(iframeWindow, widgetId, { event: 'listening' });
        return;
      }
      if (payload.event === 'onReady') {
        sendYouTubeMessage(iframeWindow, widgetId, {
          event: 'command',
          func: 'addEventListener',
          args: ['onError'],
        });
        return;
      }
      const errorCode = parseYouTubeErrorCode(payload);
      if (errorCode === null) return;
      const message = describeYouTubeEmbedError(errorCode);
      if (message) {
        if (document.activeElement === iframeRef.current) {
          playerRef.current?.focus();
        }
        setEmbedError(message);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [showPlayer, embedError, widgetId]);

  const isPlayable = YOUTUBE_VIDEO_ID_RE.test(videoId);
  if (!isPlayable) {
    return (
      <div className="video-preview">
        <div>
          <strong>{title}</strong>
          {channelTitle && <span className="muted"> · {channelTitle}</span>}
          {meta}
        </div>
      </div>
    );
  }

  const youtubeUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  const thumbnailUrl = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;
  const embedUrl = buildEmbedUrl(videoId, widgetId);
  const credentiallessAttr = supportsCredentiallessIframe
    ? ({ credentialless: '' } as Record<string, string>)
    : undefined;

  const openPlayer = () => {
    pendingFocusRef.current = 'open';
    setEmbedError(null);
    setShowPlayer(true);
  };

  const closePlayer = () => {
    pendingFocusRef.current = 'close';
    setShowPlayer(false);
    setEmbedError(null);
    setConfirmWatch(false);
  };

  const handleIframeLoad = (event: React.SyntheticEvent<HTMLIFrameElement>) => {
    const targetWindow = event.currentTarget.contentWindow;
    if (targetWindow) sendYouTubeMessage(targetWindow, widgetId, { event: 'listening' });
  };

  return (
    <div className="video-preview">
      <div className="video-header">
        {!showPlayer && (
          <button
            ref={thumbButtonRef}
            type="button"
            className="thumb-button"
            aria-label={`Preview ${title}`}
            onClick={openPlayer}
          >
            <img
              className="video-thumb"
              src={thumbnailUrl}
              alt=""
              loading="lazy"
              width={160}
              height={90}
            />
            <span className="play-badge" aria-hidden="true">
              <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">
                <polygon points="5,3 14,8 5,13" />
              </svg>
            </span>
          </button>
        )}
        <div className="video-summary">
          <strong>{title}</strong>
          {channelTitle && <span className="muted"> · {channelTitle}</span>}
          {meta}
        </div>
      </div>

      {showPlayer && (
        <div className="video-player" role="group" aria-label={`Preview for ${title}`} tabIndex={-1} ref={playerRef}>
          {embedError ? (
            <div className="notice" role="status">{embedError}</div>
          ) : (
            <iframe
              ref={iframeRef}
              className="video-embed"
              src={embedUrl}
              title={title}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              onLoad={handleIframeLoad}
              {...credentiallessAttr}
            />
          )}
          <div className="actions">
            <button type="button" onClick={closePlayer}>
              Hide preview
            </button>
            {skipWatchWarning ? (
              <a className="button" href={youtubeUrl} target="_blank" rel="noopener noreferrer">
                Watch on YouTube
              </a>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setDontShowAgain(false);
                  setConfirmWatch(true);
                }}
              >
                Watch on YouTube
              </button>
            )}
          </div>
          {!embedError && (
            <p className="muted">
              {!supportsCredentiallessIframe &&
                'Keep third-party cookie blocking enabled if you do not want embedded previews to affect your watch history. '}
              Links inside the YouTube player open YouTube directly and may add to your YouTube watch history.
            </p>
          )}
          {confirmWatch && !skipWatchWarning && (
            <div className="notice" role="alert">
              <p>Watching this video on YouTube will add it to your YouTube watch history (if you are signed in).</p>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={dontShowAgain}
                  onChange={(e) => setDontShowAgain(e.target.checked)}
                />
                Don’t show this warning again
              </label>
              <div className="actions">
                <a
                  className="button primary"
                  href={youtubeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    if (dontShowAgain) onSkipWatchWarningChange(true);
                    setConfirmWatch(false);
                  }}
                >
                  Continue to YouTube
                </a>
                <button type="button" onClick={() => setConfirmWatch(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
