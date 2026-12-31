/* The settings panel. Every switch comes from SWITCHES in shared/common.js. */

import { $, el } from './shared/ui.js';

const { SWITCHES, switchValue, retentionDays } = globalThis.TubeTune;
const panel = $('settings-panel');
const retention = $('retention-select');
const speedNow = el('span');
const inputs = new Map();
let statusTimer;

function setStatus(message) {
  $('settings-status').textContent = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { $('settings-status').textContent = ''; }, 4000);
}

async function save(change) {
  try {
    await chrome.storage.sync.set(change);
    setStatus('Saved');
  } catch (error) {
    setStatus(`Not saved: ${error.message}`);
  }
}

function show(stored) {
  inputs.forEach((input, key) => { if (Object.hasOwn(stored, key)) input.checked = switchValue(stored[key]); });
  if (Object.hasOwn(stored, 'retention_days')) retention.value = retentionDays(stored.retention_days);
  if (Object.hasOwn(stored, 'playback_speed')) speedNow.textContent = `Now ${Number(stored.playback_speed) || 1}×. `;
}

Object.entries(Object.groupBy(SWITCHES, ([, group]) => group)).forEach(([group, switches]) => {
  $('settings-groups').append(el('h3', {}, group), ...switches.map(([key, , label, hint]) => {
    const input = el('input', { type: 'checkbox', role: 'switch', name: key, checked: true });
    input.addEventListener('change', () => save({ [key]: input.checked }));
    inputs.set(key, input);
    return el('label', { className: 'setting' },
      el('span', {}, label, el('small', {}, key === 'speed_selector' ? speedNow : null, hint)), input);
  }));
});
retention.value = retentionDays();
retention.addEventListener('change', () => save({ retention_days: Number(retention.value) }));

$('btn-settings').addEventListener('click', () => panel.showModal());
$('btn-settings-close').addEventListener('click', () => panel.close());
panel.addEventListener('click', (event) => { if (event.target === panel) panel.close(); }); // the backdrop

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') show(Object.fromEntries(Object.entries(changes).map(([key, { newValue }]) => [key, newValue])));
});
chrome.storage.sync.get(null).then(show, (error) => setStatus(`Could not load settings: ${error.message}`));
