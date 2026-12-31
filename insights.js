/* The parts of the dashboard that look past the chosen range: weekly summary, year and
   hour heatmaps, channel categories and history search. analytics.js calls renderInsights. */

import {
  $, el, formatDate, parseDay, formatDuration, lastDays, aggregate, topChannels, showBanner, avatar,
  videoLink, renderBars, heatCell
} from './shared/ui.js';

const { dayKey, addDays } = globalThis.TubeTune;

const CATEGORY_KEY = 'channel_categories'; // picked by hand, synced
const GENRE_KEY = 'channel_genres';        // read from YouTube, kept on this device
const CATEGORIES = ['Learning', 'Tech', 'Entertainment', 'Music', 'News', 'Gaming', 'Other'];
const UNSORTED = 'Not sorted';
// YouTube's own video categories, mapped onto ours. The rest of its list is entertainment.
const GENRES = {
  'Education': 'Learning', 'Howto & Style': 'Learning', 'Science & Technology': 'Tech', 'Music': 'Music',
  'News & Politics': 'News', 'Gaming': 'Gaming', 'Nonprofits & Activism': 'Other'
};
const ENTERTAINMENT = ['Entertainment', 'Comedy', 'Film & Animation', 'People & Blogs', 'Pets & Animals',
  'Travel & Events', 'Autos & Vehicles', 'Sports', 'Shows', 'Movies', 'Trailers'];

let days = {};
let range = aggregate({}, []);
let everything = range;
let categories = {};
let genres = null;               // null until loaded
const triedChannels = new Set(); // looked up since the page opened, so failures aren't repeated

// ─── Weekly summary ──────────────────────────────────────────────

function renderSummary() {
  const week = aggregate(days, lastDays(7));
  if (week.watched < 60) {
    $('week-summary').textContent = 'Nothing watched in the last 7 days yet.';
    return;
  }
  const top = topChannels(week, 'watched').slice(0, 3);
  const share = Math.round((top.reduce((sum, channel) => sum + channel.watched, 0) / week.watched) * 100);
  const names = new Intl.ListFormat('en-GB').format(top.map((channel) => channel.name));
  const saved = week.skipped + week.speedSaved;
  $('week-summary').textContent = `In the last 7 days you watched ${formatDuration(week.watched)}` +
    `${top.length ? `, ${share}% of it from ${names}` : ''}.` +
    `${saved >= 30 ? ` TubeTune saved you ${formatDuration(saved)}.` : ''}`;
}

// ─── Year heatmap and streaks ────────────────────────────────────

const watchedOn = (key) => days[key]?.watched >= 60;

function streakText() {
  // Today may not have started yet, so a streak that reached yesterday still counts.
  let date = watchedOn(dayKey()) ? new Date() : addDays(new Date(), -1);
  let current = 0;
  for (; watchedOn(dayKey(date)); date = addDays(date, -1)) current += 1;

  let longest = 0;
  let run = 0;
  Object.keys(days).filter(watchedOn).sort().forEach((key, i, keys) => {
    run = i > 0 && keys[i - 1] === dayKey(addDays(parseDay(key), -1)) ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  const count = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
  return `${current ? `${count(current)} in a row now, longest` : 'Longest run'} ${count(longest)}`;
}

function renderYear() {
  // 53 columns of weeks starting on Sunday, ending this week, with month names on top.
  const start = addDays(new Date(), -(52 * 7 + new Date().getDay()));
  const dates = Array.from({ length: 52 * 7 + new Date().getDay() + 1 }, (_, i) => addDays(start, i));
  const watched = dates.map((date) => days[dayKey(date)]?.watched || 0);
  const peak = Math.max(1, ...watched);
  const months = dates
    .map((date, i) => ({ date, column: Math.floor(i / 7) + 1 }))
    .filter(({ date, column }) => date.getDate() === 1 && column < 52)
    .map(({ date, column }) => el('span', { style: { gridColumn: `${column} / span 4` } }, formatDate(date, { month: 'short' })));
  $('year').replaceChildren(...months, ...dates.map((date, i) =>
    heatCell(watched[i], peak, formatDate(date, { weekday: 'short', month: 'short', day: 'numeric' }))));
  $('streak-text').textContent = streakText();
  $('year-scroll').scrollLeft = $('year-scroll').scrollWidth; // on a narrow screen, start at today
}

// ─── Time of day, over the last 90 days ──────────────────────────

function renderHours() {
  const totals = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  lastDays(90).forEach((key) => {
    const weekday = parseDay(key).getDay();
    Object.entries(days[key]?.byHour || {}).forEach(([hour, seconds]) => { totals[weekday][hour] += seconds; });
  });
  const peak = Math.max(1, ...totals.flat());
  const hourName = (hour) => new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric' });
  const dayName = (weekday, style) => formatDate(new Date(2000, 0, 2 + weekday), { weekday: style }); // 2 Jan 2000 was a Sunday

  $('hours').replaceChildren(
    el('span'), // the corner above the day names
    ...[0, 6, 12, 18].map((hour) => el('span', { style: { gridColumn: 'span 6' } }, hourName(hour))),
    ...[1, 2, 3, 4, 5, 6, 0].flatMap((weekday) => [
      el('span', { className: 'day' }, dayName(weekday, 'short')),
      ...totals[weekday].map((seconds, hour) => heatCell(seconds, peak, `${dayName(weekday, 'short')} ${hourName(hour)}`))
    ])
  );
  const busiest = totals.flat().indexOf(peak);
  $('hour-peak').textContent = peak >= 60 && busiest >= 0
    ? `Busiest: ${dayName(Math.floor(busiest / 24), 'long')}s around ${hourName(busiest % 24)}`
    : 'Last 90 days';
}

// ─── Categories ──────────────────────────────────────────────────

const autoCategory = (id) => GENRES[genres?.[id]] || (ENTERTAINMENT.includes(genres?.[id]) ? 'Entertainment' : '');
// A category picked by hand always wins over the automatic one.
const categoryOf = (id) => categories[id] || autoCategory(id) || UNSORTED;

function renderCategoryBars() {
  const totals = {};
  range.channels.forEach((channel) => {
    const category = categoryOf(channel.id);
    totals[category] = (totals[category] || 0) + channel.watched;
  });
  renderBars($('category-bars'), Object.entries(totals)
    .filter(([, seconds]) => seconds > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([label, seconds]) => ({ label, seconds, muted: label === UNSORTED })), 'No watch time in this range.');
}

function renderCategoryEditor() {
  const list = $('category-list');
  if (list.contains(document.activeElement)) return; // someone is picking a category
  list.replaceChildren(...topChannels(everything, 'watched').slice(0, 60).map((channel) => {
    const auto = autoCategory(channel.id);
    const select = el('select', { ariaLabel: `Category for ${channel.name}` },
      el('option', { value: '' }, auto ? `Auto: ${auto}` : UNSORTED),
      ...CATEGORIES.map((category) => el('option', {}, category)));
    select.value = categories[channel.id] || '';
    select.addEventListener('change', () => {
      if (select.value) categories[channel.id] = select.value;
      else delete categories[channel.id];
      chrome.storage.sync.set({ [CATEGORY_KEY]: categories })
        .catch((error) => showBanner(`Category not saved: ${error.message}`, true));
      renderCategoryBars();
    });
    return el('div', { className: 'category-row' }, avatar(channel.name, channel.avatar), el('span', { className: 'name' }, channel.name), select);
  }));
}

/** The category YouTube gave a video. Throws if YouTube can't be reached, so it's tried again another day. */
async function fetchGenre(videoId) {
  const response = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, { credentials: 'omit' });
  if (!response.ok) throw new Error(`YouTube responded ${response.status}`);
  const html = await response.text();
  const match = html.match(/"category":"([^"]+)"/) || html.match(/itemprop="genre" content="([^"]+)"/);
  return match ? match[1].replace(/\\u0026|&amp;/g, '&') : '';
}

/** Look up each new channel's category once, from one of its watched videos. */
async function autoSort() {
  if (!genres) return;
  const todo = [...everything.channels.values()].filter(({ id }) => !(id in genres) && !triedChannels.has(id));
  todo.forEach(({ id }) => triedChannels.add(id));
  // A few at a time, so a long history doesn't fire hundreds of requests at once.
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.allSettled(todo.slice(i, i + 4).map(async ({ id, videoIds }) => {
      const [videoId] = videoIds;
      genres[id] = videoId ? await fetchGenre(videoId) : '';
    }));
    chrome.storage.local.set({ [GENRE_KEY]: genres }).catch(() => {});
    renderCategoryBars();
    renderCategoryEditor();
  }
}

// ─── Search history ──────────────────────────────────────────────

function search() {
  const query = $('history-search').value.trim();
  const matches = (text) => text.toLowerCase().includes(query.toLowerCase());
  const found = !query ? [] : [...everything.videos.values()]
    .filter((video) => matches(video.title) || matches(video.channelName))
    .sort((a, b) => b.lastDay.localeCompare(a.lastDay))
    .slice(0, 50);

  if (!query) $('search-note').textContent = 'Searches everything saved, not only this range.';
  else $('search-note').textContent = found.length ? '' : `No videos match “${query}”.`;
  $('search-results').replaceChildren(...found.map((video) => el('li', {}, videoLink(video.id, video.title), el('small', {}, [
    video.channelName,
    formatDate(parseDay(video.lastDay), { month: 'short', day: 'numeric', year: 'numeric' }),
    video.watched >= 1 ? `watched ${formatDuration(video.watched)}` : ''
  ].filter(Boolean).join(', ')))));
}

let searchTimer;
$('history-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(search, 150);
});

// ─── Loading ─────────────────────────────────────────────────────

Promise.all([
  chrome.storage.local.get({ [GENRE_KEY]: {} }).catch(() => ({})),
  chrome.storage.sync.get({ [CATEGORY_KEY]: {} }).catch(() => ({}))
]).then(([local, sync]) => {
  genres = local[GENRE_KEY] || {};
  categories = sync[CATEGORY_KEY] || {};
  renderCategoryBars();
  renderCategoryEditor();
  autoSort();
});

/** The chosen range changed, but not the data. */
export function renderInsightsRange(nextRange) {
  range = nextRange;
  renderCategoryBars();
}

export function renderInsights(nextDays) {
  days = nextDays;
  everything = aggregate(days, Object.keys(days));
  renderSummary();
  renderYear();
  renderHours();
  renderCategoryEditor();
  search();
  autoSort();
}
