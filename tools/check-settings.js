'use strict';
// Checks the settings list, that every setting is wired up, that hide rules stay safe,
// and that saved analytics are read, added to and imported correctly. Node built-ins only.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

const contentJs = read('content.js');
const stylesCss = read('styles.css');
const readme = read('README.md');
const sandbox = {};
vm.runInNewContext(read('shared/common.js'), sandbox);
const { TubeTune } = sandbox;
const plain = (value) => JSON.parse(JSON.stringify(value)); // drop the sandbox's own prototypes

// [settingKey, requiredSelectorSubstrings[], readmeKeyword]
const FEATURES = [
  [
    'hide_playables',
    ['a[href^="/playables"]', 'ytd-guide-entry-renderer', 'ytd-mini-guide-entry-renderer'],
    'Playables'
  ],
  [
    'hide_end_screens',
    ['.ytp-ce-element', '.ytp-cards-teaser', '.ytp-endscreen-content'],
    'end screens'
  ],
  [
    'hide_feed_clutter',
    [
      'start_radio=1',
      'ytd-radio-renderer',
      'ytd-statement-banner-renderer',
      'ytd-banner-promo-renderer',
      '#masthead-ad',
      '/feed/storefront',
      'ytd-post-renderer'
    ],
    'Home feed cleanup'
  ]
];

// Body classes whose selectors must stay anchored (no feed/result containers).
const GUARDED_CLASSES = ['ysc-hide-playables', 'ysc-hide-feed-clutter'];
const FORBIDDEN_CONTAINERS =
  /ytd-item-section-renderer:has|ytd-section-list-renderer|ytd-rich-grid-renderer|#contents:has|#primary:has|#secondary:has/;
// Generic item/shelf tags: holding ordinary videos, so a rule ending in one must be
// narrowed by a :has() that names a link target or a feature-specific component.
const GENERIC_ITEM_TAGS = [
  'ytd-rich-item-renderer',
  'ytd-rich-section-renderer',
  'ytd-rich-shelf-renderer',
  'ytd-rich-grid-row',
  'ytd-rich-grid-media',
  'ytd-shelf-renderer',
  'ytd-item-section-renderer',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-grid-video-renderer',
  'ytd-playlist-video-renderer',
  'ytd-reel-shelf-renderer',
  'ytd-horizontal-card-list-renderer',
  'grid-shelf-view-model',
  'yt-lockup-view-model'
];
// Components that only appear for the hidden feature, so they are safe :has() anchors.
const FEATURE_COMPONENT_TAGS = [
  'ytd-radio-renderer',
  'ytd-compact-radio-renderer',
  'ytd-statement-banner-renderer',
  'ytd-banner-promo-renderer',
  'ytd-primetime-promo-renderer',
  'ytd-mealbar-promo-renderer',
  'ytd-ad-slot-renderer',
  'ytd-post-renderer',
  'ytd-backstage-post-thread-renderer',
  'ytd-mini-game-card-view-model'
];
const MIN_HREF_VALUE_LENGTH = 6;

const bodyClass = (key) => `ysc-${key.replaceAll('_', '-')}`;

// Split on a separator at depth 0, outside quotes and brackets.
function splitTopLevel(text, isSeparator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && isSeparator(ch)) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function extractSelectors(css, className) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  for (const m of stripped.matchAll(/([^{}]+)\{/g)) {
    for (const sel of splitTopLevel(m[1], (c) => c === ',')) {
      if (sel.startsWith(`body.${className}`)) selectors.push(sel.replace(/\s+/g, ' '));
    }
  }
  return selectors;
}

const failures = [];
function check(name, fn) {
  try {
    fn();
  } catch (err) {
    failures.push(`${name}: ${err.message.split('\n')[0]}`);
  }
}

// a. Every switch does something: it styles the page through its body class, or content.js uses it.
check('settings list', () => {
  assert(TubeTune.SWITCHES.length >= 14, 'settings are missing from shared/common.js');
  const keys = TubeTune.SWITCHES.map(([key]) => key);
  assert.equal(new Set(keys).size, keys.length, 'a setting is listed twice');
});
for (const [key, group, label, hint] of TubeTune.SWITCHES) {
  check(`setting ${key}`, () => {
    assert(group && label && hint, 'needs a group, a label and a hint');
    const wired = extractSelectors(stylesCss, bodyClass(key)).length > 0 ||
      contentJs.includes(`settings.${key}`) || new RegExp(`^ {4}${key}[:,]`, 'm').test(contentJs);
    assert(wired, 'nothing in styles.css or content.js uses it');
  });
}

// b. Stored values that aren't booleans fall back to the default (v5.0.0-2.2.1, v5.0.0-15.3.5),
// and a key absent from a partial storage update is left alone.
check('stored switch values', () => {
  assert.deepEqual([true, false, 'false', 0, null, undefined].map(TubeTune.switchValue), [true, false, true, true, true, true]);
  assert(contentJs.includes('if (!Object.hasOwn(changes, key)) return;'), 'content.js must skip absent keys');
  assert(contentJs.includes('settings[key] = switchValue(changes[key]);'), 'content.js must validate stored switches');
});

// c. Feature table.
for (const [key, required, keyword] of FEATURES) {
  check(`feature ${key}`, () => {
    const selectors = extractSelectors(stylesCss, bodyClass(key));
    for (const sub of required) {
      assert(selectors.some((s) => s.includes(sub)), `styles.css lacks a ${bodyClass(key)} selector containing ${sub}`);
    }
    assert(readme.includes(keyword), `README.md does not mention ${keyword}`);
  });
}

// d. Saved analytics.
const videoDay = () => ({
  watched: 100, skipped: 10, skipCount: 1, speedSaved: 50, byQuality: { 1080: 100 }, byHour: { 21: 100 },
  channels: { '@c': { name: 'C', avatar: '', watched: 100, skipped: 10, skipCount: 1, speedSaved: 50, byQuality: { 1080: 100 },
    videos: { v1: { title: 'T', watched: 100, skipped: 10 } } } }
});
check('import into an empty history keeps every number', () => {
  const days = {};
  TubeTune.mergeDays(days, { '2026-01-01': videoDay() });
  assert.deepEqual(plain(days), { '2026-01-01': videoDay() });
});
check('import adds to what is there', () => {
  const days = { '2026-01-01': videoDay() };
  TubeTune.mergeDays(days, { '2026-01-01': videoDay() });
  const day = days['2026-01-01'];
  assert.deepEqual([day.watched, day.speedSaved, day.byHour[21], day.channels['@c'].speedSaved, day.channels['@c'].videos.v1.watched], [200, 100, 200, 100, 200]);
});
check('import ignores anything that is not analytics', () => {
  const days = {};
  const hostile = JSON.parse('{"nonsense":{"watched":5},"__proto__":{"watched":5},"2026-01-02":{"watched":"99","skipped":-5,"byHour":{"99":5},' +
    '"channels":{"__proto__":{"watched":7,"name":"x"},"c":{"name":{"a":1},"watched":1,"videos":{"__proto__":{"title":"x"},"v":"text"}}}},"2026-01-03":[1]}');
  TubeTune.mergeDays(days, hostile);
  assert.deepEqual(Object.keys(days), ['2026-01-02']);
  assert.deepEqual([days['2026-01-02'].watched, days['2026-01-02'].skipped, days['2026-01-02'].channels.c.name], [0, 0, 'c']);
  assert.equal({}.watched, undefined, 'an import must not reach Object.prototype');
});
check('version 1 history is upgraded', () => {
  const { days } = TubeTune.readAnalytics({ days: { '2025-01-01': { watched: 9, channels: { c: { watched: 9, videoIds: ['a', 'b'] } } }, bad: 3 } });
  assert.deepEqual(Object.keys(days), ['2025-01-01']);
  assert.deepEqual(Object.keys(days['2025-01-01'].channels.c.videos), ['a', 'b']);
});
check('undoing a skip removes its tally', () => {
  const stats = TubeTune.readStats();
  TubeTune.addToStat(stats.byCategory, 'sponsor', { seconds: 30, count: 1 });
  TubeTune.addToStat(stats.byCategory, 'sponsor', { seconds: -30, count: -1 });
  assert.deepEqual(plain(stats.byCategory), {});
});

// Balanced-parenthesis arguments of every :has( ... ) in a compound selector.
function hasArguments(compound) {
  const args = [];
  let from = 0;
  for (;;) {
    const at = compound.indexOf(':has(', from);
    if (at < 0) return args;
    let depth = 0;
    let end = -1;
    for (let i = at + 4; i < compound.length; i++) {
      if (compound[i] === '(') depth++;
      else if (compound[i] === ')' && --depth === 0) { end = i; break; }
    }
    if (end < 0) { args.push(null); return args; } // unbalanced
    args.push(compound.slice(at + 5, end));
    from = end + 1;
  }
}

const hrefMatch = /\[href\s*[\^*$|~]?=\s*(["'])(.*?)\1/;
function branchIsAnchored(branch) {
  const href = branch.match(hrefMatch);
  if (href && href[2].length >= MIN_HREF_VALUE_LENGTH) return true;
  return FEATURE_COMPONENT_TAGS.some((tag) => new RegExp(`(?<![\\w-])${tag}(?![\\w-])`).test(branch));
}

// Returns a list of problems for one selector (empty means safe).
function selectorProblems(sel) {
  const problems = [];
  if (FORBIDDEN_CONTAINERS.test(sel)) problems.push('targets a container that can hold ordinary results');
  if (/:has\(\s*(?:a|div|span)\s*\)/.test(sel)) problems.push('unqualified :has() argument');
  if (/list=PL/.test(sel)) problems.push('matches user playlists (list=PL)');
  for (const m of sel.matchAll(/list=(?!RD)/g)) problems.push(`matches list= beyond the RD prefix at offset ${m.index}`);
  const compounds = splitTopLevel(sel, (c) => /[\s>+~]/.test(c));
  const last = compounds[compounds.length - 1] || '';
  const tag = (last.match(/^[\w-]+/) || [''])[0];
  if (GENERIC_ITEM_TAGS.includes(tag)) {
    const args = hasArguments(last);
    if (args.length === 0) problems.push(`generic tag ${tag} has no :has() anchor`);
    else {
      const anchored = args.some(
        (arg) => arg !== null && splitTopLevel(arg, (c) => c === ',').every(branchIsAnchored)
      );
      if (!anchored) problems.push(`generic tag ${tag} needs a :has() anchored by an href match or a feature component`);
    }
  }
  return problems;
}

// e. Selector safety guard over the real stylesheet.
for (const className of GUARDED_CLASSES) {
  for (const sel of extractSelectors(stylesCss, className)) {
    check(`selector safety: ${sel}`, () => {
      const problems = selectorProblems(sel);
      assert.equal(problems.length, 0, problems.join('; '));
    });
  }
}

// e1b. Search puts Shorts in a generic grid shelf. Hiding only the /shorts links inside it
// leaves the heading, view counts and menus behind, so the whole shelf must be hidden.
check('Shorts search shelf', () => {
  const shelf = extractSelectors(stylesCss, 'ysc-hide-shorts').filter((s) => s.includes('grid-shelf-view-model'));
  assert(shelf.length > 0, 'styles.css does not hide the Shorts grid-shelf-view-model');
  for (const sel of shelf) {
    const problems = selectorProblems(sel);
    assert.equal(problems.length, 0, problems.join('; '));
    assert(sel.includes('a[href^="/shorts"]'), 'the grid shelf must be anchored to a Shorts link');
  }
});

// e2. The guard itself must keep rejecting known-bad rules and accepting known-good ones.
const MUST_REJECT = [
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(#thumbnail)',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer[is-in-first-column]',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(a[href*="list="])',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(a[href*="list=PL"])',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(a[href*="list=RD"], #thumbnail)',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(a[href])',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(a[href*="/"])',
  'body.ysc-hide-feed-clutter yt-lockup-view-model[href]',
  'body.ysc-hide-feed-clutter ytd-compact-video-renderer',
  'body.ysc-hide-feed-clutter ytd-shelf-renderer:has(#title)',
  'body.ysc-hide-feed-clutter ytd-rich-grid-row',
  'body.ysc-hide-shorts grid-shelf-view-model',
  'body.ysc-hide-playables ytd-item-section-renderer:has(a[href^="/playables"])',
  'body.ysc-hide-playables ytd-video-renderer:has(a)',
  'body.ysc-hide-playables ytd-rich-grid-renderer'
];
const MUST_ACCEPT = [
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(a[href*="list=RD"])',
  'body.ysc-hide-feed-clutter ytd-rich-item-renderer:has(a[href*="start_radio=1"])',
  'body.ysc-hide-feed-clutter ytd-rich-section-renderer:has(ytd-post-renderer)',
  'body.ysc-hide-feed-clutter ytd-radio-renderer',
  'body.ysc-hide-playables ytd-video-renderer:has(a[href^="/playables"])'
];
check('selector guard self-test', () => {
  for (const sel of MUST_REJECT) assert(selectorProblems(sel).length > 0, `guard accepted unsafe selector: ${sel}`);
  for (const sel of MUST_ACCEPT) assert.equal(selectorProblems(sel).length, 0, `guard rejected safe selector: ${sel}`);
});

if (failures.length > 0) {
  console.error('Settings check failed:');
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
console.log('TubeTune settings, selector safety, and saved analytics validated.');
