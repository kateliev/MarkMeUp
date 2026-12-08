// Tells the MarkMeUp page that the bridge is installed, and opens the review page on request.
document.documentElement.dataset.bridge = chrome.runtime.getManifest().version;
window.addEventListener('message', (e) => {
  if (e.source === window && e.data === 'bookmark-manager:open-apply') chrome.runtime.sendMessage('open-apply');
});
