# TubeTune

A YouTube-only browser extension (Manifest V3).

## Features

- Playback speed selector with `[` / `]` shortcuts, remembered between videos.
- Centered player: hides suggestions and centers the video.
- Best quality: always plays the highest quality available.
- Press S to save the current frame as a PNG.
- Hide comments below the video.
- Hide Shorts shelves and navigation entries.
- Hide Playables (YouTube games) on Home, search, watch-next and the sidebar.
- Hide end screens: removes the video and channel cards over the last seconds of a video, and the info cards.
- Home feed cleanup: hides news/trending and posts shelves, Mix playlists, and Premium/Movies promos.
- Hide Like/Share actions while keeping Save.
- SponsorBlock segment skipping with progress-bar markers.
- Local watch analytics: weekly summary, watch time by day, a year heatmap with streaks, channel categories, history search, and time saved from sponsor skips and faster playback. CSV/JSON export and import.

## Install

1. Open `chrome://extensions` (or `brave://extensions`) and enable Developer mode.
2. Choose **Load unpacked** and select this folder.

## Permissions and privacy

`storage` keeps settings and local analytics. Content scripts run only on `www.youtube.com`. SponsorBlock lookups send only a video-ID hash prefix; analytics never leave the browser.

## Development

- `npm run icons` regenerates the 16/32/48/128px PNG icons.
- `npm run check` validates the manifest, JavaScript syntax, page resources and icons. It also checks that settings stay in sync across `settings.js`, `content.js`, `analytics.html`, `styles.css` and this README, and that the hide selectors stay anchored (so a rule can never hide a whole feed or ordinary videos). `npm test` runs the same checks.
