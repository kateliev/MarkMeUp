# Handoff: sort a folder by topic with a local model

Status: not started. Written on 8 December 2026 against commit `dde9f6c`. Checked again after the sorting bins (`08c3281`): the places named here did not change.

## Goal

A button sorts the bookmarks of one selected folder into topic folders. A local Qwen model in LM Studio chooses the topics. The user reviews the result before anything moves.

## Requirements from the user

1. **Local machine only.** MarkMeUp and the model run on the same computer. The user starts both on a Mac (M1 Max, 64 GB) when they want this feature. There is no connection to a model on another computer.
2. **A button.** No MCP and no chat.
3. **Only the selected folder.** The button works when exactly one folder is selected. It never sorts the whole collection by itself, and it does not fall back to the open folder.

## Assumptions to confirm with the user

The user did not decide these. Each has a default, so work can start.

| Question | Default |
| --- | --- |
| Are links in subfolders sorted too? | No. Only links directly in the selected folder, like "Group into folders by domain" |
| What happens to existing subfolders? | They stay. Their names are offered as topics, and links can go into them |
| In which language are new topic names? | English. The user can edit every name before sorting starts |
| What happens to links the model is not sure about? | They stay where they are |

## What the user sees

1. The user selects one folder. The **Sort by topic** button in the pane toolbar becomes active. The context menu of a folder has the same command.
2. The button opens a new **Topics** tab in the second pane. It shows the folder name, the number of links, and a model list. LM Studio lists the models.
3. **Suggest topics** asks the model for a list. The list is an editable text box with one topic on each line. The user can also type the topics and skip this step.
4. **Sort** sends the links in batches. The tab shows progress and a **Stop** button. Stop ends the run after the current batch and keeps the results so far.
5. The review shows one card for each topic, plus "Not sure" and "Failed". The user can change the topic of each link.
6. **Move into folders** makes the change as one undo step. The browser changes only after **Apply to Edge**, as always.

If LM Studio is not running, the tab says how to start it. The rest of MarkMeUp works as before.

## How it works

```
Topics tab (js/app/topics.js)
  -> MarkMeUp server, 127.0.0.1:8777 (server-ai.mjs)
    -> LM Studio, 127.0.0.1:1234
```

The page cannot call LM Studio itself: the CSP in `server.mjs` allows only `'self'`. Keep it that way and go through the server.

### New files

| File | Content |
| --- | --- |
| `js/core/topics.js` | Pure logic, no DOM: prompts, batches, answer parsing, `applyTopics(draft, folder, topics, answers)` |
| `server-ai.mjs` | Calls LM Studio. Takes the base URL as a parameter, so tests can use a fake server |
| `js/app/topics.js` | `topicsView(app)` and the run state |
| `tests/topics.test.mjs` | Logic tests and a fake LM Studio. `npm test` finds it by name |

### Changes in existing files

| Place | Change |
| --- | --- |
| `server.mjs`, `routes` | `GET /api/ai` (models), `POST /api/ai/topics`, `POST /api/ai/assign`. Do not add a route that forwards any prompt |
| `js/app/browser.js`, constructor | Toolbar button next to Sort |
| `js/app/browser.js`, `paint()` | Enable the button only for one selected folder |
| `js/app/browser.js`, `contextMenu()` | New entry next to "Sort this folder…" |
| `js/app/main.js` | `topics` in `TABS`, `topics` in `command()` |
| `icons/icons.svg` | A `topics` symbol |
| `README.md` | Feature, setup, and one line under Privacy |

Existing code to copy from: `groupByDomain` in `js/core/sort.js` (reuses a folder with the same name), and `runCheck` with `linksView` in `js/app/tools.js` (long run, progress, Stop).

### Calls to LM Studio

- The host is always `127.0.0.1`. Only the port can change, with `BM_AI_PORT` (default 1234). Use `redirect: 'error'`.
- Do not use `follow()` from `server-links.mjs`. It blocks local addresses on purpose.
- List models with `GET /api/v1/models` and keep those with `type: "llm"`. Remember the choice in `prefs`.
- Ask with `POST /v1/chat/completions`, temperature 0, and `response_format` of type `json_schema`.
- **Thinking must be off**, or each batch becomes many times slower. See step 1 below.
- Node's `fetch` gives up when no response headers arrive in 5 minutes. Keep batches small enough.

### What the model gets and returns

- **Topic suggestion:** existing subfolder names and up to 200 links, spread evenly over the folder. It returns 5 to 20 names.
- **Sorting:** 40 links in each batch. Each has a number from 1 to 40, its title (at most 120 characters), and its host and path. Leave out the query and the hash: they can hold private tokens, and they waste time.
- **Answer:** `{ "n": link number, "t": topic number }` for each link. Topic 0 means "not sure". Do not send node ids.
- **Checks in code:** an unknown topic number or a missing link becomes "not sure". If a link appears twice, use the first answer. If a batch fails, try it once more, then mark its links as "failed".

## Traps

- **Remember the folder id when the button is pressed.** Opening a tool tab replaces the right panel, so its selection is no longer visible.
- **The collection can change during a run.** Before the move, skip every link that no longer exists or is no longer directly in the folder. If the folder is gone, or another collection was opened, drop the run.
- **The second pane redraws after each edit.** Keep the topic text and the review choices in module state, not in the DOM.
- **Page titles are untrusted text.** A title can contain instructions for the model. The answer format allows only topic numbers, so the worst result is a wrong topic. Never give the model a way to delete, rename or open links.
- **Create folders only for topics that got links.**

## Steps

1. **On the Mac, test one request with `curl`.** Find out how to turn thinking off together with `json_schema`. Try `"reasoning_effort": "none"` first; this is a guess. The native `POST /api/v1/chat` documents `"reasoning": "off"`, but its documentation did not show a JSON schema option. If only that works, ask for JSON in the prompt and parse the text.
2. Write `js/core/topics.js` with its tests.
3. Write `server-ai.mjs` and the routes. Test with the fake server: normal answer, broken JSON, missing links, server not running.
4. Write the tab, the button and the menu entry.
5. Try a folder with about 200 links on the Mac. Measure the time and count the wrong topics.
6. Update the README.

Steps 2 to 4 can be done on any computer with the fake server.

## Done when

- [ ] The button is off for no selection, for a bookmark, and for two or more items. It is on for one folder, in both panels and in search results.
- [ ] Nothing outside the selected folder changes.
- [ ] No link is lost: the folder holds the same links before and after, counted with its subfolders.
- [ ] One Undo brings everything back.
- [ ] Stop works, and the results so far can be used.
- [ ] Without LM Studio there is a clear message and no other effect.
- [ ] `npm test` passes.
- [ ] A real run on the Mac was checked by the user.

## Setup on the Mac

1. Install Node.js 22.13 or newer, LM Studio and Microsoft Edge.
2. In LM Studio, download Qwen3.6-35B-A3B. Prefer an MLX version with 6 bits, about 30 GB. Set the context length to 8,192 or more.
3. Start the server in the Developer tab. Leave "Serve on Local Network" off. Leave authentication off too, because this design sends no token.
4. Clone this repository and run `npm start`.
5. Load the `extension` folder in Edge, as the README describes.

MarkMeUp has macOS paths in the code, but **nobody has tested it on macOS yet**. Check these first: start, copy from Edge, the extension, and the sorting bins on F2 to F9 (a Mac can need Fn). The error text "Start it with start.cmd" in `js/app/store.js` is wrong on a Mac.

### How the bookmarks get to the Mac

Use Edge sync: sign in to Edge on the Mac with the same account, sort there, and apply there. Sync then brings the changes to Windows.

- Applying changes on a signed-in, synced profile is not tested. Start with one small folder and check it on Windows.
- Each computer has its own working copy. Apply or discard pending changes on Windows first. After the sync, take a fresh copy there.
- Do not move the result back with a file import. Import adds bookmarks and does not move the old ones.

## Rules for this repository

- It is public. Real bookmarks must never enter git, including tests, examples, logs and screenshots. Use invented ones.
- For manual tests, set `BM_DATA` to a temporary folder outside git, and `BM_PORT` to a free port.
- No dependencies and no build step. All styling stays in `css/`.

## Not in this version

- MCP, a model on another computer, and sorting everything at once.
- LM Studio's "decision models" (`/v1/decisions`). They are made for choosing from a list and could be faster than a chat model. Look at them if Qwen is too slow. Their quality with Bulgarian titles is unknown.

## Speed

Not measured. The estimate for the M1 Max is 1 to 2 minutes for 200 links with thinking off.
