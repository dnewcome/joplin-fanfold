'use strict';

/* global webviewApi */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let corpus = [];              // master list of every note, ascending by created time
let folderById = new Map();   // id -> folder record

let currentFolderId = null;   // notebook selected in Joplin's sidebar
let currentFolderTitle = null;
let followNotebook = true;    // whether to filter the stream to currentFolderId

let selectedNoteId = null;    // note selected in Joplin's note list (for scroll/highlight)
let activeNoteId = null;      // note with an open inline editor

let searchQuery = '';
let serverResults = null;     // populated only for operator queries (tag:, notebook:, …)

let saveInProgress = false;
let didInitialScroll = false;

// How many cards to put in the DOM at once. Rendering every card on each
// keystroke is what makes search feel slow, so we cap it and let the user
// pull in older notes on demand.
const RENDER_CHUNK = 400;
let windowStart = null; // null pins the window to the newest end of the stream

// ---------------------------------------------------------------------------
// Text extraction
// ---------------------------------------------------------------------------

// Regex-based rather than DOM-based: this runs over every note at index time,
// and assigning untrusted note HTML to innerHTML would both be slower and
// cause the browser to try to resolve <img> sources.
function plainText(html) {
	return String(html == null ? '' : html)
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<[^>]*>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&')
		.replace(/\s+/g, ' ')
		.trim();
}

function esc(s) {
	return String(s == null ? '' : s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

// Plain text for a note, computed once and cached — used by both the search
// index and the card previews.
function notePlain(note) {
	if (note._plain === undefined) {
		note._plain = plainText(note._editorBody !== undefined ? note._editorBody : note.body);
	}
	return note._plain;
}

function invalidatePlain(note) {
	note._plain = undefined;
}

// ---------------------------------------------------------------------------
// Search index — inverted index with prefix matching
// ---------------------------------------------------------------------------

let idxTokens = [];       // sorted unique tokens
let idxPostings = null;   // Map<token, number[]> of corpus indices
let indexDirty = true;

function tokenize(text) {
	const out = [];
	const parts = String(text).toLowerCase().split(/[^a-z0-9]+/);
	for (const p of parts) if (p) out.push(p);
	return out;
}

function buildIndex() {
	const postings = new Map();
	for (let i = 0; i < corpus.length; i++) {
		const note = corpus[i];
		note._idx = i;
		const seen = new Set(tokenize(`${note.title || ''} ${notePlain(note)}`));
		for (const tok of seen) {
			let arr = postings.get(tok);
			if (!arr) { arr = []; postings.set(tok, arr); }
			arr.push(i);
		}
	}
	idxPostings = postings;
	idxTokens = Array.from(postings.keys()).sort();
	indexDirty = false;
}

function ensureIndex() {
	if (indexDirty) buildIndex();
}

// First index in a sorted array whose value is >= target.
function lowerBound(arr, target) {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (arr[mid] < target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

// Every corpus index whose text contains a token starting with `prefix`.
function postingsForPrefix(prefix) {
	const out = new Set();
	for (let i = lowerBound(idxTokens, prefix); i < idxTokens.length; i++) {
		const tok = idxTokens[i];
		if (tok.slice(0, prefix.length) !== prefix) break;
		const arr = idxPostings.get(tok);
		for (let j = 0; j < arr.length; j++) out.add(arr[j]);
	}
	return out;
}

// AND across query terms; each term matches as a prefix so results narrow as
// you type. Returns null when the query has no usable terms.
function searchIndex(query) {
	const terms = tokenize(query);
	if (!terms.length) return null;
	ensureIndex();

	let result = null;
	for (const term of terms) {
		const hits = postingsForPrefix(term);
		if (result === null) {
			result = hits;
		} else {
			for (const v of result) if (!hits.has(v)) result.delete(v);
		}
		if (!result.size) break;
	}
	return result;
}

// Joplin search operators can't be answered from the local index, so those
// queries fall through to the server-side search API.
const OPERATOR_RE = /\b(tag|notebook|title|body|created|updated|due|type|is|any|sourceurl|resource|id|latitude|longitude|altitude):/i;

function isOperatorQuery(q) {
	return OPERATOR_RE.test(q);
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

function visibleNotes() {
	if (serverResults) return serverResults;

	let list = corpus;

	if (followNotebook && currentFolderId) {
		list = list.filter(n => n.parent_id === currentFolderId);
	}

	if (searchQuery) {
		const hits = searchIndex(searchQuery);
		if (hits) list = list.filter(n => hits.has(n._idx));
	}

	return list;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function formatDate(ms) {
	if (!ms) return '';
	const d = new Date(ms);
	return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function makePreview(note, maxLen) {
	const text = notePlain(note);
	if (!text) return '';
	if (text.length <= maxLen) return esc(text);
	return `${esc(text.slice(0, maxLen))}…`;
}

function buildCard(note, editBody) {
	const isEditing = editBody != null;
	const isSelected = note.id === selectedNoteId;
	const dateStr = esc(formatDate(note.user_updated_time || note.user_created_time));

	let bodySection;
	if (isEditing) {
		// contenteditable renders HTML notes as rich text; markdown notes as plain text
		bodySection = `<div class="note-editor" contenteditable="true" data-note-id="${esc(note.id)}">${editBody || ''}</div>`;
	} else {
		const preview = makePreview(note, 300);
		bodySection = `<div class="note-body-placeholder${preview ? '' : ' empty'}" data-note-id="${esc(note.id)}">${preview || '<em>Empty note — click to edit</em>'}</div>`;
	}

	const classes = ['note-card'];
	if (isEditing) classes.push('editing');
	if (isSelected) classes.push('selected');

	return `
<div class="${classes.join(' ')}" data-note-id="${esc(note.id)}">
  <div class="note-header">
    <input class="note-title-input" type="text" value="${esc(note.title)}" data-note-id="${esc(note.id)}" placeholder="Untitled" />
    <span class="note-date">${dateStr}</span>
  </div>
  ${bodySection}
</div>`;
}

function getContainer() {
	return document.getElementById('notes-container');
}

function renderNotebookChip() {
	const el = document.getElementById('notebook-chip');
	if (!el) return;

	if (!currentFolderId) {
		el.innerHTML = '';
		el.classList.add('hidden');
		return;
	}

	el.classList.remove('hidden');
	if (followNotebook) {
		el.innerHTML =
			`<span class="chip-label">Notebook: <strong>${esc(currentFolderTitle || 'Untitled')}</strong></span>` +
			'<button id="chip-toggle" class="chip-btn">Show all notes</button>';
	} else {
		el.innerHTML =
			'<span class="chip-label">Showing <strong>all notes</strong></span>' +
			`<button id="chip-toggle" class="chip-btn">Filter to ${esc(currentFolderTitle || 'notebook')}</button>`;
	}

	document.getElementById('chip-toggle').addEventListener('click', () => {
		followNotebook = !followNotebook;
		renderNotebookChip();
		resetRenderWindow();
		fullRender();
	});
}

function resetRenderWindow() {
	windowStart = null;
}

// The slice of the visible list currently in the DOM. windowStart === null
// pins the window to the newest end of the stream.
function currentWindow(len) {
	const maxStart = Math.max(0, len - RENDER_CHUNK);
	const start = windowStart === null
		? maxStart
		: Math.max(0, Math.min(windowStart, maxStart));
	return { start, end: Math.min(len, start + RENDER_CHUNK) };
}

// Re-render, keeping whichever note the user was looking at in the same
// on-screen position.
function shiftWindow(newStart) {
	const container = getContainer();
	const anchor = container.querySelector('.note-card');
	const anchorId = anchor ? anchor.dataset.noteId : null;
	const before = anchor ? anchor.getBoundingClientRect().top : 0;

	windowStart = newStart;
	fullRender();

	if (anchorId) {
		const still = container.querySelector(`.note-card[data-note-id="${anchorId}"]`);
		if (still) container.scrollTop += still.getBoundingClientRect().top - before;
	}
}

function fullRender() {
	const container = getContainer();
	const list = visibleNotes();

	const countEl = document.getElementById('note-count');
	if (countEl) {
		countEl.textContent = list.length === 1 ? '1 note' : `${list.length} notes`;
	}

	if (!list.length) {
		container.innerHTML = searchQuery
			? '<div class="empty-state">No notes match this search.</div>'
			: '<div class="empty-state">No notes here. Click "+ New note" to get started.</div>';
		return;
	}

	// Notes are ascending (oldest first), so the tail is the most recent — that
	// is where the stream opens. The window slides rather than growing, so the
	// DOM stays bounded no matter how far back the user jumps.
	const { start, end } = currentWindow(list.length);
	const olderCount = start;
	const newerCount = list.length - end;

	const olderBtn = olderCount
		? `<button id="load-older-btn" class="load-more-btn">↑ ${Math.min(RENDER_CHUNK, olderCount)} older (${olderCount.toLocaleString()} above)</button>`
		: '';
	const newerBtn = newerCount
		? `<button id="load-newer-btn" class="load-more-btn">↓ ${Math.min(RENDER_CHUNK, newerCount)} newer (${newerCount.toLocaleString()} below)</button>`
		: '';

	container.innerHTML =
		olderBtn +
		list.slice(start, end).map(n => buildCard(n, n.id === activeNoteId ? n._editorBody : null)).join('') +
		newerBtn;

	const older = document.getElementById('load-older-btn');
	if (older) {
		older.addEventListener('click', () => shiftWindow(Math.max(0, start - RENDER_CHUNK)));
	}
	const newer = document.getElementById('load-newer-btn');
	if (newer) {
		newer.addEventListener('click', () => shiftWindow(start + RENDER_CHUNK));
	}
}

function refreshCard(noteId, editBody) {
	const existing = getContainer().querySelector(`.note-card[data-note-id="${noteId}"]`);
	if (!existing) return;
	const note = corpus.find(n => n.id === noteId);
	if (!note) return;

	const tmp = document.createElement('div');
	tmp.innerHTML = buildCard(note, editBody);
	const newCard = tmp.firstElementChild;
	existing.replaceWith(newCard);

	if (editBody != null) {
		const editor = newCard.querySelector('.note-editor');
		if (editor) {
			editor.focus();
			const range = document.createRange();
			range.selectNodeContents(editor);
			range.collapse(false);
			const sel = window.getSelection();
			sel.removeAllRanges();
			sel.addRange(range);
		}
	}
}

// Bring a note into view, expanding the rendered window if it is currently
// beyond the render limit.
function scrollToNote(noteId, smooth) {
	const list = visibleNotes();
	const pos = list.findIndex(n => n.id === noteId);
	if (pos < 0) return false;

	let moved = false;
	const { start, end } = currentWindow(list.length);
	if (pos < start || pos >= end) {
		// Re-rendering tears down an open editor and drops the caret. Leave the
		// user where they are instead.
		if (activeNoteId) return false;
		// Centre the window on the target rather than stretching back to it —
		// stretching would put every note between here and the end in the DOM.
		windowStart = Math.max(0, pos - Math.floor(RENDER_CHUNK / 2));
		fullRender();
		moved = true;
	}

	const card = getContainer().querySelector(`.note-card[data-note-id="${noteId}"]`);
	if (!card) return false;
	// Animating across a window we just rebuilt is slow and pointless — the
	// user was nowhere near this position a moment ago.
	card.scrollIntoView({ behavior: smooth && !moved ? 'smooth' : 'auto', block: 'center' });
	return true;
}

function scrollToBottom() {
	if (windowStart !== null) {
		windowStart = null;
		fullRender();
	}
	const container = getContainer();
	container.scrollTop = container.scrollHeight;
}

// ---------------------------------------------------------------------------
// Editing lifecycle
// ---------------------------------------------------------------------------

async function activateEditor(noteId) {
	if (activeNoteId === noteId) return;

	if (activeNoteId) await commitSave(activeNoteId);

	const note = corpus.find(n => n.id === noteId);
	if (!note) return;

	const body = note._editorBody !== undefined ? note._editorBody
		: note.body !== undefined ? note.body
		: await webviewApi.postMessage({ name: 'getNoteBody', noteId });

	note._editorBody = body;
	activeNoteId = noteId;
	refreshCard(noteId, body);
}

async function commitSave(noteId) {
	if (!noteId || saveInProgress) return;
	const editor = document.querySelector(`.note-editor[data-note-id="${noteId}"]`);
	if (!editor) return;

	const body = editor.innerHTML;
	const note = corpus.find(n => n.id === noteId);
	if (note) {
		if (note._editorBody !== body) {
			note._editorBody = body;
			note.body = body;
			invalidatePlain(note);
			indexDirty = true;
		}
	}

	saveInProgress = true;
	try {
		await webviewApi.postMessage({ name: 'saveNote', noteId, body });
	} finally {
		saveInProgress = false;
	}
}

async function deactivateEditor(noteId) {
	if (activeNoteId !== noteId) return;
	await commitSave(noteId);
	activeNoteId = null;
	refreshCard(noteId, null);
}

// ---------------------------------------------------------------------------
// Event delegation
// ---------------------------------------------------------------------------

function onContainerClick(e) {
	if (e.target.classList.contains('note-editor')) return;
	if (e.target.classList.contains('note-title-input')) return;
	if (e.target.classList.contains('load-more-btn')) return;

	const card = e.target.closest('.note-card');
	if (!card) return;
	activateEditor(card.dataset.noteId);
}

function onContainerFocusOut(e) {
	const editor = e.target;
	if (!editor.classList.contains('note-editor')) return;

	// Defer so document.activeElement has settled on the new focus target
	setTimeout(() => {
		const noteId = editor.dataset.noteId;
		const card = getContainer().querySelector(`.note-card[data-note-id="${noteId}"]`);
		if (card && card.contains(document.activeElement)) return;
		if (activeNoteId === noteId) deactivateEditor(noteId);
	}, 0);
}

function onContainerKeydown(e) {
	const editor = e.target;
	if (!editor.classList.contains('note-editor')) return;

	if ((e.ctrlKey || e.metaKey) && e.key === 's') {
		e.preventDefault();
		commitSave(editor.dataset.noteId);
	}
	if (e.key === 'Escape') {
		deactivateEditor(editor.dataset.noteId);
	}
}

async function onTitleBlur(e) {
	const input = e.target;
	if (!input.classList.contains('note-title-input')) return;

	const noteId = input.dataset.noteId;
	const newTitle = input.value;
	const note = corpus.find(n => n.id === noteId);
	if (!note || note.title === newTitle) return;

	note.title = newTitle;
	indexDirty = true;
	await webviewApi.postMessage({ name: 'updateTitle', noteId, title: newTitle });
}

// ---------------------------------------------------------------------------
// Search — matched against the in-memory index, so no debounce is needed
// ---------------------------------------------------------------------------

async function runSearch(query) {
	if (activeNoteId) {
		await commitSave(activeNoteId);
		activeNoteId = null;
	}

	searchQuery = query;
	resetRenderWindow();

	if (query && isOperatorQuery(query)) {
		serverResults = await webviewApi.postMessage({ name: 'search', query });
		fullRender();
		return;
	}

	serverResults = null;
	fullRender();
	if (!query) scrollToBottom();
}

function onSearchInput(e) {
	const query = e.target.value.trim();
	// Operator queries need a round trip, so keep a small debounce for those
	// only; plain queries render synchronously as you type.
	if (isOperatorQuery(query)) {
		clearTimeout(onSearchInput._timer);
		onSearchInput._timer = setTimeout(() => runSearch(query), 250);
		return;
	}
	clearTimeout(onSearchInput._timer);
	runSearch(query);
}

async function clearSearch() {
	const input = document.getElementById('search-input');
	input.value = '';
	input.blur();
	await runSearch('');
}

// ---------------------------------------------------------------------------
// New note
// ---------------------------------------------------------------------------

async function onNewNote() {
	if (activeNoteId) {
		await commitSave(activeNoteId);
		activeNoteId = null;
	}

	// Clear an active search so the new note is actually visible
	if (searchQuery) {
		document.getElementById('search-input').value = '';
		searchQuery = '';
		serverResults = null;
	}

	const note = await webviewApi.postMessage({
		name: 'newNote',
		folderId: followNotebook ? currentFolderId : null,
	});

	corpus.push(note);
	indexDirty = true;
	resetRenderWindow();
	fullRender();

	await activateEditor(note.id);
	scrollToNote(note.id, true);

	const card = getContainer().querySelector(`.note-card[data-note-id="${note.id}"]`);
	if (card) {
		const titleInput = card.querySelector('.note-title-input');
		if (titleInput) titleInput.focus();
	}
}

// ---------------------------------------------------------------------------
// Messages from the plugin
// ---------------------------------------------------------------------------

webviewApi.onMessage((message) => {
	if (message.name === 'focusSearch') {
		const input = document.getElementById('search-input');
		if (input) {
			input.focus();
			input.select();
		}
		return;
	}

	if (message.name === 'noteUpdated') {
		const note = corpus.find(n => n.id === message.noteId);
		if (!note) return;
		if (activeNoteId === message.noteId) return;
		note._editorBody = message.body;
		note.body = message.body;
		invalidatePlain(note);
		indexDirty = true;
	}
});

async function applyContext(ctx) {
	const folderChanged = ctx.folderId !== currentFolderId;
	const noteChanged = ctx.selectedNoteId !== selectedNoteId;
	if (!folderChanged && !noteChanged) return;

	currentFolderId = ctx.folderId;
	currentFolderTitle = ctx.folderTitle
		|| (folderById.get(ctx.folderId) || {}).title
		|| null;

	const previousSelected = selectedNoteId;
	selectedNoteId = ctx.selectedNoteId;

	if (folderChanged) {
		// The stream is about to be rebuilt — flush any open editor first
		if (activeNoteId) {
			await commitSave(activeNoteId);
			activeNoteId = null;
		}
		renderNotebookChip();
		resetRenderWindow();
		fullRender();
		// Land on the selected note, or the most recent note in the notebook
		if (!selectedNoteId || !scrollToNote(selectedNoteId, false)) scrollToBottom();
		return;
	}

	// Selection changed within the same notebook: repaint only the two affected
	// cards. A card being edited is left alone — repainting it would recreate
	// the contenteditable and throw away the caret.
	if (previousSelected && previousSelected !== activeNoteId) refreshCard(previousSelected, null);
	if (selectedNoteId && selectedNoteId !== activeNoteId) {
		refreshCard(selectedNoteId, null);
		scrollToNote(selectedNoteId, true);
	}
}

// Joplin has no folder-selection event, and plugin-to-webview postMessage is
// fire-and-forget (it does not arrive reliably), so the webview pulls the
// current notebook/note selection on a timer. applyContext() returns
// immediately when nothing changed, and readContext() on the plugin side only
// reads Joplin's in-memory store, so an idle poll costs close to nothing.
const CONTEXT_POLL_MS = 250;
let contextPollBusy = false;

async function pollContext() {
	if (contextPollBusy) return;
	contextPollBusy = true;
	try {
		const ctx = await webviewApi.postMessage({ name: 'getContext' });
		if (ctx) await applyContext(ctx);
	} catch (e) {
		// Plugin not ready yet — next tick will retry
	} finally {
		contextPollBusy = false;
	}
}

// Ctrl+F when the webview already has focus
document.addEventListener('keydown', (e) => {
	if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
		e.preventDefault();
		e.stopPropagation();
		const input = document.getElementById('search-input');
		if (input) {
			input.focus();
			input.select();
		}
	}
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

async function init() {
	const root = document.getElementById('fanfold-root');

	root.innerHTML = `
<div id="fanfold-toolbar">
  <input id="search-input" type="text" placeholder="Search notes…" autocomplete="off" />
  <span id="note-count"></span>
  <button id="new-note-btn" title="New note">+ New note</button>
</div>
<div id="notebook-chip" class="hidden"></div>
<div id="notes-container"><div class="loading">Loading…</div></div>
<div id="fanfold-bottom-bar">
  <button id="new-note-bottom-btn">+ New note at bottom</button>
</div>`;

	const searchInput = document.getElementById('search-input');
	searchInput.addEventListener('input', onSearchInput);
	searchInput.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') clearSearch();
	});

	document.getElementById('new-note-btn').addEventListener('click', onNewNote);
	document.getElementById('new-note-bottom-btn').addEventListener('click', onNewNote);

	const container = getContainer();
	container.addEventListener('click', onContainerClick);
	container.addEventListener('focusout', onContainerFocusOut);
	container.addEventListener('keydown', onContainerKeydown);
	container.addEventListener('blur', onTitleBlur, true);

	const data = await webviewApi.postMessage({ name: 'loadAll' });

	corpus = data.notes || [];
	folderById = new Map((data.folders || []).map(f => [f.id, f]));

	const ctx = data.context || {};
	currentFolderId = ctx.folderId || null;
	currentFolderTitle = ctx.folderTitle
		|| (folderById.get(currentFolderId) || {}).title
		|| null;
	selectedNoteId = ctx.selectedNoteId || null;

	buildIndex();
	renderNotebookChip();
	fullRender();

	if (!didInitialScroll) {
		didInitialScroll = true;
		if (!selectedNoteId || !scrollToNote(selectedNoteId, false)) scrollToBottom();
	}

	setInterval(pollContext, CONTEXT_POLL_MS);
}

// DOMContentLoaded does not reliably fire in Joplin's webview iframe —
// the script runs after the HTML is already parsed, so call init directly.
init();
