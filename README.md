# Joplin Fanfold

A [Joplin](https://joplinapp.org/) plugin that replaces the standard single-note editor with a continuous-scroll "fanfold" view — inspired by Evernote 1.0's flowing note stream. All your notes appear in one long scrollable list. Click any note to edit it inline, add new notes at the bottom, and search across everything without navigating the sidebar.

**Plugin ID:** `com.dnewcome.joplin-fanfold`
**Author:** Dan Newcome

---

## Installation

### Build from source

```bash
npm install && npm run dist
```

This produces `publish/com.dnewcome.joplin-fanfold.jpl`.

### Install in Joplin

1. Open Joplin and go to **Tools → Options → Plugins**
2. Click **Install from file** and select the `.jpl` file
3. Restart Joplin
4. Select any note in the sidebar, then click **Fanfold → Show Fanfold** in the menu bar to activate the view

---

## Usage

Once activated, the fanfold view replaces the editor area with a scrollable list of your notes, sorted oldest-first — so the newest note is at the bottom, and the stream opens there. Each note is shown as a card with its title and a plain-text preview of the first ~300 characters.

- **Read a note**: scroll through the list and read note previews inline
- **Edit a note**: click any card to open it for inline editing; click away to save and collapse it back to preview
- **Add a note**: click the **New Note** button at the bottom of the list; the new note opens immediately for editing
- **Search**: type in the search bar — results filter as you type, with no perceptible delay

### Following the sidebar

Fanfold tracks what you select in Joplin's own UI:

- **Selecting a notebook** filters the stream to that notebook's notes. A bar under the search box shows which notebook you're in, with a **Show all notes** button to widen back out to everything. That choice sticks until you toggle it back.
- **Selecting a note** in the note list scrolls that note into view in the stream and frames it with a highlight. The stream itself stays intact — the selected note is located, not isolated.

New notes are created in whichever notebook the stream is currently filtered to, so they land where you can see them.

---

## Keyboard Shortcuts

| Shortcut | Context | Action |
|---|---|---|
| `Ctrl+F` | Fanfold view focused | Focus the search bar |
| `Escape` | Search bar focused | Clear search and show all notes |
| `Ctrl+S` | Editing a note | Save immediately |
| `Escape` | Editing a note | Save and collapse the editor |

### Global Ctrl+F

When focus is outside the fanfold view (e.g. in the sidebar), `Ctrl+F` won't reach the webview. As a workaround, manually map the command **"Fanfold: Focus search bar"** to `Ctrl+F` in **Tools → Options → Keyboard Shortcuts**. The menu item **Fanfold → Focus search bar** also works as a fallback.

This is a known limitation of Joplin's plugin API — plugins can register commands but cannot set default keybindings.

---

## Design & Architecture

### Editor takeover

Fanfold uses Joplin's Editor Plugin API (`joplin.views.editors`) to take over the editor area entirely. The `onActivationCheck` callback always returns `true`, so the fanfold view is always active regardless of which note is selected in the sidebar.

### Data loading

On startup a single `loadAll` round-trip fetches every note (bodies included), the notebook list, and the current selection context. Notes are sorted ascending by `user_created_time`. Loading bodies upfront is what makes both previews and search instant — nothing else needs a round-trip.

Plain text is extracted from note HTML with a regex rather than by assigning to `innerHTML`. This is faster over the whole corpus, and it avoids handing untrusted note markup to the parser, which would try to resolve `<img>` sources. The extracted text is cached per note and reused by both the search index and the card previews.

### Search index

Plain-text queries never leave the webview. At load time an inverted index is built over every note's title and body:

- **Postings**: `Map<token, noteIndex[]>`, built from a lowercased alphanumeric tokenization
- **Prefix lookup**: tokens are kept in a sorted array; a binary search finds the lower bound for the typed prefix, then walks forward while tokens still share it. So `fan` matches `fanfold` and results narrow as you type.
- **Multi-term queries** intersect the per-term result sets (AND semantics)

Because matching is prefix-based rather than substring-based, `e` matches notes containing a word *starting with* `e`, not every note containing the letter.

The index is marked dirty on any edit, create, or title change, and rebuilt lazily on the next search — edits are far rarer than keystrokes, so a full rebuild there is cheaper than maintaining incremental postings.

Queries containing Joplin search operators (`tag:`, `notebook:`, `title:` …) can't be answered locally, so those fall through to the server-side search API and keep a short debounce. Everything else renders synchronously on each keystroke.

### Render window

Only 400 cards are kept in the DOM at once. This is the other half of making search feel instant — matching is cheap, but painting several thousand cards is not. The window opens at the newest end of the stream, and **older** / **newer** buttons page it in either direction, preserving scroll position so the note you were reading stays under the cursor.

The window **slides rather than grows**. This matters more than it sounds: an earlier version kept "the most recent N" and stretched N backwards to reach a jump target, so selecting an old note put every note between it and the end into the DOM — on an 18,000-note library, jumping near the top rendered all 18,000 cards and took seconds. Jumping now recentres the window on the target instead, so a jump costs the same no matter how far it goes.

Scrolls that follow a window rebuild are instant rather than animated. Smooth scrolling is only used when the target is already rendered, since animating across a window the user wasn't looking at a moment ago just adds delay.

### Selection tracking

Joplin's plugin API has no folder-selection event, so context is read via `joplin.workspace.selectedFolder()` and `selectedNoteIds()`.

The webview **pulls** this on a 400 ms timer rather than having the plugin push it. Pushing is the obvious design and it does not work: the first context arrives fine (it rides along with `loadAll`, which is a pull), but every subsequent push is silently dropped, so the stream filters correctly on load and then never updates again. See the note on message direction above — this is the same fire-and-forget limitation, and it is easy to rediscover the hard way.

An idle poll is close to free: `readContext()` only reads Joplin's in-memory store, and the webview returns immediately when neither the notebook nor the selected note has changed.

Structural re-renders flush any open editor first, and a card being actively edited is never repainted — recreating the `contenteditable` would discard the caret.

### Lazy editor

Only one `contenteditable` div is active at a time. Clicking a card swaps in the editor for that card; clicking away (blur) commits the save via the data API and collapses the card back to its preview. This keeps DOM complexity low while still feeling like a live editing surface.

Auto-save triggers on blur and on `Ctrl+S`.

### Plugin ↔ webview communication

All data flows as request/response pairs via `webviewApi.postMessage()` from the webview to the plugin. The plugin-to-webview `postMessage` is intentionally not used for data delivery because it is fire-and-forget and unreliable for responses. The webview initiates all data requests; the plugin responds synchronously within the message handler.

The reverse direction is used only for unsolicited events where a dropped message is harmless: selection-context updates, external note updates, and the focus-search command.

### File structure

```
src/
  index.ts        Plugin entry point — registers the editor view, handles all data messages
  webview.js      Webview script — all UI logic (rendering, editing, search)
  webview.css     Styles using Joplin CSS variables for theme compatibility
  manifest.json   Plugin metadata
api/              Joplin type definitions (copied from plugin generator)
webpack.config.js
tsconfig.json
package.json
```

---

## Known Limitations / TODO

- **Global Ctrl+F**: requires manual keyboard shortcut assignment as described above; Joplin does not allow plugins to set default keybindings.

- **Markdown rendering**: notes written in Joplin's markdown editor display raw markdown syntax (asterisks, hashes, etc.) in the `contenteditable` editor. Integrating a markdown parser/renderer would fix this.

- **Note title chrome**: Joplin renders the currently-selected note's title above the editor area as its own UI element. This cannot be hidden from a plugin without targeting internal CSS class names that are subject to change.

- **Startup cost with large libraries**: search and rendering are now bounded, but the initial `loadAll` still pulls every note body in one pass and indexes it. On an 18,000-note library that first load is the remaining slow step. Streaming the corpus in pages and indexing incrementally would fix it.

- **Paging is manual**: moving beyond the 400-card window needs a button click rather than just scrolling. Proper virtual scrolling — swapping the window as the scroll position moves — would make it continuous, at the cost of managing scroll anchoring by hand.

- **Sub-notebooks are not included**: filtering to a notebook shows only the notes directly in it, matching Joplin's own default. Rolling up descendant notebooks would need the folder tree walked (the folder list is already loaded for this).

- **Search is prefix-based**: `fan` finds `fanfold`, but `fold` does not. Substring matching would need a suffix structure or an n-gram index; Joplin's own search has the same prefix behaviour.

- **No attachment or image support**: images and file attachments embedded in notes won't render correctly in the `contenteditable` editor.

- **No markdown in previews**: note previews strip HTML tags but do not render markdown syntax.
