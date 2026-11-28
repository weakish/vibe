import React, { useState } from 'react';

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

  return (
    <div className="video-preview">
      <div className="video-header">
        <button
          type="button"
          className="thumb-button"
          aria-label={showPlayer ? `Hide preview for ${title}` : `Preview ${title}`}
          onClick={() => setShowPlayer((open) => !open)}
        >
          <img
            className="video-thumb"
            src={thumbnailUrl}
            alt=""
            loading="lazy"
            width={160}
            height={90}
          />
        </button>
        <div className="video-summary">
          <strong>{title}</strong>
          {channelTitle && <span className="muted"> · {channelTitle}</span>}
          {meta}
          <div className="actions">
            <button type="button" onClick={() => setShowPlayer((open) => !open)}>
              {showPlayer ? 'Hide preview' : 'Preview video'}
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
        </div>
      </div>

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

      {showPlayer && (
        <div className="video-player">
          <iframe
            className="video-embed"
            src={embedUrl}
            title={title}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            {...credentiallessAttr}
          />
          {!supportsCredentiallessIframe && (
            <p className="muted">
              Keep third-party cookie blocking enabled in your browser if you do not want embedded previews to affect your YouTube watch history.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
