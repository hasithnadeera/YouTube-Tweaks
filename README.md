# TubeTune

A YouTube-only browser extension (Manifest V3).

## Features

- Playback speed selector with `[` / `]` shortcuts (`\` switches back to normal), remembered between videos.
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
- Local watch analytics: weekly summary, watch time by day, a year heatmap with streaks, channel categories, history search, and time saved from sponsor skips and faster playback. CSV/JSON export, JSON import and reset are in the page's Data menu.

## Install

1. Open `chrome://extensions` (or `brave://extensions`) and enable Developer mode.
2. Choose **Load unpacked** and select this folder.

## Permissions and privacy

`storage` keeps settings and local analytics. Content scripts run only on `www.youtube.com`. SponsorBlock lookups send only a video-ID hash prefix. Analytics stay in the browser. To sort channels into categories, the TubeTune page opens one watched video per channel on YouTube, without your cookies.

## Development

- `npm run icons` regenerates the 16/32/48/128px PNG icons.
- `npm test` (same as `npm run check`) validates the manifest, JavaScript syntax, page resources and icons. It also checks that every setting is wired up, that hide selectors stay anchored (so a rule can never hide a whole feed or ordinary videos), and that saved analytics survive import, upgrade and Undo.

| File | What it does |
| --- | --- |
| `shared/common.js` | The settings list, storage keys and saved-data format. Add a new setting here. |
| `content.js`, `styles.css` | Everything on YouTube pages |
| `page/quality.js` | Best quality, which needs YouTube's own player API |
| `analytics.html`, `analytics.css` | The TubeTune page |
| `analytics.js`, `insights.js`, `settings.js`, `shared/ui.js` | Its charts and tables, long-range insights, settings panel and helpers |
