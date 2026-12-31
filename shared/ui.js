/* Dashboard helpers: building elements, formatting, adding up days, bar lists, heatmap cells and tooltips. */

const { dayKey, addDays, amount } = globalThis.TubeTune;
export const $ = (id) => document.getElementById(id);

/** Create an element. Strings become text nodes, so text from YouTube is never read as HTML. */
export function el(tag, { dataset, style, ...props } = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  Object.assign(node.dataset, dataset);
  Object.assign(node.style, style);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

export const formatDate = (date, options) => date.toLocaleDateString(undefined, options);
export const parseDay = (key) => new Date(`${key}T00:00`);

export function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return `${hours}h ${minutes}m`;
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/** For tables, where a column of "0s" is noise. */
export const durationOrDash = (seconds) => (seconds >= 1 ? formatDuration(seconds) : '–');

// Average YouTube bitrate per resolution in MB per hour, video and audio. Rough by nature.
const MB_PER_HOUR = { 144: 40, 240: 65, 360: 130, 480: 235, 720: 615, 1080: 1100, 1440: 2500, 2160: 5000 };

/** MB implied by a { quality: seconds } map, or null when no quality was recorded. */
export function estimateMegabytes(byQuality) {
  const known = Object.entries(byQuality || {}).filter(([quality, seconds]) => MB_PER_HOUR[quality] && seconds > 0);
  return known.length ? known.reduce((sum, [quality, seconds]) => sum + (seconds / 3600) * MB_PER_HOUR[quality], 0) : null;
}

export function formatMegabytes(mb) {
  if (mb === null) return '–';
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB`;
  if (mb >= 1) return `${mb.toFixed(mb >= 10 ? 0 : 1)} MB`;
  return `${Math.round(mb * 1024)} KB`;
}

// ─── Adding up days ──────────────────────────────────────────────────

/** Day keys for the last n days, oldest first, ending today. */
export function lastDays(n) {
  return Array.from({ length: n }, (_, i) => dayKey(addDays(new Date(), i - n + 1)));
}

/** Totals over some days, with a Map of channels and one of videos. */
export function aggregate(source, keys) {
  const total = { watched: 0, skipped: 0, speedSaved: 0, videoCount: 0, byQuality: {}, channels: new Map(), videos: new Map() };
  const addQuality = (target, byQuality) => Object.entries(byQuality || {}).forEach(([quality, seconds]) => {
    target[quality] = (target[quality] || 0) + amount(seconds);
  });

  [...keys].sort().forEach((key) => {
    const day = source[key];
    if (!day) return;
    ['watched', 'skipped', 'speedSaved'].forEach((field) => { total[field] += amount(day[field]); });
    addQuality(total.byQuality, day.byQuality);

    Object.entries(day.channels).forEach(([id, saved]) => {
      if (!total.channels.has(id)) {
        total.channels.set(id, { id, name: id, avatar: '', watched: 0, skipped: 0, byQuality: {}, videoIds: new Set(), watchedIds: new Set() });
      }
      const channel = total.channels.get(id);
      channel.name = saved.name || channel.name;
      channel.avatar = saved.avatar || channel.avatar;
      channel.watched += amount(saved.watched);
      channel.skipped += amount(saved.skipped);
      addQuality(channel.byQuality, saved.byQuality);

      Object.entries(saved.videos).forEach(([videoId, info]) => {
        if (!total.videos.has(videoId)) total.videos.set(videoId, { id: videoId, title: '', watched: 0, skipped: 0 });
        const video = total.videos.get(videoId);
        video.title = info?.title || video.title;
        video.channelName = channel.name;
        video.lastDay = key;
        video.watched += amount(info?.watched);
        video.skipped += amount(info?.skipped);
        channel.videoIds.add(videoId);
        // Only watched videos count, or skip-only ones would drag every average down.
        if (amount(info?.watched)) channel.watchedIds.add(videoId);
      });
    });
  });
  total.videoCount = [...total.videos.values()].filter((video) => video.watched > 0).length;
  return total;
}

/** Channels with any time in `field`, largest first. */
export const topChannels = (total, field) => [...total.channels.values()].filter((c) => c[field] > 0).sort((a, b) => b[field] - a[field]);

// ─── Messages ────────────────────────────────────────────────────────

let bannerTimer;
/** A message at the top of the page. Errors stay; anything else goes away by itself. */
export function showBanner(message, isError = false) {
  clearTimeout(bannerTimer);
  $('banner').textContent = message;
  $('banner').classList.toggle('error', isError);
  if (message && !isError) bannerTimer = setTimeout(() => showBanner(''), 8000);
}

// ─── Drawing ─────────────────────────────────────────────────────────

/** Channel picture, or its first letter. Only YouTube's image hosts: a backup file could name any address. */
export function avatar(name, url) {
  const letter = name.trim().charAt(0).toUpperCase() || '?';
  const wrap = el('span', { className: 'avatar', ariaHidden: 'true' }, letter);
  if (/^https:\/\/[\w-]+\.(ggpht|googleusercontent)\.com\//.test(url)) {
    const img = el('img', { src: url, alt: '', referrerPolicy: 'no-referrer' });
    img.addEventListener('load', () => wrap.replaceChildren(img));
  }
  return wrap;
}

export const videoLink = (id, title) => el('a', {
  href: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, target: '_blank', rel: 'noreferrer', title: title || id
}, title || id);

/** A list of labelled bars. rows: [{ label, seconds, picture, muted }], largest first. */
export function renderBars(container, rows, emptyText) {
  if (!rows.length) {
    container.replaceChildren(el('p', { className: 'empty' }, emptyText));
    return;
  }
  container.replaceChildren(...rows.map(({ label, seconds, picture, muted }) => el('div', { className: 'bar-row' },
    picture,
    el('span', { className: 'name', title: label }, label),
    el('span', { className: 'num' }, formatDuration(seconds)),
    el('div', { className: 'track' }, el('i', {
      className: muted ? 'muted' : '', style: { width: `${Math.max(1, (seconds / rows[0].seconds) * 100)}%` }
    }))
  )));
}

/** One heatmap square, shaded in 4 steps up to the busiest one. Under a minute counts as nothing. */
export function heatCell(seconds, peak, when) {
  const level = seconds < 60 ? '' : `l${Math.min(4, Math.ceil((seconds / peak) * 4))}`;
  return el('i', {
    className: `heat ${level}`, dataset: { tip: `${when}: ${seconds >= 60 ? formatDuration(seconds) : 'nothing watched'}` }
  });
}

// One tooltip for everything with a data-tip.
(() => {
  const tip = el('div', { className: 'tip', hidden: true });
  document.body.append(tip);
  document.addEventListener('pointerover', (event) => {
    const target = event.target.closest('[data-tip]');
    tip.hidden = !target;
    if (!target) return;
    tip.textContent = target.dataset.tip;
    const box = target.getBoundingClientRect();
    const left = box.left + box.width / 2 - tip.offsetWidth / 2;
    tip.style.left = `${Math.max(8, Math.min(left, document.documentElement.clientWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, box.top - tip.offsetHeight - 6)}px`;
  });
  document.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true, capture: true });
})();
