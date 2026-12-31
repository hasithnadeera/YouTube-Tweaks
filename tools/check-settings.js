'use strict';
// Settings consistency check. Node built-ins only; source files are read as text
// and no extension code is executed (docs/security-decisions.md, V15).
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

const settingsJs = read('settings.js');
const contentJs = read('content.js');
const analyticsHtml = read('analytics.html');
const stylesCss = read('styles.css');
const readme = read('README.md');

// [settingKey, bodyClass, requiredSelectorSubstrings[], readmeKeyword]
const FEATURES = [
  [
    'hide_playables',
    'ysc-hide-playables',
    ['a[href^="/playables"]', 'ytd-guide-entry-renderer', 'ytd-mini-guide-entry-renderer'],
    'Playables'
  ],
  [
    'hide_end_screens',
    'ysc-hide-end-screens',
    ['.ytp-ce-element', '.ytp-cards-teaser', '.ytp-endscreen-content'],
    'end screens'
  ],
  [
    'hide_feed_clutter',
    'ysc-hide-feed-clutter',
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

const count = (haystack, needle) => haystack.split(needle).length - 1;

function parseObjectLiteral(source, name) {
  const start = source.indexOf(`const ${name} = {`);
  assert(start >= 0, `${name} not found`);
  const end = source.indexOf('};', start);
  assert(end > start, `${name} is not terminated`);
  const body = source.slice(start, end);
  const map = new Map();
  for (const m of body.matchAll(/(\w+):\s*(true|false)\b/g)) map.set(m[1], m[2] === 'true');
  assert(map.size > 0, `${name} has no boolean entries`);
  return map;
}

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

function extractSelectors(css, bodyClass) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  for (const m of stripped.matchAll(/([^{}]+)\{/g)) {
    for (const sel of splitTopLevel(m[1], (c) => c === ',')) {
      if (sel.startsWith(`body.${bodyClass}`)) selectors.push(sel.replace(/\s+/g, ' '));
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

// a. Controls parsed from settings.js (guard against a vacuous pass).
const controls = [...settingsJs.matchAll(/\['(youtube-[a-z-]+)',\s*'([a-z_]+)'\]/g)].map((m) => [m[1], m[2]]);
check('controls parsed', () => assert(controls.length > 0, 'no YOUTUBE_CONTROLS pairs found'));

// b. Defaults maps.
let settingsDefaults = new Map();
let contentDefaults = new Map();
check('settings.js defaults parsed', () => { settingsDefaults = parseObjectLiteral(settingsJs, 'YOUTUBE_DEFAULTS'); });
check('content.js defaults parsed', () => { contentDefaults = parseObjectLiteral(contentJs, 'SETTING_DEFAULTS'); });

// c. Per-control parity.
for (const [id, key] of controls) {
  check(`control ${id}`, () => {
    assert.equal(count(analyticsHtml, `id="${id}"`), 1, `id "${id}" must appear exactly once in analytics.html`);
    assert.equal(
      count(analyticsHtml, `<label class="switch"><input id="${id}" type="checkbox">`),
      1,
      `"${id}" must be a checkbox inside label.switch`
    );
    assert(settingsDefaults.has(key), `${key} has no boolean default in settings.js`);
    assert(contentDefaults.has(key), `${key} has no boolean default in content.js`);
    assert.equal(settingsDefaults.get(key), contentDefaults.get(key), `${key} defaults differ between settings.js and content.js`);
  });
}

// d. Feature table.
for (const [key, bodyClass, required, keyword] of FEATURES) {
  check(`feature ${key}`, () => {
    const control = controls.find(([, k]) => k === key);
    assert(control, `${key} missing from YOUTUBE_CONTROLS`);
    assert.equal(settingsDefaults.get(key), true, `${key} must default to true in settings.js`);
    assert.equal(contentDefaults.get(key), true, `${key} must default to true in content.js`);
    assert(contentJs.includes(`classList.toggle('${bodyClass}'`), `content.js does not toggle ${bodyClass}`);
    assert(contentJs.includes(`settings.${key}`), `content.js does not reference settings.${key}`);
    // Non-boolean stored values fall back to the default (v5.0.0-2.2.1, v5.0.0-15.3.5);
    // a key absent from a partial storage update must be left alone.
    assert(
      contentJs.includes(
        `classList.toggle('${bodyClass}', typeof settings.${key} === 'boolean' ? settings.${key} : SETTING_DEFAULTS.${key})`
      ),
      `content.js must apply ${key} only as a boolean, falling back to SETTING_DEFAULTS.${key}`
    );
    assert(
      contentJs.includes(`hasOwnProperty.call(settings, '${key}')`),
      `content.js must skip ${key} when it is absent from a partial update`
    );
    const selectors = extractSelectors(stylesCss, bodyClass);
    assert(selectors.length > 0, `styles.css has no body.${bodyClass} selectors`);
    for (const sub of required) {
      assert(selectors.some((s) => s.includes(sub)), `styles.css lacks a body.${bodyClass} selector containing ${sub}`);
    }
    assert(readme.includes(keyword), `README.md does not mention ${keyword}`);
  });
}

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
for (const bodyClass of GUARDED_CLASSES) {
  for (const sel of extractSelectors(stylesCss, bodyClass)) {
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
console.log('TubeTune settings parity, feature wiring, and selector safety validated.');
