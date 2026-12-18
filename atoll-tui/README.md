# Atoll TUI

Run a single-user Atoll instance and operate it from a terminal. The server stores the instance’s identity and data locally. The terminal client lets you compose posts, follow peers, read threads, manage groups, and review notifications. Federation speaks Atoll’s JSON protocol over HTTPS. [Atoll protocol](https://github.com/jysperm/Atoll/blob/main/PROTOCOL.md)

## Run locally

Use Python 3.12 or newer on Linux or macOS and a terminal with curses support. Run these commands from `atoll-tui`.

```sh
python3 -m venv "$HOME/.local/share/atoll-venv"
. "$HOME/.local/share/atoll-venv/bin/activate"
python3 -m pip install -r requirements.txt
python3 atoll.py serve --domain alice.example --name Alice \
  --data "$HOME/.local/share/atoll"
```

Open a second terminal and run the client with the same data directory.

```sh
. "$HOME/.local/share/atoll-venv/bin/activate"
python3 atoll.py tui --data "$HOME/.local/share/atoll"
```

The owner listener binds to `127.0.0.1:8765`. Pass `--owner-port` to both commands if you need a different port. The server creates `owner.token` in the data directory and the client reads it there. Keep the directory private and back it up to preserve the instance identity and posts. Stop the server with Ctrl+C.

Local posting and reading work offline. Pick a domain you control when you first initialize a data directory for federation. The data directory stays bound to that domain.

## Terminal controls

Use `1`–`5` or `Tab` to switch between Timeline, My posts, People, Groups, and Inbox. Use the up and down arrow keys or `j` and `k` to select an item, `Enter` to open it, and `Esc` to go back. Press `?` to open the action menu.

Press `n` to compose and `p` to reply. In the body editor, `Enter` inserts a line break and `Ctrl+D` submits the body. Press `r` to sync and `q` to quit.

### Attachments

While composing, replying, or editing, press `Ctrl+O` in the body editor to manage attachments. Choose **Add a file…** and paste its path from the computer running the TUI. You can add or remove files before choosing **Continue editing**. `Ctrl+D` uploads the staged files and submits the post. Each post can carry up to eight attachments of up to 32 MiB each. A post can consist entirely of attachments.

Relative paths resolve from the TUI’s working directory, and `~` expands to your home directory. During sync, the server removes unattached uploads that are more than 24 hours old.

Supported images include PNG, JPEG, GIF, WebP, AVIF, and HEIC. Audio support includes WAV, FLAC, Opus, Vorbis, Speex, MP3, AAC, and M4A. Video support includes MP4, QuickTime, Theora, and WebM. The server checks the file’s contents to identify its type.

The TUI lists attachments in the post details. To download one, select its post, open `?`, and choose **Save attachment**. Pick a file and enter a destination path on the computer running the TUI. The client requires a new output file.

Media on public posts is available to anonymous readers. A peer fetching a restricted attachment from this server must sign its request and qualify for the post’s current audience, unless the server runs with `--upstream-compatible`. When you save peer media, your instance fetches it over HTTPS and signs the request only if the attachment is on a restricted post and hosted by the post’s author.

## Profile details

Use the local owner API to edit profile details. Authenticate with the bearer token from `owner.token`. Read `profile_details` from `GET /api/state`, then send the full edited list as `details` in a JSON `POST /api/action` with `"action": "profile-details"`. An empty list clears the profile details.

Each entry needs a `field` and a `value`. **Details default to public.** To restrict an entry, set `visibility` to `following`, `direct` with a `domains` list, or `group` with a `group` URL. Entries returned by the owner API already contain an `audience` object. Keep it to preserve access or replace it with the new visibility settings.

## Enable federation

Point your domain’s DNS at the public HTTPS endpoint. Use a reverse proxy with a trusted certificate on port 443 and keep the federation listener on loopback.

```sh
python3 atoll.py serve --domain alice.example --name Alice \
  --data "$HOME/.local/share/atoll" --federation-listen 127.0.0.1:8766
```

For example, a Caddy configuration for that command is shown below. Substitute your domain in both places.

```caddyfile
alice.example {
    reverse_proxy 127.0.0.1:8766
}
```

Preserve the public request host, path, query, headers, and body through the proxy. Route only to the federation listener. Keep shared proxy caching disabled for federation responses, since signed requests can receive audience-specific content.

For direct HTTPS, bind the federation listener to an IPv4 interface on port 443 and pass the PEM certificate chain and private key with `--tls-cert` and `--tls-key`. The listener must be reachable by peers on HTTPS port 443. Restart the server after updating the certificate files.

By default, restricted attachments and restricted non-group reactions require audience-checked signed requests. Start the server with `--upstream-compatible` to match upstream Atoll’s bearer behavior: published attachments are readable by URL, and disclosed reactions to restricted non-group posts are readable by ID. This relaxes those two protections for compatibility with upstream clients.

The public listener redirects `/` to `/llms.txt` and serves `/llms.txt`, `/.well-known/atoll`, `/.well-known/http-message-signatures-directory`, `/feed.json`, `/followers.json`, `/following.json`, `/profile.json`, `/posts/ID.json`, `/groups/SLUG.json`, `/media/POST_ID/MEDIA_ID`, and `/webmention`. Public content is available anonymously. Domain signatures authenticate federation requests for restricted content and interactions.

## Move an instance

### Keep the same domain

Stop the current server, copy its entire data directory to the new host with its permissions intact, and start the server there with the same `--domain`. Point DNS and HTTPS at the new host. The copied directory includes posts, attachments, the signing key, and the owner token.

### Change domains

Run the old and new instances with separate data directories. Keep both federation endpoints reachable over HTTPS while followers discover and accept the move.

1. On the old instance, open `?`, choose **Announce or clear a domain move**, and enter the new domain.
2. On the new instance, choose **Confirm an old domain** and enter the old domain.
3. A follower can find the verified offer in the Inbox after a sync sees both declarations. In the action menu, choose **Follow a migration offer**, review the proposed move, and choose whether to follow the new domain publicly or privately.

The old follow stays in place. Posts, media, and group memberships remain associated with their original domains. The old instance can clear its announcement with an empty value, and the new instance can choose **Revoke an old domain confirmation**. The server rechecks both declarations on acceptance, so a revoked offer can become unusable before the next sync removes it from the Inbox. Follows already accepted stay in place until the follower changes them.

## Scope

- Supports notes, articles, replies, reactions, notifications, profile details, group membership, and public, following, direct, and group audiences. Follows are private by default.
- Refreshes recent followed feeds in the background and on demand. `--refresh-interval` sets the background interval in seconds. Delivery is queued on disk and retried. Feed sync is bounded to recent history.
- Unsupported features include DHT discovery, HTML views, and webmentions from non-Atoll HTML pages.

The owner token grants full access to the local instance. Restricted federated content is available to its intended peers, who can retain copies independently.

A disclosed reaction to a direct post is relayed by the target author to the post’s readers. Only the target author’s instance can fetch the reaction directly, unless the server runs with `--upstream-compatible`.

## Comparison with upstream

This table lists only items where this implementation adds protections or still carries residual risk; upstream behavior that is intentional and handled similarly here is omitted.

| Item | Atoll upstream (`v0.2.0`) | This implementation (`atoll-tui`) | Difference and impact |
|---|---|---|---|
| Restricted attachments by URL | Published attachments are readable by anyone with the URL, regardless of the post’s audience; media responses use `public, max-age=86400` (intentional upstream design). | By default, `/media/...` requires a signed requester who currently qualifies for a restricted post’s audience; public-post attachments are anonymous; media responses use `private, no-store`. `--upstream-compatible` serves published attachments by URL regardless of audience. | **Additional protection by default**: self-hosted restricted attachments require an audience check; use `--upstream-compatible` to match upstream. Attachments hosted by third parties and copies already saved by recipients remain outside this boundary. |
| Restricted reactions by ID | A public reaction to a restricted non-group post is returned by ID to anyone; it is omitted from feeds but readable by anyone who has the ID (intentional upstream design). | By default, a reaction targeting a restricted non-group post, or a private (undisclosed) reaction targeting a group post, is readable only by the target author’s domain; a disclosed reaction targeting a group post follows that group’s audience. A third party cannot fetch the reaction from this server even with the URL, and the target author relays disclosed reactions in the audience-checked reply list. `--upstream-compatible` serves disclosed reactions to restricted non-group posts by ID to anyone. | **Additional protection by default**: the reaction item itself is restricted by audience; use `--upstream-compatible` to match upstream. |
| Group membership freshness | Member instances cache the member list and refresh it in the background (active groups about 10 minutes, requested 1 minute, invited 1 hour); a cache hit does not recheck with the owner, and a failed refresh keeps the old cache. | Protected group reads fetch the current member list from the owner’s instance, cache only within one request, and fail closed when the query fails. | **Additional protection here**: membership checks are fresher and fail closed. |
| Replay of valid signed requests | `MaxValidity = 30m`; both signing and accepting allow 30 minutes, with no nonce or server-side replay detection. | Outgoing signatures expire after 300 seconds; incoming signatures accept the protocol’s window of up to 30 minutes with 60 seconds of clock skew and no replay cache. | **Additional protection on the signing side only**: outgoing requests have a shorter replay window; the receiving side remains a residual risk. |
| Owner API and setup credentials | Owner API on public HTTPS; 90-day passkey sessions; full-access bearer tokens valid until manually removed; setup/recovery links carry the token in the URL query string (7 days, one-time). | Owner API listens only on `127.0.0.1`; the token is a private file passed in the `Authorization` header; there is no setup URL or query-string token, and the client disables proxies and redirects. It is still a static full-access token with no scope or expiry. | **Additional protection here**: the interface is not exposed publicly and there is no query-string credential. A leaked token still grants full, indefinite access, as with upstream. |
| Local retention of deleted content | After deletion the author’s instance keeps the content and replies/reactions hidden, and publishes a deletion marker to peers. | Deleting a note/article clears its body, title, and attachment references; reactions/follows are deleted outright; unreferenced media becomes eligible for pruning after 24 hours. | **Additional protection here**: less deleted content remains locally; copies already held by peers still cannot be withdrawn. |

## Tests

```sh
python3 -B -m unittest discover -v
```
