import React from 'react';

export function TrackerGuide() {
  return (
    <>
      <div className="page-intro">
        <h1>Tracker guide</h1>
        <p>Set up a record of your YouTube listening and tailor it to how you study.</p>
      </div>
      <section className="panel">
        <h2>Export your YouTube data</h2>
        <ol>
          <li>Open <a href="https://takeout.google.com/">Google Takeout</a> with the Google account you use to watch YouTube.</li>
          <li>Deselect all products, then select <strong>YouTube and YouTube Music</strong>. Under <strong>All YouTube data included</strong>, keep <strong>history</strong>, <strong>playlists</strong>, and <strong>subscriptions</strong> selected.</li>
          <li>Under <strong>Multiple formats</strong>, choose <strong>JSON</strong> for history. Playlists and subscriptions export as CSV.</li>
          <li>Choose <strong>Next step</strong>, create a one-time export, and download and extract the archive when it is ready.</li>
          <li>Set up the channels and playlists you care about first, then import watch history in <a href="#import">Import</a>:
            <ul>
              <li><strong>Channels:</strong> Add channels by their YouTube channel ID (<code>UC…</code>) in <a href="#settings">Settings</a> — on YouTube, open the channel page → <strong>More</strong> in the description → <strong>Share channel</strong> → <strong>Copy channel ID</strong> — or preview <code>subscriptions/subscriptions.csv</code> with <strong>Google Takeout Subscriptions CSV</strong>, select only the channels you study with, and label their languages during import.</li>
              <li><code>playlists/*.csv</code> (custom study playlists or <code>Liked videos.csv</code> when included) — choose <strong>Google Takeout Playlist CSV</strong> or <strong>Google Takeout Liked Videos CSV</strong> to import all videos in those playlists.</li>
              <li><code>history/watch-history.json</code> — choose <strong>Google Takeout Watch History JSON</strong>. Tracker imports only watched entries matching your tracked channels or videos already in your imported playlists, skipping unrelated history.</li>
            </ul>
          </li>
        </ol>
        <p>Check <a href="#progress">Progress</a> for time by language. In <a href="#library">Library</a>, fill in missing languages and credited minutes or exclude videos outside your study routine. Takeout entries arrive without duration or language.</p>
        <p><a href="https://support.google.com/accounts/answer/3024190?hl=en">Google’s export instructions</a></p>
      </section>
      <section className="panel">
        <h2>Configure your workflow</h2>
        <ul>
          <li><strong>Watch history:</strong> Import Takeout periodically to add new activity. The preview shows records that match earlier imports.</li>
          <li><strong>Curated videos:</strong> Import Takeout playlist CSVs (works for private study playlists and avoids the 1,000-video ratings API cap), a public playlist API export, or ratings exports. Playlist addition dates can be used as estimated completion dates.</li>
          <li><strong>Channels:</strong> Add channels by their channel ID (<code>UC…</code>) in <a href="#settings">Settings</a> (open the channel on YouTube → <strong>More</strong> → <strong>Share channel</strong> → <strong>Copy channel ID</strong>), or preview <code>subscriptions.csv</code> from Takeout to pick only the channels you study with and label their languages.</li>
          <li><strong>Counting rules:</strong> In <a href="#settings">Settings</a>, choose your time zone for assigning videos to calendar days and configure which evidence counts a video (such as watch history alone, watch history + like, playlist additions, or dislikes). Preview the effect before applying either change.</li>
          <li><strong>Review:</strong> In <a href="#library">Library</a>, resolve conflicting dates and adjust each video’s language, credited minutes, or inclusion. Full video durations are estimates of listening time.</li>
          <li><strong>Multiple devices:</strong> Open <a href="#settings">Settings</a> for encrypted backups, relay sync, and pairing.</li>
        </ul>
      </section>
      <section className="panel">
        <h2>Set up YouTube API credentials</h2>
        <p>Takeout works without API credentials. For API-based workflows, use your credentials in your own export tool and bring the resulting JSON to Tracker.</p>
        <ol>
          <li>Create or select a project in <a href="https://console.cloud.google.com/">Google Cloud Console</a>. In the API Library, enable <strong>YouTube Data API v3</strong>.</li>
          <li>For public playlist data, open <strong>APIs &amp; Services → Credentials</strong> and choose <strong>Create credentials → API key</strong>. Restrict the key to YouTube Data API v3 and set an application restriction appropriate to your export tool.</li>
          <li>For your personal likes or dislikes, configure an OAuth consent screen and create an OAuth client for your export tool. Authorize your account and use <code>videos.list</code> with <code>myRating</code> set to <code>like</code> or <code>dislike</code>. Include the <code>snippet</code> and <code>contentDetails</code> parts and collect all available pages.</li>
        </ol>
        <details>
          <summary>JSON formats Tracker accepts</summary>
          <ul>
            <li><strong>Ratings:</strong> Use the matching likes or dislikes source and import an object with the combined <code>items</code> array. Keep <code>pageInfo.totalResults</code> when available, and include <code>nextPageToken</code> if pages are still missing.</li>
            <li><strong>Public playlist:</strong> Use <code>playlistItems.list</code> with <code>part=snippet</code> and your playlist ID. Map <code>snippet.resourceId.videoId</code> to <code>videoId</code>, <code>snippet.title</code> to <code>title</code>, and <code>snippet.publishedAt</code> to <code>addedAt</code>. Import the combined array or an object with <code>playlistId</code> and <code>items</code>.</li>
            <li><strong>Extension history:</strong> Import an array or an object with <code>items</code>. Each record needs a <code>videoId</code> and can include <code>title</code>, <code>timestamp</code>, and <code>durationText</code>.</li>
          </ul>
        </details>
        <p><a href="https://developers.google.com/youtube/data/guides/authentication">Google’s credential setup guide</a> · <a href="https://developers.google.com/youtube/data/reference/rest/v3/videos/list">Ratings API reference</a> · <a href="https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/list">Playlist API reference</a></p>
      </section>
    </>
  );
}
