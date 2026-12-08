// Opening the review page is all this does. Nothing changes until you press Apply there.
const open = () => chrome.tabs.create({ url: chrome.runtime.getURL('apply.html') });
chrome.action.onClicked.addListener(open);
chrome.runtime.onMessage.addListener((message) => { if (message === 'open-apply') open(); });
