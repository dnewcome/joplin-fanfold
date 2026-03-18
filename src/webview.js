'use strict';

/* global webviewApi */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let allNotes = [];          // full list (or current search results)
let activeNoteId = null;    // which card has an open textarea
let isSearchActive = false; // true when showing search results
let saveInProgress = false;

// ---------------------------------------------------------------------------
// Preview helpers
// ---------------------------------------------------------------------------

function stripTags(html) {
	// Create a temporary element to extract plain text from HTML
	const tmp = document.createElement('div');
	tmp.innerHTML = html;
	return tmp.textContent || tmp.innerText || '';
}

function makePreview(body, maxLen) {
	if (!body) return '';
	// Strip HTML tags then collapse whitespace
	const text = stripTags(body).replace(/\s+/g, ' ').trim();
	if (text.length <= maxLen) return esc(text);
	return esc(text.slice(0, maxLen)) + '…';
}

// ---------------------------------------------------------------------------
// Escaping
// ---------------------------------------------------------------------------

function esc(s) {
	return String(s == null ? '' : s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

function formatDate(ms) {
	if (!ms) return '';
	const d = new Date(ms);
	return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function buildCard(note, editBody) {
	const isEditing = editBody != null;
	const dateStr = esc(formatDate(note.user_updated_time || note.user_created_time));

	let bodySection;
	if (isEditing) {
		// contenteditable renders HTML notes as rich text; markdown notes as plain text
		bodySection = `<div class="note-editor" contenteditable="true" data-note-id="${esc(note.id)}">${editBody || ''}</div>`;
	} else {
		const preview = makePreview(note.body || note._editorBody || '', 300);
		bodySection = `<div class="note-body-placeholder${preview ? '' : ' empty'}" data-note-id="${esc(note.id)}">${preview || '<em>Empty note — click to edit</em>'}</div>`;
	}

	return `
<div class="note-card${isEditing ? ' editing' : ''}" data-note-id="${esc(note.id)}">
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

// ---------------------------------------------------------------------------
// DOM manipulation — prefer targeted updates over full re-render
// ---------------------------------------------------------------------------

function fullRender() {
	const container = getContainer();
	const countEl = document.getElementById('note-count');
	if (countEl) countEl.textContent = allNotes.length ? `${allNotes.length} notes` : '';

	if (!allNotes.length) {
		container.innerHTML = '<div class="empty-state">No notes. Click "+ New note" to get started.</div>';
		return;
	}
	container.innerHTML = allNotes.map(n => buildCard(n, n.id === activeNoteId ? n._editorBody : null)).join('');
}

function refreshCard(noteId, editBody) {
	const existing = getContainer().querySelector(`.note-card[data-note-id="${noteId}"]`);
	if (!existing) return;
	const note = allNotes.find(n => n.id === noteId);
	if (!note) return;
	const tmp = document.createElement('div');
	tmp.innerHTML = buildCard(note, editBody);
	const newCard = tmp.firstElementChild;
	existing.replaceWith(newCard);
	if (editBody != null) {
		const editor = newCard.querySelector('.note-editor');
		if (editor) {
			editor.focus();
			// Move cursor to end
			const range = document.createRange();
			range.selectNodeContents(editor);
			range.collapse(false);
			const sel = window.getSelection();
			sel.removeAllRanges();
			sel.addRange(range);
		}
	}
}

// ---------------------------------------------------------------------------
// Editing lifecycle
// ---------------------------------------------------------------------------

async function activateEditor(noteId) {
	if (activeNoteId === noteId) return;

	// Save whatever is currently open
	if (activeNoteId) {
		await commitSave(activeNoteId);
	}

	const note = allNotes.find(n => n.id === noteId);
	if (!note) return;
	// Use cached body if available, otherwise fetch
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
	const note = allNotes.find(n => n.id === noteId);
	if (note) note._editorBody = body;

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
	// Revert card to placeholder view
	refreshCard(noteId, null);
}

// ---------------------------------------------------------------------------
// Event delegation
// ---------------------------------------------------------------------------

function onContainerClick(e) {
	// Clicking inside an already-open editor does nothing special
	if (e.target.classList.contains('note-editor')) return;

	// Title input — don't activate editor body
	if (e.target.classList.contains('note-title-input')) return;

	const card = e.target.closest('.note-card');
	if (!card) return;
	activateEditor(card.dataset.noteId);
}

function onContainerFocusOut(e) {
	// FocusOut fires when focus leaves the textarea. Check that focus hasn't
	// moved to another element inside the same card.
	const ta = e.target;
	if (!ta.classList.contains('note-editor')) return;

	// Use a short timeout so the relatedTarget is resolved
	setTimeout(() => {
		const noteId = ta.dataset.noteId;
		// If focus went inside the same card, don't deactivate
		const card = getContainer().querySelector(`.note-card[data-note-id="${noteId}"]`);
		if (card && card.contains(document.activeElement)) return;
		if (activeNoteId === noteId) {
			deactivateEditor(noteId);
		}
	}, 0);
}

function onContainerKeydown(e) {
	const ta = e.target;
	if (!ta.classList.contains('note-editor')) return;
	if ((e.ctrlKey || e.metaKey) && e.key === 's') {
		e.preventDefault();
		commitSave(ta.dataset.noteId);
	}
	if (e.key === 'Escape') {
		deactivateEditor(ta.dataset.noteId);
	}
}

async function onTitleBlur(e) {
	const input = e.target;
	if (!input.classList.contains('note-title-input')) return;
	const noteId = input.dataset.noteId;
	const newTitle = input.value;
	const note = allNotes.find(n => n.id === noteId);
	if (!note || note.title === newTitle) return;
	note.title = newTitle;
	await webviewApi.postMessage({ name: 'updateTitle', noteId, title: newTitle });
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

let searchDebounceTimer = null;

async function onSearchInput(e) {
	const query = e.target.value.trim();

	clearTimeout(searchDebounceTimer);
	searchDebounceTimer = setTimeout(async () => {
		if (activeNoteId) {
			await commitSave(activeNoteId);
			activeNoteId = null;
		}

		if (!query) {
			isSearchActive = false;
			allNotes = await webviewApi.postMessage({ name: 'loadNotes' });
		} else {
			isSearchActive = true;
			allNotes = await webviewApi.postMessage({ name: 'search', query });
		}
		fullRender();
	}, 300);
}

// ---------------------------------------------------------------------------
// New note
// ---------------------------------------------------------------------------

async function onNewNote() {
	if (activeNoteId) {
		await commitSave(activeNoteId);
		activeNoteId = null;
	}

	const note = await webviewApi.postMessage({ name: 'newNote' });
	allNotes.push(note);

	// Re-render so the card exists in the DOM, then activate it
	fullRender();

	await activateEditor(note.id);

	const container = getContainer();
	const newCard = container.querySelector(`.note-card[data-note-id="${note.id}"]`);
	if (newCard) {
		newCard.scrollIntoView({ behavior: 'smooth', block: 'end' });
		// Focus the title first for a natural new-note flow
		const titleInput = newCard.querySelector('.note-title-input');
		if (titleInput) titleInput.focus();
	}
}

// ---------------------------------------------------------------------------
// External update from plugin (e.g. sync)
// ---------------------------------------------------------------------------

webviewApi.onMessage((message) => {
	if (message.name === 'focusSearch') {
		const searchInput = document.getElementById('search-input');
		if (searchInput) {
			searchInput.focus();
			searchInput.select();
		}
	} else if (message.name === 'noteUpdated') {
		const note = allNotes.find(n => n.id === message.noteId);
		if (!note) return;
		if (activeNoteId === message.noteId) return;
		note._editorBody = message.body;
	}
});

// Intercept Ctrl+F when the webview already has focus
document.addEventListener('keydown', (e) => {
	if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
		e.preventDefault();
		e.stopPropagation();
		const searchInput = document.getElementById('search-input');
		if (searchInput) {
			searchInput.focus();
			searchInput.select();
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
<div id="notes-container"><div class="loading">Loading…</div></div>
<div id="fanfold-bottom-bar">
  <button id="new-note-bottom-btn">+ New note at bottom</button>
</div>`;

	document.getElementById('search-input').addEventListener('input', onSearchInput);
	document.getElementById('search-input').addEventListener('keydown', async (e) => {
		if (e.key === 'Escape') {
			const input = document.getElementById('search-input');
			input.value = '';
			input.blur();
			isSearchActive = false;
			allNotes = await webviewApi.postMessage({ name: 'loadNotes' });
			fullRender();
		}
	});
	document.getElementById('new-note-btn').addEventListener('click', onNewNote);
	document.getElementById('new-note-bottom-btn').addEventListener('click', onNewNote);

	const container = getContainer();
	container.addEventListener('click', onContainerClick);
	container.addEventListener('focusout', onContainerFocusOut);
	container.addEventListener('keydown', onContainerKeydown);
	container.addEventListener('blur', onTitleBlur, true);

	allNotes = await webviewApi.postMessage({ name: 'loadNotes' });
	console.log('fanfold webview: loadNotes returned', Array.isArray(allNotes) ? allNotes.length : allNotes, 'notes');
	fullRender();
}

// DOMContentLoaded does not reliably fire in Joplin's webview iframe —
// the script runs after the HTML is already parsed, so call init directly.
init();
