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

Once activated, the fanfold view replaces the editor area with a scrollable list of all your notes, sorted oldest-first. Each note is shown as a card with its title and a plain-text preview of the first ~300 characters.

- **Read a note**: scroll through the list and read note previews inline
- **Edit a note**: click any card to open it for inline editing; click away to save and collapse it back to preview
- **Add a note**: click the **New Note** button at the bottom of the list; the new note opens immediately for editing
- **Search**: type in the search bar to filter notes using Joplin's full-text search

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

On startup, all notes are fetched from the Joplin data API, sorted ascending by `user_created_time`. Note bodies are loaded upfront so that previews (plain text, first ~300 characters with HTML stripped) are immediately available without further round-trips.

### Lazy editor

Only one `contenteditable` div is active at a time. Clicking a card swaps in the editor for that card; clicking away (blur) commits the save via the data API and collapses the card back to its preview. This keeps DOM complexity low while still feeling like a live editing surface.

Auto-save triggers on blur and on `Ctrl+S`.

### Plugin ↔ webview communication

All data flows as request/response pairs via `webviewApi.postMessage()` from the webview to the plugin. The plugin-to-webview `postMessage` is intentionally not used for data delivery because it is fire-and-forget and unreliable for responses. The webview initiates all data requests; the plugin responds synchronously within the message handler.

### Search

Search is delegated to Joplin's full-text search API rather than client-side title filtering, so it matches note body content as well.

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

- **Performance with large libraries**: all note bodies are loaded upfront for previews. With thousands of notes this could be slow. Lazy/paginated loading using `IntersectionObserver` would help.

- **No attachment or image support**: images and file attachments embedded in notes won't render correctly in the `contenteditable` editor.

- **No markdown in previews**: note previews strip HTML tags but do not render markdown syntax.
