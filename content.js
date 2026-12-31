/* Everything TubeTune does on a YouTube page: the speed bar, layout and hiding
   (through body classes in styles.css), SponsorBlock skips, and watch-time tracking. */

(function () {
  'use strict';

  const {
    ANALYTICS_KEY, STATS_KEY, WRITE_ERROR_KEY, SWITCHES, switchValue, retentionDays,
    dayKey, addDays, bump, addToDay, addToChannel, addToVideo, addToStat, readAnalytics, readStats
  } = globalThis.TubeTune;

  const SPEEDS = [1, 1.25, 1.5, 2, 3];
  const LEGACY_SPEED_KEY = 'yt_speed_controller_speed'; // page localStorage, before sync storage
  const SPEED_BAR_ID = 'ysc-speed';
  const INFO_CHIP_ID = 'ysc-info-chip';
  const INSIGHTS_ID = 'ysc-insights-btn';
  const MARKER_BAR_ID = 'ysc-sponsor-bar';
  const TOAST_ID = 'ysc-sponsor-toast';
  const CREATE_HIDDEN_ATTR = 'data-ysc-hidden-create';

  const SPONSOR_API = 'https://sponsor.ajay.app/api/skipSegments';
  const HASH_PREFIX_LENGTH = 4;     // SponsorBlock's privacy endpoint accepts 4-32 hex chars
  const MERGE_GAP_SECONDS = 1;      // fold duplicate submissions, preserve real gaps
  const SKIP_TAIL_MARGIN = 0.15;    // don't micro-seek at the very end of a segment
  const END_OF_VIDEO_MARGIN = 1;    // an outro sponsor this close to the end ends the video
  const DURATION_TOLERANCE = 3;     // timings from a differently cut upload are unusable
  const COUNTDOWN_SECONDS = 3;      // warn this long before a segment starts
  const TOAST_TIMEOUT_MS = 5000;
  const SEGMENT_CACHE_LIMIT = 50;

  const WATCH_FLUSH_MS = 5000;
  const MAX_VIDEOS_PER_CHANNEL_DAY = 200; // one autoplay binge must not grow a day without bound
  const QUALITY_STEPS = [144, 240, 360, 480, 720, 1080, 1440, 2160];

  const settings = Object.fromEntries(SWITCHES.map(([key]) => [key, true]));
  let keepDays = retentionDays();
  let currentSpeed = readLegacySpeed();
  let lastFastSpeed = currentSpeed !== 1 ? currentSpeed : 2; // what "\" switches back to
  let started = false;

  const byId = (id) => document.getElementById(id);
  const query = (selector) => document.querySelector(selector);
  const later = (delays, fn) => delays.forEach((ms) => setTimeout(fn, ms));
  const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const isOnVideoPage = () => window.location.pathname === '/watch';
  const getVideo = () => query('video.html5-main-video') || query('video');

  // ─── Settings ────────────────────────────────────────────────────

  // What each switch does beyond its body class (hide_shorts -> body.ysc-hide-shorts).
  const ON_SWITCH = {
    // Read by page/quality.js, which runs in the page and can reach the player API.
    max_quality: (on) => { document.documentElement.dataset.ttMaxQuality = String(on); },
    // YouTube sizes the player in JavaScript, so tell it the space changed.
    center_player: () => window.dispatchEvent(new Event('resize')),
    speed_selector: (on) => (on ? injectSpeedBar() : removeSpeedBar()),
    compact_description: syncInfoChip,
    skip_sponsors: syncSponsorSegments,
    studio_analytics_shortcut: (on) => (on ? replaceCreate() : restoreCreate())
  };

  /** Apply stored settings. A key missing from a partial update is left alone. */
  function applySettings(changes) {
    Object.keys(settings).forEach((key) => {
      if (!Object.hasOwn(changes, key)) return;
      settings[key] = switchValue(changes[key]);
      document.body.classList.toggle(`ysc-${key.replaceAll('_', '-')}`, settings[key]);
      ON_SWITCH[key]?.(settings[key]);
    });
    if (Object.hasOwn(changes, 'retention_days')) keepDays = retentionDays(changes.retention_days);
    const speed = Number(changes.playback_speed);
    if (speed > 0 && Number.isFinite(speed)) showSpeed(speed);
  }

  // ─── Speed ───────────────────────────────────────────────────────

  function readLegacySpeed() {
    try {
      const saved = parseFloat(localStorage.getItem(LEGACY_SPEED_KEY));
      return Number.isFinite(saved) && saved > 0 ? saved : 1;
    } catch {
      return 1;
    }
  }

  /** Play at this speed and mark its button. */
  function showSpeed(speed) {
    currentSpeed = speed;
    if (speed !== 1) lastFastSpeed = speed;
    const video = getVideo();
    if (video && video.playbackRate !== speed) video.playbackRate = speed;
    byId(SPEED_BAR_ID)?.querySelectorAll('button').forEach((button) => {
      const active = Number(button.dataset.speed) === speed;
      button.classList.toggle('ysc-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function setSpeed(speed) {
    showSpeed(speed);
    chrome.storage?.sync.set({ playback_speed: speed }).catch(() => {});
  }

  function stepSpeed(direction) {
    // Start from the nearest preset, so stepping works from a speed set in YouTube's own menu.
    const distance = (speed) => Math.abs(speed - currentSpeed);
    const nearest = SPEEDS.reduce((best, speed, i) => (distance(speed) < distance(SPEEDS[best]) ? i : best), 0);
    setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, nearest + direction))]);
  }

  function injectSpeedBar() {
    if (!isOnVideoPage() || byId(SPEED_BAR_ID)) return;
    const title = query('ytd-watch-metadata #title') || query('#info-contents .title');
    if (!title) return;

    const bar = document.createElement('div');
    bar.id = SPEED_BAR_ID;
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Playback speed');
    SPEEDS.forEach((speed) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ysc-btn';
      button.dataset.speed = speed;
      button.textContent = `${speed}×`;
      button.title = `Play at ${speed}× speed`;
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        setSpeed(speed);
      });
      bar.appendChild(button);
    });
    title.appendChild(bar);
    showSpeed(currentSpeed);
  }

  function removeSpeedBar() {
    byId(SPEED_BAR_ID)?.remove();
  }

  // ─── Keyboard shortcuts ──────────────────────────────────────────

  const isTyping = (el) => !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

  function onKeydown(e) {
    if (!isOnVideoPage() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTyping(e.target) || isTyping(document.activeElement)) return;

    if (settings.speed_selector && e.key === ']') stepSpeed(1);
    else if (settings.speed_selector && e.key === '[') stepSpeed(-1);
    else if (settings.speed_selector && e.key === '\\') setSpeed(currentSpeed === 1 ? lastFastSpeed : 1);
    else if (settings.frame_screenshot && !e.shiftKey && /^s$/i.test(e.key)) saveFrame();
    else return;

    e.preventDefault();
    e.stopPropagation();
  }

  // ─── Frame screenshot (S) ────────────────────────────────────────

  function clockForFilename(seconds) {
    const pad = (n) => String(n).padStart(2, '0');
    const total = Math.max(0, Math.floor(seconds));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    return `${h ? `${h}-${pad(m)}` : m}-${pad(total % 60)}`;
  }

  function saveFrame() {
    const video = getVideo();
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    try {
      canvas.getContext('2d').drawImage(video, 0, 0);
    } catch {
      return;
    }
    const title = (getVideoTitle() || 'YouTube').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${title} ${clockForFilename(video.currentTime)}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, 'image/png');
  }

  // ─── Compact description ─────────────────────────────────────────
  // Views and upload date move under the channel name. The description box is
  // hidden and opens while that label, or the open box itself, is pointed at or focused.

  let descCloseTimer = null;

  function readViewsAndDate() {
    const root = query('ytd-watch-metadata ytd-watch-info-text');
    if (!root) return '';
    const spans = [...root.querySelectorAll('#info > span')].map((el) => el.textContent.trim()).filter(Boolean);
    if (spans.length >= 2 && /\d/.test(spans[0])) return `${spans[0]}  ${spans[1]}`;
    // Some layouts only expose these as labels on the animated counters.
    return ['#view-count', '#date-text']
      .map((id) => root.querySelector(id))
      .map((el) => el && oneLine(el.getAttribute('aria-label') || el.textContent))
      .filter(Boolean)
      .join('  ');
  }

  function openDescription() {
    clearTimeout(descCloseTimer);
    document.body.classList.add('ysc-desc-open');
  }

  function closeDescriptionSoon() {
    clearTimeout(descCloseTimer);
    descCloseTimer = setTimeout(() => document.body.classList.remove('ysc-desc-open'), 200);
  }

  function opensDescription(el) {
    if (!el || el.dataset.yscHover) return;
    el.dataset.yscHover = 'true';
    ['mouseenter', 'focusin'].forEach((type) => el.addEventListener(type, openDescription));
    ['mouseleave', 'focusout'].forEach((type) => el.addEventListener(type, closeDescriptionSoon));
  }

  function syncInfoChip() {
    let chip = byId(INFO_CHIP_ID);
    if (!settings.compact_description || !isOnVideoPage()) {
      chip?.remove();
      document.body.classList.remove('ysc-desc-open');
      return;
    }
    const host = query('ytd-watch-metadata #owner #upload-info');
    const text = readViewsAndDate();
    if (!host || !text) return;

    if (!chip || chip.parentElement !== host) {
      chip?.remove();
      chip = document.createElement('div');
      chip.id = INFO_CHIP_ID;
      chip.tabIndex = 0;
      chip.setAttribute('role', 'button');
      opensDescription(chip);
      host.appendChild(chip);
    }
    if (chip.textContent !== text) {
      chip.textContent = text;
      chip.setAttribute('aria-label', `${oneLine(text)}, show description`);
    }
    opensDescription(query('ytd-watch-metadata #description'));
  }

  // ─── Insights button (replaces Create) ───────────────────────────
  // YouTube renames and rebuilds its top bar often, so this looks in several places.

  // Locale-independent hooks for the Create entry point, unlike its label.
  const CREATE_ICONS = 'yt-icon[icon*="create" i], yt-icon[icon*="video_call" i], [href^="/upload"], [href*="studio.youtube.com"]';
  const isCreateText = (el) => /^create( |$)|^\+ create$|create a video/i.test(oneLine(el.textContent));

  const findTopBarEnd = () => query('ytd-masthead #end, #masthead #end, #masthead-container #end');
  const findTopBarButtons = () => findTopBarEnd()?.querySelector('#buttons') ||
    query('ytd-masthead #buttons, #masthead-container #buttons, #masthead #buttons');

  function findCreate() {
    const buttons = findTopBarButtons();
    const root = buttons || query('ytd-masthead');
    if (!root) return null;

    const labeled = [...root.querySelectorAll('button[aria-label], a[aria-label], .yt-spec-button-shape-next')]
      .find((el) => /^create\b/i.test((el.getAttribute('aria-label') || '').trim()));
    if (labeled) return labeled.closest('ytd-button-renderer, yt-button-shape, ytd-button-shape, button-view-model') || labeled;

    return [...(buttons?.children || [])].find((child) =>
      child.id !== INSIGHTS_ID &&
      child.tagName !== 'YTD-TOPBAR-MENU-BUTTON-RENDERER' &&
      !child.querySelector('ytd-notification-topbar-button-renderer, #avatar-btn, #button.dropdown-trigger') &&
      (isCreateText(child) || child.querySelector(CREATE_ICONS))
    ) || null;
  }

  function buildInsightsButton() {
    const link = document.createElement('a');
    link.id = INSIGHTS_ID;
    link.href = chrome.runtime.getURL('analytics.html');
    link.title = 'Open TubeTune insights';
    link.innerHTML = // fixed markup, nothing from the page goes in here
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" ' +
      'd="M3.5 18.5h2.2V9.2H3.5v9.3zm5.1 0h2.2V5.5H8.6v13zm5.1 0h2.2v-6.4h-2.2v6.4zm5.1 0H21V8.1h-2.2v10.4z"/></svg>' +
      '<span>Insights</span>';
    link.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime?.sendMessage({ type: 'OPEN_ANALYTICS' }).catch(() => {});
    });
    return link;
  }

  function placeInsightsButton(button) {
    const end = findTopBarEnd();
    const buttons = findTopBarButtons();
    // Stay outside YouTube's #buttons if possible: it can discard children it did not create.
    if (end && buttons?.parentNode === end) buttons.before(button);
    else if (buttons) {
      const bell = buttons.querySelector('ytd-notification-topbar-button-renderer, [aria-label*="Notification" i], #notification-button');
      const anchor = bell?.closest('ytd-notification-topbar-button-renderer, ytd-button-renderer, yt-button-view-model') || bell;
      buttons.insertBefore(button, anchor?.parentNode === buttons ? anchor : buttons.firstChild);
    } else end?.prepend(button);
  }

  function replaceCreate() {
    const host = findTopBarEnd() || findTopBarButtons();
    const button = byId(INSIGHTS_ID);
    // Already in place, so skip the expensive scan.
    if (!host || (button && host.contains(button) && !button.closest(`[${CREATE_HIDDEN_ATTR}]`))) return;

    const create = findCreate();
    if (create) {
      create.setAttribute(CREATE_HIDDEN_ATTR, '');
      const parent = create.parentElement;
      if (parent && parent !== findTopBarButtons() && isCreateText(parent)) parent.setAttribute(CREATE_HIDDEN_ATTR, '');
    }
    button?.remove();
    placeInsightsButton(buildInsightsButton());
  }

  function restoreCreate() {
    document.querySelectorAll(`[${CREATE_HIDDEN_ATTR}]`).forEach((el) => el.removeAttribute(CREATE_HIDDEN_ATTR));
    byId(INSIGHTS_ID)?.remove();
  }

  // ─── What is playing ─────────────────────────────────────────────

  function isAdPlaying() {
    const player = byId('movie_player');
    return !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
  }

  /** The address is authoritative; ytd-watch-flexy can still hold the previous video's id. */
  function getVideoId() {
    if (!isOnVideoPage()) return null;
    return new URLSearchParams(window.location.search).get('v') ||
      query('ytd-watch-flexy[video-id]')?.getAttribute('video-id') || null;
  }

  function getVideoTitle() {
    const el = query('ytd-watch-metadata h1 yt-formatted-string') ||
      query('ytd-watch-metadata #title h1') || query('h1.ytd-watch-metadata');
    return (el?.textContent || '').trim();
  }

  /** Channel id (UC…, or @handle, or the name), display name and avatar; null if not on the page yet. */
  function getChannel() {
    const link = query('#owner #channel-name a') || query('ytd-video-owner-renderer ytd-channel-name a') || query('ytd-channel-name a');
    const name = (link?.textContent || '').trim();
    if (!name) return null;

    const href = link.getAttribute('href') || '';
    const id = href.match(/\/channel\/(UC[\w-]+)/)?.[1] || href.match(/\/(@[\w.-]+)/)?.[1] || name;
    const img = query('#owner #avatar img') || query('ytd-video-owner-renderer #avatar img') ||
      query('ytd-video-owner-renderer img#img') || query('#channel-header-container img#img');
    const avatar = img ? (img.currentSrc || img.src || img.srcset.trim().split(/[\s,]/)[0] || '').trim() : '';
    return { id, name, avatar };
  }

  // ─── Saving analytics ────────────────────────────────────────────
  // Every tally is a read-modify-write of one big object, so they go through a single
  // promise chain. Otherwise a skip landing inside a pending watch save would be lost.

  let writeQueue = Promise.resolve();
  let writeFailureReported = false;

  function updateAnalytics(change) {
    const run = writeQueue.then(async () => {
      const data = await chrome.storage.local.get([STATS_KEY, ANALYTICS_KEY]);
      const stats = readStats(data[STATS_KEY]);
      const analytics = readAnalytics(data[ANALYTICS_KEY]);
      change(analytics.days, stats);
      if (keepDays > 0) {
        const cutoff = dayKey(addDays(new Date(), 1 - keepDays));
        Object.keys(analytics.days).forEach((key) => { if (key < cutoff) delete analytics.days[key]; });
      }
      await chrome.storage.local.set({ [STATS_KEY]: stats, [ANALYTICS_KEY]: analytics });
    });
    // One failed write must not block every later one.
    writeQueue = run.catch(() => {});
    return run;
  }

  function reportWriteFailure(error) {
    if (!chrome.runtime?.id) return; // the extension was reloaded; this old script is finished
    const message = error?.message || String(error);
    console.warn('[TubeTune] analytics write failed:', message);
    if (writeFailureReported) return;
    writeFailureReported = true;
    chrome.storage.local.set({ [WRITE_ERROR_KEY]: { message, at: Date.now() } }).catch(() => {});
  }

  function addToDays(days, { key, channel, videoId, title }, change) {
    const day = addToDay(days, key, change);
    if (!channel) return;
    const entry = addToChannel(day, channel, change);
    const known = videoId && Object.hasOwn(entry.videos, videoId);
    if (videoId && (known || Object.keys(entry.videos).length < MAX_VIDEOS_PER_CHANNEL_DAY)) {
      addToVideo(entry, videoId, title, { watched: change.watched, skipped: change.skipped });
    }
  }

  /** Count a skip, or take it back (direction -1) from the day and channel it was counted on. */
  function recordSkip(segment, where, direction) {
    const seconds = (segment.end - segment.start) * direction;
    updateAnalytics((days, stats) => {
      const change = { seconds, count: direction };
      bump(stats, 'seconds', seconds);
      bump(stats, 'count', direction);
      addToStat(stats.byCategory, 'sponsor', change);
      if (where.channel) addToStat(stats.byChannel, where.channel.id, change, where.channel);
      addToDays(days, where, { skipped: seconds, skipCount: direction });
    }).catch(reportWriteFailure);
  }

  // ─── Watch time ──────────────────────────────────────────────────
  // Counts real seconds while the main video plays in a visible tab and no ad is showing.
  // Seconds are also split by resolution, so data use can be estimated later.

  let lastTick = 0;
  let pending = null;       // { key, videoId, watched, speedSaved, byQuality }
  let retryBatches = [];
  let flushTimer = null;

  /** The nearest standard resolution, since videos that aren't 16:9 report odd heights. */
  function currentQuality() {
    const height = getVideo()?.videoHeight;
    if (!height) return null;
    return QUALITY_STEPS.reduce((best, step) => (Math.abs(step - height) < Math.abs(best - height) ? step : best));
  }

  function flushWatchTime() {
    clearTimeout(flushTimer);
    flushTimer = null;
    const batches = retryBatches;
    retryBatches = [];
    if (pending && pending.watched >= 0.5) {
      batches.push({ ...pending, byHour: { [new Date().getHours()]: pending.watched }, channel: getChannel(), title: getVideoTitle() });
    }
    pending = null;
    if (!batches.length) return;

    updateAnalytics((days) => batches.forEach((batch) => addToDays(days, batch, batch))).catch((error) => {
      if (!chrome.runtime?.id) return; // the extension was reloaded; this old script is finished
      retryBatches.unshift(...batches); // try again with the next save rather than lose them
      reportWriteFailure(error);
      scheduleFlush();
    });
  }

  function scheduleFlush() {
    flushTimer ??= setTimeout(flushWatchTime, WATCH_FLUSH_MS);
  }

  function tickWatchTime() {
    const now = Date.now();
    const video = getVideo();
    const watching = document.visibilityState === 'visible' && isOnVideoPage() && !isAdPlaying() &&
      !!video && !video.paused && !video.ended;
    const seconds = (now - lastTick) / 1000;

    // A big gap means the computer slept or the tab was throttled.
    if (lastTick && watching && seconds > 0 && seconds < 30) {
      const key = dayKey();
      const videoId = getVideoId();
      // Save before midnight or the next video, so the seconds land where they were watched.
      if (pending && (pending.key !== key || pending.videoId !== videoId)) flushWatchTime();
      pending ??= { key, videoId, watched: 0, speedSaved: 0, byQuality: {} };
      pending.watched += seconds;
      // Faster than 1× covers more video than the time it takes; the difference is time saved.
      if (video.playbackRate > 1) pending.speedSaved += seconds * (video.playbackRate - 1);
      const quality = currentQuality();
      if (quality) pending.byQuality[quality] = (pending.byQuality[quality] || 0) + seconds;
      scheduleFlush();
    }
    lastTick = watching ? now : 0;
  }

  function flushOnHide() {
    tickWatchTime();
    flushWatchTime();
    lastTick = 0;
  }

  // ─── Sponsors: finding segments ──────────────────────────────────
  // Only the first 4 hex characters of SHA-256(video id) are sent. The answer covers every
  // video with that prefix and is matched here, so the server never learns what is playing.

  let activeVideoId = null;         // video the active segments belong to
  let rawSegments = [];             // SponsorBlock's answer for that video
  let activeSegments = [];          // [{ start, end, key }], sorted, non-overlapping
  const keptKeys = new Set();       // segments the viewer chose to watch
  const countedSkips = new Map();   // segment key -> where its skip was counted
  const segmentCache = new Map();   // video id -> Promise of raw segments, oldest first

  async function requestSegments(videoId) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(videoId));
    const prefix = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, HASH_PREFIX_LENGTH);
    const response = await fetch(`${SPONSOR_API}/${prefix}?category=sponsor`, { credentials: 'omit' });
    if (response.status === 404) return []; // nobody has submitted under this prefix
    if (!response.ok) throw new Error(`SponsorBlock responded ${response.status}`);
    const videos = await response.json();
    const match = Array.isArray(videos) && videos.find((item) => item.videoID === videoId);
    return Array.isArray(match?.segments) ? match.segments : [];
  }

  function fetchSegments(videoId) {
    if (!segmentCache.has(videoId)) {
      segmentCache.set(videoId, requestSegments(videoId).catch(() => {
        segmentCache.delete(videoId); // offline or a server hiccup: ask again next time
        return [];
      }));
      if (segmentCache.size > SEGMENT_CACHE_LIMIT) segmentCache.delete(segmentCache.keys().next().value);
    }
    return segmentCache.get(videoId);
  }

  /** Keep only real, skippable ranges and fold overlaps: every submission is in the answer. */
  function normalizeSegments(raw, duration) {
    const ranges = raw.filter((item) => {
      const [start, end] = item.segment || [];
      if (item.category !== 'sponsor' || item.actionType !== 'skip') return false;
      if (item.locked !== 1 && item.votes < 0) return false; // a moderator's lock outranks votes
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return false;
      // A different length means a re-upload. 0 on older submissions means unknown.
      return !(item.videoDuration > 0 && duration > 0 && Math.abs(item.videoDuration - duration) > DURATION_TOLERANCE);
    }).map(({ segment: [start, end] }) => ({ start, end })).sort((a, b) => a.start - b.start);

    const merged = [];
    ranges.forEach((range) => {
      const last = merged.at(-1);
      if (last && range.start <= last.end + MERGE_GAP_SECONDS) last.end = Math.max(last.end, range.end);
      else merged.push(range);
    });
    // The same range always gets the same key, so an Undo survives a recalculation.
    return merged.map(({ start, end }) => ({ start, end, key: `${start.toFixed(2)}-${end.toFixed(2)}` }));
  }

  function resetSponsorState() {
    activeVideoId = null;
    rawSegments = [];
    activeSegments = [];
    keptKeys.clear();
    countedSkips.clear();
    removeToast();
    removeMarkers();
  }

  /** Run again once the video's length is known, which is usually after the segments arrive. */
  function refreshSegments() {
    activeSegments = normalizeSegments(rawSegments, getVideo()?.duration);
    renderMarkers();
  }

  /** The page may be showing a different video now. Cheap, so every signal can call it. */
  function syncSponsorSegments() {
    const videoId = settings.skip_sponsors ? getVideoId() : null;
    if (videoId === activeVideoId) return;
    resetSponsorState();
    if (!videoId) return;
    activeVideoId = videoId;
    fetchSegments(videoId).then((segments) => {
      if (activeVideoId !== videoId) return; // the viewer moved on meanwhile
      rawSegments = segments;
      refreshSegments();
    });
  }

  // ─── Sponsors: skipping ──────────────────────────────────────────
  // Driven by the video's own `timeupdate`. It keeps firing in background tabs, already runs
  // in media time so speed needs no correction, and fires again after a seek or a resume.

  function onTimeUpdate({ target: video }) {
    if (!activeSegments.length || video !== getVideo() || isAdPlaying()) return; // an ad has its own clock
    const time = video.currentTime;
    const next = activeSegments.find((segment) => time < segment.end - SKIP_TAIL_MARGIN && !keptKeys.has(segment.key));
    if (next && time >= next.start) skipSegment(video, next);
    else if (next && next.start - time <= COUNTDOWN_SECONDS) showCountdown(next, Math.max(1, Math.ceil(next.start - time)));
    else hideCountdown();
  }

  function skipSegment(video, segment) {
    // Landing exactly on the end fires `ended`, so autoplay and playlists carry on as usual.
    const endsVideo = Number.isFinite(video.duration) && segment.end >= video.duration - END_OF_VIDEO_MARGIN;
    video.currentTime = endsVideo ? video.duration : segment.end;

    // Seeking back skips again, but each segment counts once per video.
    if (!countedSkips.has(segment.key)) {
      const where = { key: dayKey(), videoId: getVideoId(), title: getVideoTitle(), channel: getChannel() };
      countedSkips.set(segment.key, where);
      recordSkip(segment, where, 1);
    }

    showToast('skipped', 'Sponsor skipped', 'Undo', 'Go back and play this sponsor segment', () => undoSkip(video, segment));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(fadeToast, TOAST_TIMEOUT_MS);
  }

  function undoSkip(video, segment) {
    keptKeys.add(segment.key); // before the seek, or the next timeupdate would skip it again
    removeToast();
    const where = countedSkips.get(segment.key);
    if (countedSkips.delete(segment.key)) recordSkip(segment, where, -1);
    video.currentTime = segment.start;
  }

  // ─── Sponsors: progress-bar markers ──────────────────────────────

  let markerResizeObserver = null;

  function renderMarkers() {
    removeMarkers();
    const duration = getVideo()?.duration;
    const progressBar = query('#movie_player .ytp-progress-bar');
    if (!activeSegments.length || !progressBar || !(duration > 0) || !Number.isFinite(duration)) return;

    const bar = document.createElement('div');
    bar.id = MARKER_BAR_ID;
    activeSegments.forEach((segment) => {
      const start = Math.min(segment.start, duration);
      const end = Math.min(segment.end, duration);
      const marker = document.createElement('div');
      marker.className = 'ysc-sponsor-marker';
      marker.title = 'Sponsor';
      marker.style.left = `${(start / duration) * 100}%`;
      marker.style.width = `${Math.max(((end - start) / duration) * 100, 0.15)}%`; // always a visible sliver
      bar.appendChild(marker);
    });
    progressBar.appendChild(bar);

    // .ytp-progress-bar is a tall invisible hit area. Match the line inside it, which
    // YouTube makes thicker on hover and in fullscreen.
    const line = progressBar.querySelector('.ytp-progress-list');
    if (!line) return;
    markerResizeObserver = new ResizeObserver(() => {
      const { height } = line.getBoundingClientRect();
      bar.style.height = height ? `${height}px` : '100%';
    });
    markerResizeObserver.observe(line);
  }

  function removeMarkers() {
    markerResizeObserver?.disconnect();
    byId(MARKER_BAR_ID)?.remove();
  }

  // ─── Sponsors: message on the player ─────────────────────────────
  // One pill that counts down to a sponsor, then says it was skipped. It lives inside
  // the player, so it also shows in theater mode and fullscreen.

  let toastTimer = null;

  /** Reused while the mode stays the same, so it doesn't re-animate on every tick. */
  function showToast(mode, text, action, hint, onAction) {
    let toast = byId(TOAST_ID);
    if (toast?.dataset.mode !== mode) {
      toast?.remove();
      const player = byId('movie_player');
      if (!player) return null;
      toast = document.createElement('div');
      toast.id = TOAST_ID;
      toast.dataset.mode = mode;
      toast.setAttribute('role', 'status');
      const count = document.createElement('span');
      count.className = 'ysc-toast-count';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ysc-btn ysc-toast-btn';
      toast.append(document.createElement('span'), count, button);
      // The player reads clicks as play/pause and keys as seek shortcuts.
      ['click', 'dblclick', 'pointerdown', 'mousedown', 'keydown'].forEach((type) => {
        toast.addEventListener(type, (e) => e.stopPropagation());
      });
      player.appendChild(toast);
    }
    clearTimeout(toastTimer);
    toast.classList.remove('ysc-toast-out');
    toast.firstChild.textContent = text;
    toast.lastChild.textContent = action;
    toast.lastChild.title = hint;
    toast.lastChild.onclick = onAction;
    return toast;
  }

  function showCountdown(segment, seconds) {
    const toast = showToast('countdown', 'Skipping in', 'Keep', 'Play this sponsor segment instead of skipping it', () => {
      keptKeys.add(segment.key);
      hideCountdown();
    });
    const count = toast?.querySelector('.ysc-toast-count');
    if (!count || count.textContent === String(seconds)) return;
    count.textContent = seconds;
    count.classList.remove('ysc-count-tick');
    void count.offsetWidth; // restart the pulse on every number
    count.classList.add('ysc-count-tick');
  }

  function hideCountdown() {
    if (byId(TOAST_ID)?.dataset.mode === 'countdown') removeToast();
  }

  function fadeToast() {
    byId(TOAST_ID)?.classList.add('ysc-toast-out');
    toastTimer = setTimeout(removeToast, 200);
  }

  function removeToast() {
    clearTimeout(toastTimer);
    byId(TOAST_ID)?.remove();
  }

  // ─── Keeping up with YouTube ─────────────────────────────────────

  /** Put back anything YouTube removed while redrawing. Does nothing when all is in place. */
  function refreshPage() {
    syncSponsorSegments();
    if (activeSegments.length && !byId(MARKER_BAR_ID)) renderMarkers(); // lost on fullscreen changes
    syncInfoChip();
    if (settings.studio_analytics_shortcut) replaceCreate();
    if (settings.speed_selector && isOnVideoPage()) injectSpeedBar();
    else removeSpeedBar();
  }

  function onNavigate() {
    // Many sponsors start at 0:00, so ask right away, and again because this event can
    // fire before the address shows the new video.
    later([0, 100, 300, 600, 1200], syncSponsorSegments);
    removeToast();
    removeMarkers();
    removeSpeedBar();
    setTimeout(() => { // YouTube redraws the page after navigating
      refreshPage();
      if (settings.center_player && isOnVideoPage()) window.dispatchEvent(new Event('resize'));
    }, 800);
  }

  function start() {
    if (started) return;
    started = true;

    let debounce = null;
    new MutationObserver(() => {
      clearTimeout(debounce);
      debounce = setTimeout(refreshPage, 300);
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('yt-navigate-finish', onNavigate);
    later([0, 500, 1500, 3000], refreshPage);
    // Pages that never stop changing would hold the observer back forever.
    setInterval(() => { if (settings.studio_analytics_shortcut) replaceCreate(); }, 1500);

    // Capture phase on the document, so these survive YouTube swapping the <video> element
    // and see events that don't bubble.
    const onVideo = (types, fn) => types.forEach((type) => document.addEventListener(type, fn, true));
    onVideo(['timeupdate'], onTimeUpdate);
    onVideo(['play'], (e) => {
      // Ads and hover previews fire `play` too; only the main video's speed is ours to set.
      if (e.target === getVideo() && !isAdPlaying()) showSpeed(currentSpeed);
    });
    onVideo(['durationchange'], (e) => {
      if (activeVideoId && e.target === getVideo() && !isAdPlaying()) refreshSegments();
    });
    onVideo(['pause', 'ended', 'ratechange'], tickWatchTime);
    onVideo(['keydown'], onKeydown);

    setInterval(tickWatchTime, 1000);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushOnHide(); });
    // Closing or discarding a tab doesn't always fire visibilitychange.
    window.addEventListener('pagehide', flushOnHide);
    document.addEventListener('freeze', flushOnHide);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    applySettings(Object.fromEntries(Object.entries(changes).map(([key, { newValue }]) => [key, newValue])));
  });

  // Nothing touches the page until the real settings arrive, or features someone turned off
  // would flash up. If storage never answers, start with the defaults after 2 seconds.
  const startWithDefaults = () => {
    if (started) return;
    applySettings(settings);
    start();
  };
  chrome.storage.sync.get(null).then((stored) => {
    if (stored.playback_speed === undefined) setSpeed(currentSpeed);
    applySettings({ ...settings, ...stored });
    start();
  }).catch(startWithDefaults);
  setTimeout(startWithDefaults, 2000);
})();
