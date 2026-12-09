# MarkMeUp

Clean up thousands of messy bookmarks, safely.

MarkMeUp is a two-pane bookmark manager in the style of Norton Commander. You work on a copy of your bookmarks, review the changes, and then apply them to your browser. Everything runs on your computer.

![MarkMeUp with a demo collection](docs/screenshot.png)

## What it does

- **Two panes.** The left pane always shows your bookmarks as tiles or as a list. The right pane shows a second folder, the folder tree, details with a page preview, or one of the tools.
- **Drag and drop.** Change the order, or drop items on a folder.
- **Sorting bins.** The bottom bar has eight bins, one for each key from F2 to F9. Link a bin to a folder, then drop bookmarks on it or press its key. Each bin has its own color.
- **Sort.** By name, domain, address, date added or last opened. You can also group loose bookmarks into one folder for each site.
- **Merge duplicates your way.** Sliders set which copy to keep: newest or oldest, deep in folders or near the top, https or http. You can prefer or avoid folders, and you can change the choice for each group.
- **Check links.** Find pages that are gone and pages that moved. Links that cannot be confirmed are listed separately.
- **Tidy up.** Find empty folders, folders with the same name, and tracking codes in addresses.
- **Undo, redo and backups.** A backup is saved before each change to your browser.

## Start

You need [Node.js](https://nodejs.org/) 22.13 or newer. There is nothing else to install.

1. Download or clone this repository.
2. On Windows, double-click `start.cmd`. On macOS or Linux, run `npm start`.
3. Open http://127.0.0.1:8777/ if it does not open by itself.

## Connect your browser

A small extension applies your changes. You install it once on each computer.

1. Open `edge://extensions` (`chrome://extensions` in other browsers).
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select the `extension` folder.
4. Reload MarkMeUp.

**Apply to Edge** then opens a review page. Your browser does not change until you press **Apply changes** there.

| Browser | How it works |
| --- | --- |
| Microsoft Edge on Windows | With the extension. Tested |
| Chrome, Brave, Vivaldi and other Chromium browsers | With the extension. Not tested yet |
| Firefox, Safari | With files: export, edit, import |

If your browser syncs bookmarks, make a small change first and check another device.

## Open, save, import, export

Use the **File** menu.

| Format | Open and import | Save | Export |
| --- | --- | --- | --- |
| HTML bookmarks file (all browsers) | Yes | Yes | Yes |
| Firefox backup `.json` | Yes | Yes | Yes |
| Firefox automatic backup `.jsonlz4` | Yes | As another format | No |
| Chromium `Bookmarks` file | Yes | As another format | No |
| CSV (Excel, Raindrop.io) | Yes | As another format | Yes |
| Markdown or a list of links | Yes, without folders | As another format | Yes |
| MarkMeUp JSON | Yes | Yes | Yes |

Import can skip bookmarks that you already have. Separator lines are not supported. MarkMeUp warns you before it saves over a file that has them.

## Keys

| Key | Action |
| --- | --- |
| F2 to F9 | Send the selection to that bin |
| Delete | Delete the selection |
| Ctrl+X, Ctrl+C, Ctrl+V | Cut, copy and paste |
| Ctrl+E | Edit details |
| Ctrl+B | New bookmark |
| Ctrl+Shift+B | New folder |
| Ctrl+Z, Ctrl+Y | Undo, redo |

**Tab** goes to the other panel. **Insert** selects an item and goes to the next one. Right-click for all other commands.

## Sorting bins

1. Click an empty bin, or press its key. Choose a folder, or type a name to make a new one.
2. The bin takes a color and shows the folder name. The folder shows the same color.
3. Drop bookmarks on the bin, or select them and press its key. They move into the folder. Hold Ctrl while you drop to copy them.
4. Right-click a bookmark: the menu shows one color for each bin. Choose a color to send the selection there.
5. Right-click a bin to open its folder, choose another folder, or clear the bin.

Each collection keeps its own bins. A bin follows its folder when you rename or move it. On a Mac keyboard, you may have to hold Fn to use F2 to F9.

## Privacy

- There is no account and no tracking. The server accepts connections only from your computer.
- MarkMeUp contacts websites only when you check links or turn on the page preview.
- Your bookmarks are not stored in this folder. The working copy and the backups are in:
  - Windows: `%LOCALAPPDATA%\BookmarkManager`
  - macOS: `~/Library/Application Support/BookmarkManager`
  - Linux: `~/.local/share/bookmark-manager`
- The server does not start if its data folder is inside a git repository. Thus you cannot commit your bookmarks by mistake.

## Why an extension?

Chromium browsers now keep an encrypted copy of the bookmarks file. If a program changes the readable file, the browser can ignore the change, or sync can bring deleted bookmarks back. The [Chromium source](https://github.com/chromium/chromium/blob/main/components/bookmarks/common/bookmark_features.cc) also has a stage that deletes the readable file.

The extension uses the browser's own bookmarks API. The browser can stay open, and sync sees normal edits. If you add, rename or move bookmarks in the browser while you work in MarkMeUp, those changes are kept.

## For developers

The code is plain HTML, CSS and JavaScript. It has no dependencies and no build step.

| Path | Purpose |
| --- | --- |
| `css/md3-tokens.css`, `css/md3-components.css` | Material Design 3 tokens and components. You can reuse them in other projects |
| `css/app.css`, `css/bridge.css` | Layout of the app and of the review page. The bin colors are `--bin-1` to `--bin-8` in `app.css` |
| `js/core/` | Bookmark tree, file formats, sorting, duplicates, sorting bins. No DOM |
| `js/app/` | User interface |
| `extension/` | Browser extension. `plan.js` merges and applies the changes |
| `server.mjs`, `server-links.mjs` | Local server, link check, page preview |

- `npm test` runs the logic tests.
- `node tests/edge-e2e.mjs` applies and restores changes in a temporary Edge profile. It starts with a copy of your own bookmarks, and it only reads your real profile. Close MarkMeUp first.

## License

[MIT](LICENSE)
