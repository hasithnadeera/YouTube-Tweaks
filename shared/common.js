/* Shared by the YouTube content script and the dashboard: the settings list,
   storage keys, and the one place that reads, adds to and merges saved analytics. */
globalThis.TubeTune = (() => {
  'use strict';

  const ANALYTICS_KEY = 'analytics';   // { days: { "YYYY-MM-DD": {...} }, schemaVersion }
  const STATS_KEY = 'skip_stats';      // { seconds, count, byCategory, byChannel }
  const WRITE_ERROR_KEY = 'analytics_write_error';
  const SCHEMA_VERSION = 2;            // v2 keys videos by id and splits seconds by quality
  const RETENTION_DAYS = 180;          // 0 means keep forever

  // Every on/off setting. They all start on. [storage key, group, label, hint]
  const SWITCHES = [
    ['speed_selector', 'Player', 'Speed selector', 'Press [ or ] to change speed, \\ to switch back to normal'],
    ['center_player', 'Player', 'Center player', 'Hide suggestions and center the video'],
    ['max_quality', 'Player', 'Best quality', 'Always play the highest quality available'],
    ['frame_screenshot', 'Player', 'Frame screenshot', 'Press S to save the current frame as a picture'],
    ['compact_description', 'Player', 'Compact description', 'Show views and date under the channel name. Point at them to read the description'],
    ['skip_sponsors', 'Player', 'Skip sponsors', 'Jump over sponsor segments reported by the SponsorBlock community'],
    ['hide_shorts', 'Hide', 'Hide Shorts', 'Remove Shorts shelves and navigation entries'],
    ['hide_playables', 'Hide', 'Hide Playables', 'Remove games from Home, search and the sidebar'],
    ['hide_feed_clutter', 'Hide', 'Clean up Home feed', 'Remove news and posts shelves, Mixes, and Premium or Movies promos'],
    ['hide_actions', 'Hide', 'Hide actions', 'Remove Like and Share while keeping Save'],
    ['hide_comments', 'Hide', 'Hide comments', 'Remove the comments below the video'],
    ['hide_end_screens', 'Hide', 'Hide end screens', 'Remove the info cards, and the cards that cover the last seconds of a video'],
    ['hide_notifications', 'Hide', 'Hide notifications', 'Remove the bell from the top bar'],
    ['studio_analytics_shortcut', 'Analytics', 'Insights button', 'Replace YouTube’s Create button with a link to this page']
  ];

  /** A stored switch counts only if it is a real boolean; anything else means the default. */
  const switchValue = (stored) => (typeof stored === 'boolean' ? stored : true);

  function retentionDays(stored) {
    const days = Number(stored ?? RETENTION_DAYS);
    return Number.isFinite(days) && days >= 0 ? days : RETENTION_DAYS;
  }

  // ─── Dates ───────────────────────────────────────────────────────

  function dayKey(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);

  // ─── Saved analytics ─────────────────────────────────────────────

  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const amount = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
  const text = (value) => (typeof value === 'string' ? value : '');
  const QUALITY = /^\d{3,4}$/;
  const HOUR = /^(1?\d|2[0-3])$/;

  /** Add a change (which may be negative, for Undo) to a total that never drops below 0. */
  function bump(target, key, change) {
    target[key] = Math.max(0, amount(target[key]) + change);
  }

  function bumpMap(target, field, source, validKey) {
    if (!isObject(target[field])) target[field] = {};
    if (!isObject(source)) return;
    Object.entries(source).forEach(([key, value]) => {
      if (validKey.test(key) && amount(value)) bump(target[field], key, value);
    });
  }

  function bumpTotals(target, change) {
    ['watched', 'skipped', 'skipCount', 'speedSaved'].forEach((key) => {
      if (Number.isFinite(change[key]) && change[key]) bump(target, key, change[key]);
    });
  }

  /** The entry at map[key], created on first use. "__proto__" is never a real id. */
  function bucket(map, key, empty) {
    if (key === '__proto__') return empty;
    if (!Object.hasOwn(map, key) || !isObject(map[key])) map[key] = empty;
    return map[key];
  }

  /**
   * Add activity to one day, and to a channel and a video inside it.
   * `change` holds watched, skipped, skipCount and speedSaved, plus byQuality and byHour maps.
   */
  function addToDay(days, key, change) {
    const day = bucket(days, key, { watched: 0, skipped: 0, skipCount: 0, channels: {}, byQuality: {} });
    if (!isObject(day.channels)) day.channels = {};
    bumpTotals(day, change);
    bumpMap(day, 'byQuality', change.byQuality, QUALITY);
    if (change.byHour) bumpMap(day, 'byHour', change.byHour, HOUR);
    return day;
  }

  function addToChannel(day, channel, change) {
    const entry = bucket(day.channels, channel.id, {
      name: channel.id, avatar: '', watched: 0, skipped: 0, skipCount: 0, videos: {}, byQuality: {}
    });
    if (!isObject(entry.videos)) entry.videos = {};
    if (text(channel.name)) entry.name = channel.name;
    if (text(channel.avatar)) entry.avatar = channel.avatar;
    bumpTotals(entry, change);
    bumpMap(entry, 'byQuality', change.byQuality, QUALITY);
    return entry;
  }

  function addToVideo(channel, id, title, change) {
    const video = bucket(channel.videos, id, { title: '', watched: 0, skipped: 0 });
    if (text(title)) video.title = title;
    bumpTotals(video, change);
  }

  /** Skip totals for a category or a channel. An entry undone back to nothing is removed. */
  function addToStat(map, key, change, info = {}) {
    const entry = bucket(map, key, {});
    bump(entry, 'seconds', change.seconds);
    bump(entry, 'count', change.count);
    if (text(info.name)) entry.name = info.name;
    if (text(info.avatar)) entry.avatar = info.avatar;
    if (!entry.seconds && !entry.count) delete map[key];
  }

  /** Saved analytics in the current shape, whatever version wrote it. */
  function readAnalytics(raw) {
    const days = isObject(raw) && isObject(raw.days) ? raw.days : {};
    Object.entries(days).forEach(([key, day]) => {
      if (!isObject(day)) { delete days[key]; return; }
      if (!isObject(day.channels)) day.channels = {};
      Object.entries(day.channels).forEach(([id, channel]) => {
        if (!isObject(channel)) { delete day.channels[id]; return; }
        if (!isObject(channel.videos)) channel.videos = {};
        // v1 kept a bare list of video ids.
        if (Array.isArray(channel.videoIds)) {
          channel.videoIds.forEach((video) => { if (video) addToVideo(channel, video, '', {}); });
          delete channel.videoIds;
        }
      });
    });
    return { days, schemaVersion: SCHEMA_VERSION };
  }

  function readStats(raw) {
    const stats = isObject(raw) ? raw : {};
    return {
      seconds: amount(stats.seconds),
      count: amount(stats.count),
      byCategory: isObject(stats.byCategory) ? stats.byCategory : {},
      byChannel: isObject(stats.byChannel) ? stats.byChannel : {}
    };
  }

  /** Add a backup's days to `days`. Backups are files, so nothing in them is trusted. */
  function mergeDays(days, incoming) {
    Object.entries(readAnalytics({ days: incoming }).days).forEach(([key, source]) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
      const day = addToDay(days, key, source);
      Object.entries(source.channels).forEach(([id, channel]) => {
        const entry = addToChannel(day, { id, name: channel.name, avatar: channel.avatar }, channel);
        Object.entries(channel.videos).forEach(([video, info]) => {
          if (isObject(info)) addToVideo(entry, video, info.title, info);
        });
      });
    });
  }

  function mergeStats(stats, incoming) {
    const source = readStats(incoming);
    bump(stats, 'seconds', source.seconds);
    bump(stats, 'count', source.count);
    ['byCategory', 'byChannel'].forEach((field) => {
      Object.entries(source[field]).forEach(([key, entry]) => {
        if (!isObject(entry)) return;
        addToStat(stats[field], key, { seconds: amount(entry.seconds), count: amount(entry.count) }, entry);
      });
    });
  }

  return {
    ANALYTICS_KEY, STATS_KEY, WRITE_ERROR_KEY, SCHEMA_VERSION, SWITCHES,
    switchValue, retentionDays, dayKey, addDays, isObject, amount, bump,
    addToDay, addToChannel, addToVideo, addToStat, readAnalytics, readStats, mergeDays, mergeStats
  };
})();
