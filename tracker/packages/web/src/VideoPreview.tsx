import React, { useEffect, useRef, useState } from 'react';

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const supportsCredentiallessIframe =
  typeof HTMLIFrameElement !== 'undefined' && 'credentialless' in HTMLIFrameElement.prototype;

export interface VideoPreviewProps {
  videoId: string;
  title: string;
  channelTitle?: string;
  skipWatchWarning: boolean;
  onSkipWatchWarningChange: (skip: boolean) => void;
  meta?: React.ReactNode;
}

export function VideoPreview({
  videoId,
  title,
  channelTitle,
  skipWatchWarning,
  onSkipWatchWarningChange,
  meta,
}: VideoPreviewProps) {
  const [showPlayer, setShowPlayer] = useState(false);
  const [confirmWatch, setConfirmWatch] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const thumbButtonRef = useRef<HTMLButtonElement>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<'open' | 'close' | null>(null);

  useEffect(() => {
    const target = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (target === 'open' && showPlayer) {
      playerRef.current?.focus();
    } else if (target === 'close' && !showPlayer) {
      thumbButtonRef.current?.focus();
    }
  }, [showPlayer]);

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
  const embedUrl = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}`;
  const credentiallessAttr = supportsCredentiallessIframe
    ? ({ credentialless: '' } as Record<string, string>)
    : undefined;

  const openPlayer = () => {
    pendingFocusRef.current = 'open';
    setShowPlayer(true);
  };

  const closePlayer = () => {
    pendingFocusRef.current = 'close';
    setShowPlayer(false);
    setConfirmWatch(false);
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
          <iframe
            className="video-embed"
            src={embedUrl}
            title={title}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            {...credentiallessAttr}
          />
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
          {!supportsCredentiallessIframe && (
            <p className="muted">
              Keep third-party cookie blocking enabled in your browser if you do not want embedded previews to affect your YouTube watch history.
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
