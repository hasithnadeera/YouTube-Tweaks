/* The dashboard: the chosen range, totals, chart, bars and tables, plus export, import and reset. */

import './settings.js';
import { renderInsights, renderInsightsRange } from './insights.js';
import {
  $, el, formatDate, parseDay, formatDuration, durationOrDash, estimateMegabytes, formatMegabytes,
  lastDays, aggregate, topChannels, showBanner, avatar, videoLink, renderBars
} from './shared/ui.js';

const {
  ANALYTICS_KEY, STATS_KEY, WRITE_ERROR_KEY, SCHEMA_VERSION, isObject, readAnalytics, readStats, mergeDays, mergeStats, dayKey, addDays, amount
} = globalThis.TubeTune;

const MAX_RANGE_DAYS = 366;
const MAX_IMPORT_BYTES = 20 * 1024 * 1024; // Chrome lets an extension store about 10 MB
const TABLE_ROWS = 10;                     // shown before "Show all"

let days = {};
let range = 'day';
let rangeKeys = [];
let renderedOn = '';  // the date of the last full render
let stale = false;    // data changed while this tab was in the background

// ─── Range ───────────────────────────────────────────────────────────

function customKeys() {
  const [start, end] = [$('date-from').value, $('date-to').value].sort().map(parseDay); // backwards is a slip, not an empty range
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return { error: 'Pick a start and an end date.' };
  const length = Math.round((end - start) / 86400000) + 1;
  if (length > MAX_RANGE_DAYS) return { error: `That range is ${length} days. Pick ${MAX_RANGE_DAYS} days or fewer.` };
  return { keys: Array.from({ length }, (_, i) => dayKey(addDays(start, i))) };
}

function setRange(next) {
  range = next;
  document.querySelectorAll('[data-range]').forEach((button) => {
    button.ariaPressed = String(button.dataset.range === range);
  });
  $('custom-range').hidden = range !== 'custom';
  renderRange();
}

// ─── Trend chart ─────────────────────────────────────────────────────

/** Bars by hour for one day, by day up to a month, and by week beyond that. */
function trendPoints(keys) {
  const point = (label, tip, watched, saved) => ({ label, tip, watched, saved });
  const totals = (key) => [amount(days[key]?.watched), amount(days[key]?.skipped) + amount(days[key]?.speedSaved)];
  const date = (key, options = { month: 'short', day: 'numeric' }) => formatDate(parseDay(key), options);

  if (keys.length === 1) {
    return ['hour', Array.from({ length: 24 }, (_, hour) => {
      const name = new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric' });
      return point(name, name, amount(days[keys[0]]?.byHour?.[hour]), 0);
    })];
  }
  if (keys.length <= 31) {
    const label = keys.length <= 7 ? { weekday: 'short' } : undefined;
    return ['day', keys.map((key) => point(date(key, label), date(key, { weekday: 'short', month: 'short', day: 'numeric' }), ...totals(key)))];
  }
  const weeks = [];
  for (let i = 0; i < keys.length; i += 7) {
    const week = keys.slice(i, i + 7);
    const sums = week.map(totals).reduce((a, b) => [a[0] + b[0], a[1] + b[1]]);
    weeks.push(point(date(week[0]), `${date(week[0])} – ${date(week.at(-1))}`, ...sums));
  }
  return ['week', weeks];
}

function renderTrend(keys) {
  const [unit, points] = trendPoints(keys);
  const peak = Math.max(60, ...points.map((p) => p.watched + p.saved));
  const minute = 60;
  const hour = 3600;
  const step = [minute, 5 * minute, 15 * minute, 30 * minute, hour, 2 * hour, 3 * hour, 6 * hour, 12 * hour, 24 * hour]
    .find((size) => peak / size <= 4) || 48 * hour;
  const top = Math.ceil(peak / step) * step;
  const percent = (value) => `${(value / top) * 100}%`;
  const labelEvery = Math.ceil(points.length / 8);
  const describe = (p) => `${p.tip}: ${formatDuration(p.watched)} watched${unit === 'hour' ? '' : `, ${formatDuration(p.saved)} saved`}`;

  const lines = [];
  for (let value = 0; value <= top; value += step) {
    lines.push(el('span', { className: 'line', style: { bottom: percent(value) } }, value && (value % hour ? `${value / minute}m` : `${value / hour}h`)));
  }
  $('trend-chart').replaceChildren(
    el('div', { className: 'lines' }, ...lines),
    ...points.map((p, i) => el('div', { className: 'column', dataset: { tip: describe(p) } },
      el('i', { className: 'saved', style: { height: percent(p.saved) } }),
      el('i', { className: 'watched', style: { height: percent(p.watched) } }),
      i % labelEvery ? null : el('span', {}, p.label)))
  );
  $('trend-chart').ariaLabel = points.filter((p) => p.watched).map(describe).join('. ') || 'Nothing watched in this range';
  $('trend-title').textContent = `Watch time by ${unit}`;
  $('legend-saved').hidden = unit === 'hour'; // time saved isn't recorded by hour
}

// ─── Tables ──────────────────────────────────────────────────────────

/** Fill a table with the first rows, and a button for the rest. */
function renderTable(body, rows, emptyText) {
  const table = body.closest('table');
  const oldButton = table.parentElement.querySelector('.show-all');
  const expanded = oldButton?.ariaExpanded === 'true';
  oldButton?.remove();
  body.replaceChildren(...(rows.length ? rows : [
    el('tr', {}, el('td', { className: 'empty', colSpan: table.tHead.rows[0].cells.length }, emptyText))
  ]));
  if (rows.length <= TABLE_ROWS) return;

  const button = el('button', { className: 'btn show-all', type: 'button' });
  const setExpanded = (open) => {
    button.ariaExpanded = String(open);
    button.textContent = open ? 'Show fewer' : `Show all ${rows.length}`;
    rows.slice(TABLE_ROWS).forEach((row) => { row.hidden = !open; });
  };
  button.addEventListener('click', () => setExpanded(button.ariaExpanded !== 'true'));
  setExpanded(expanded);
  table.after(button);
}

const numberCell = (text) => el('td', { className: 'num' }, String(text));
const byWatched = (a, b) => b.watched - a.watched || b.skipped - a.skipped;
const isActive = (item) => item.watched > 0 || item.skipped > 0;

function videoRow(video) {
  const thumb = el('img', {
    src: `https://i.ytimg.com/vi/${encodeURIComponent(video.id)}/default.jpg`, alt: '', width: 64, height: 36,
    loading: 'lazy', referrerPolicy: 'no-referrer'
  });
  thumb.addEventListener('error', () => { thumb.style.visibility = 'hidden'; });
  return el('tr', {},
    el('td', {}, el('div', { className: 'media' }, thumb, el('div', {}, videoLink(video.id, video.title), el('small', {}, video.channelName)))),
    numberCell(formatDuration(video.watched)), numberCell(durationOrDash(video.skipped)));
}

function channelRow(channel) {
  const videos = channel.watchedIds.size;
  return el('tr', {},
    el('td', {}, el('div', { className: 'media' }, avatar(channel.name, channel.avatar), channel.name)),
    numberCell(formatDuration(channel.watched)), numberCell(durationOrDash(channel.skipped)), numberCell(videos),
    numberCell(videos ? formatDuration(channel.watched / videos) : '–'),
    numberCell(formatMegabytes(estimateMegabytes(channel.byQuality))));
}

// ─── Rendering ───────────────────────────────────────────────────────

/** Everything that depends on the chosen range. */
function renderRange() {
  const { keys = [], error = '' } = range === 'custom' ? customKeys() : { keys: lastDays({ day: 1, week: 7, month: 30 }[range]) };
  $('range-error').textContent = error;
  rangeKeys = keys;
  const total = aggregate(days, keys);

  $('stat-watched').textContent = formatDuration(total.watched);
  $('stat-saved').textContent = formatDuration(total.skipped + total.speedSaved);
  $('stat-saved-sub').textContent = [
    total.skipped >= 1 ? `${formatDuration(total.skipped)} skipping sponsors` : '',
    total.speedSaved >= 1 ? `${formatDuration(total.speedSaved)} watching faster` : ''
  ].filter(Boolean).join('\n');
  $('stat-videos').textContent = total.videoCount;
  $('stat-channels').textContent = total.channels.size;
  $('stat-data').textContent = formatMegabytes(estimateMegabytes(total.byQuality));

  renderTrend(keys);
  ['watched', 'skipped'].forEach((field) => {
    renderBars($(field === 'watched' ? 'channel-bars' : 'skip-bars'), topChannels(total, field).slice(0, 8).map((channel) => ({
      label: channel.name, seconds: channel[field], picture: avatar(channel.name, channel.avatar)
    })), field === 'watched' ? 'No watch time in this range.' : 'No sponsors skipped in this range.');
  });
  renderTable($('video-rows'), [...total.videos.values()].filter(isActive).sort(byWatched).slice(0, 25).map(videoRow),
    'No videos in this range yet.');
  renderTable($('channel-rows'), [...total.channels.values()].filter(isActive).sort(byWatched).map(channelRow),
    'No activity in this range yet. Watch something on YouTube to fill this in.');
  renderInsightsRange(total);
}

function render() {
  stale = false;
  renderedOn = dayKey();
  $('date-from').max = renderedOn;
  $('date-to').max = renderedOn;
  renderInsights(days);
  renderRange();
}

/** New data arrives every few seconds while a video plays, so a tab nobody is looking at waits. */
function renderWhenVisible() {
  if (document.hidden) stale = true;
  else render();
}

function showWriteError(writeError) {
  showBanner(writeError ? `Some activity could not be saved (${writeError.message}). ` +
    'Export your data, then keep less history in Settings or reset.' : '', true);
}

// ─── Export, import and reset ────────────────────────────────────────

const loadSaved = async () => {
  const data = await chrome.storage.local.get([ANALYTICS_KEY, STATS_KEY]);
  return { analytics: readAnalytics(data[ANALYTICS_KEY]), stats: readStats(data[STATS_KEY]) };
};

function download(extension, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  el('a', { href: url, download: `tubetune-${dayKey()}.${extension}` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Quoted, and with a leading =, +, - or @ disarmed so a spreadsheet can't run a title as a formula. */
function csvField(value) {
  const text = String(value).replace(/^(?=[=+\-@\t\r])/, "'");
  return `"${text.replaceAll('"', '""')}"`;
}

function exportCsv() {
  const rows = rangeKeys.flatMap((key) => Object.entries(days[key]?.channels || {}).map(([id, channel]) => [
    key, id, channel.name || id, Math.round(amount(channel.watched)), Math.round(amount(channel.skipped)), amount(channel.skipCount),
    Object.values(channel.videos).filter((video) => amount(video?.watched)).length,
    estimateMegabytes(channel.byQuality)?.toFixed(1) ?? ''
  ].map(csvField).join(',')));
  const header = 'date,channel_id,channel_name,watched_seconds,skipped_seconds,skip_count,videos,est_data_mb';
  download('csv', 'text/csv;charset=utf-8', [header, ...rows].join('\r\n'));
}

async function exportJson() {
  const { analytics, stats } = await loadSaved();
  const backup = { schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), [ANALYTICS_KEY]: analytics, [STATS_KEY]: stats };
  download('json', 'application/json', JSON.stringify(backup, null, 2));
}

async function importJson(file) {
  if (file.size > MAX_IMPORT_BYTES) throw new Error('that file is too big to be a TubeTune backup');
  let backup = null;
  try {
    backup = JSON.parse(await file.text());
  } catch { /* handled below: not JSON means not a backup */ }
  if (!isObject(backup?.[ANALYTICS_KEY]?.days)) {
    throw new Error('that file isn’t a TubeTune backup. Choose a .json file exported from this page');
  }
  const { analytics, stats } = await loadSaved();
  mergeDays(analytics.days, backup[ANALYTICS_KEY].days);
  mergeStats(stats, backup[STATS_KEY]);
  await chrome.storage.local.set({ [ANALYTICS_KEY]: analytics, [STATS_KEY]: stats });
  showBanner(`Imported ${file.name}.`);
}

async function reset() {
  await chrome.storage.local.set({ [ANALYTICS_KEY]: readAnalytics(), [STATS_KEY]: readStats() });
  await chrome.storage.local.remove(WRITE_ERROR_KEY);
  showBanner('Analytics reset.');
}

const orShowError = (what, action) => action.catch((error) => showBanner(`${what} failed: ${error.message}.`, true));

$('data-menu').addEventListener('click', (event) => { if (event.target.closest('button')) $('data-menu').hidePopover(); });
$('btn-export-csv').addEventListener('click', exportCsv);
$('btn-export-json').addEventListener('click', () => orShowError('Export', exportJson()));
$('btn-import').addEventListener('click', () => $('input-import').click());
$('input-import').addEventListener('change', ({ target }) => {
  const [file] = target.files;
  target.value = ''; // so the same file can be picked again after a failure
  if (file) orShowError('Import', importJson(file));
});
$('btn-reset').addEventListener('click', () => {
  const count = Object.keys(days).length;
  $('reset-detail').textContent = `This deletes ${count === 1 ? '1 day' : `${count} days`} of watch history and can’t be undone. ` +
    'To keep a copy, choose Data, then Export JSON first.';
  $('reset-dialog').returnValue = '';
  $('reset-dialog').showModal();
});
$('reset-dialog').addEventListener('close', ({ target }) => { if (target.returnValue === 'reset') orShowError('Reset', reset()); });

// ─── Start ───────────────────────────────────────────────────────────

document.querySelectorAll('[data-range]').forEach((button) => {
  button.addEventListener('click', () => setRange(button.dataset.range));
});
[$('date-from').value, $('date-to').value] = [lastDays(7)[0], lastDays(1)[0]];
$('custom-range').addEventListener('change', renderRange);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[ANALYTICS_KEY]) {
    ({ days } = readAnalytics(changes[ANALYTICS_KEY].newValue));
    renderWhenVisible();
  }
  if (changes[WRITE_ERROR_KEY]?.newValue) showWriteError(changes[WRITE_ERROR_KEY].newValue);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (stale || renderedOn !== dayKey())) render();
});

chrome.storage.local.get([ANALYTICS_KEY, WRITE_ERROR_KEY]).then((data) => {
  ({ days } = readAnalytics(data[ANALYTICS_KEY]));
  render();
  if (data[WRITE_ERROR_KEY]) showWriteError(data[WRITE_ERROR_KEY]);
});
