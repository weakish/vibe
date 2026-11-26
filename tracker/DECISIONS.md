# Tracker specification: product decisions

These decisions supplement the product specification and supersede any conflicting counting, date-review or language-change wording there. Implementation details remain open.

## Evidence and counting

Users configure which evidence qualifies a video. Options include a like alone and combinations such as a like plus history or playlist evidence. By default, a like or addition to the dedicated playlist represents a completed watch. Users can change this interpretation to match their habits, such as using likes during playback or a playlist as a bookmark. These actions are assumptions about completion, not proof of it. Preserve and label the original evidence and its event type.

Count each qualifying video once. Clearly show when a duration is unavailable or unreliable, and allow the user to correct it. An undated qualifying video contributes to lifetime totals and goals without a period, but not daily, weekly or monthly totals. Show the undated amount separately; assigning a date updates period totals.

## Dates and review

A one-day spread is generally acceptable before treating evidence dates as a conflict. Handle midnight crossings, travel, time-zone shifts and daylight-saving changes carefully; preserve the available time-zone or offset information and surface uncertainty when it is insufficient. Make the selected day and evidence inspectable and correctable. Exact comparison and day-selection rules are implementation decisions.

By default, conflicting dates go to the review queue. A manual resolution remains in effect when later evidence arrives; show the new evidence without reopening the item. An automatically resolved item returns to review by default if later evidence conflicts. Users can instead configure first imported record, last imported record, or earliest eligible watch date to win. First and last refer to import order, not event dates; reimporting the same evidence does not make it new. The earliest-date option uses watch dates and, when the user's settings treat a like or playlist addition as a completed watch, their dates as assumed completion dates. Preserve the distinction between assumed and recorded dates. Where dates or import order cannot be compared reliably, send the item to review.

For simultaneous imports and offline devices, preserve evidence and converge on the same outcome; users can inspect and correct it. Leave the ordering mechanism to implementation.

## Channel language changes

When changing a channel's language, ask whether to update existing videos or only future imports, and show affected counts and totals. Existing videos retain their languages if the user chooses future imports only. Never overwrite individual video overrides. The change is undoable.

## Verification

Exercise likes alone and combined conditions, configurable interpretation of likes and playlists, undated totals, later evidence after manual and automatic resolutions, repeated and simultaneous imports, and channel-language changes with overrides and undo. Cover midnight crossings, travel, daylight-saving changes and missing offsets without prescribing an algorithm. Source availability and YouTube policy remain feasibility gates in the main specification.
