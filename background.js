/* Opens the TubeTune page, or switches to it if it is already open. */
async function openAnalytics() {
  const url = chrome.runtime.getURL('analytics.html');
  // chrome.tabs.query can't see even our own address without the "tabs" permission; this can.
  const [open] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
  if (!open) return chrome.tabs.create({ url });
  await chrome.tabs.update(open.tabId, { active: true });
  return chrome.windows.update(open.windowId, { focused: true });
}

chrome.action.onClicked.addListener(openAnalytics);
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'OPEN_ANALYTICS') openAnalytics();
});
