import joplin from 'api';

// ---------------------------------------------------------------------------
// Data helpers
// ---------------------------------------------------------------------------

const NOTE_FIELDS = ['id', 'title', 'body', 'user_created_time', 'user_updated_time', 'parent_id'];

async function getAllNotes(): Promise<any[]> {
	const all: any[] = [];
	let page = 1;
	while (true) {
		const r = await joplin.data.get(['notes'], {
			fields: NOTE_FIELDS,
			order_by: 'user_created_time',
			order_dir: 'ASC',
			page,
			limit: 100,
		});
		all.push(...r.items);
		if (!r.has_more) break;
		page++;
	}
	return all;
}

async function getFolders(): Promise<any[]> {
	const all: any[] = [];
	let page = 1;
	while (true) {
		const r = await joplin.data.get(['folders'], {
			fields: ['id', 'title', 'parent_id'],
			page,
			limit: 100,
		});
		all.push(...r.items);
		if (!r.has_more) break;
		page++;
	}
	return all;
}

// Server-side search. Only used for queries containing Joplin search operators
// (tag:, notebook:, etc.) — plain text queries are matched client-side against
// the in-memory index, which is instant.
async function searchNotes(query: string): Promise<any[]> {
	const all: any[] = [];
	let page = 1;
	while (true) {
		const r = await joplin.data.get(['search'], {
			query,
			fields: NOTE_FIELDS,
			page,
			limit: 100,
		});
		all.push(...r.items);
		if (!r.has_more) break;
		page++;
	}
	all.sort((a, b) => a.user_created_time - b.user_created_time);
	return all;
}

// The notebook selected in the sidebar plus the note selected in the note list.
async function readContext(): Promise<any> {
	let folderId: string = null;
	let folderTitle: string = null;
	let selectedNoteId: string = null;

	try {
		const ids = await joplin.workspace.selectedNoteIds();
		if (ids && ids.length) selectedNoteId = ids[0];
	} catch (e) {
		// no selection
	}

	try {
		const folder = await joplin.workspace.selectedFolder();
		if (folder) {
			folderId = folder.id;
			folderTitle = folder.title;
		}
	} catch (e) {
		// no folder
	}

	return { folderId, folderTitle, selectedNoteId };
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

joplin.plugins.register({
	onStart: async function() {
		const editors = joplin.views.editors;
		const handle = await editors.create('fanfold_editor');

		await editors.setHtml(handle, `
			<html>
			<head><meta charset="utf-8"></head>
			<body>
				<div id="fanfold-root"></div>
			</body>
			</html>
		`);
		await editors.addScript(handle, './webview.css');
		await editors.addScript(handle, './webview.js');

		await editors.onMessage(handle, async (message: any) => {
			switch (message.name) {

				// One round trip at startup: notes, folders and current context.
				case 'loadAll': {
					const [notes, folders, context] = await Promise.all([
						getAllNotes(),
						getFolders(),
						readContext(),
					]);
					return { notes, folders, context };
				}

				// Polled by the webview. Plugin-to-webview postMessage is
				// fire-and-forget and does not arrive reliably, so the webview
				// pulls context rather than having it pushed.
				case 'getContext':
					return await readContext();

				// The folder list can change after startup (new notebooks), so the
				// command palette refreshes it when it opens.
				case 'getFolders':
					return await getFolders();

				case 'moveNote':
					await joplin.data.put(
						['notes', message.noteId],
						null,
						{ parent_id: message.folderId },
					);
					return { ok: true };

				case 'getNoteBody': {
					const note = await joplin.data.get(
						['notes', message.noteId],
						{ fields: ['id', 'body'] },
					);
					return note.body ?? '';
				}

				case 'saveNote':
					await editors.saveNote(handle, {
						noteId: message.noteId,
						body: message.body,
					});
					return { ok: true };

				case 'updateTitle':
					await joplin.data.put(
						['notes', message.noteId],
						null,
						{ title: message.title },
					);
					return { ok: true };

				case 'newNote': {
					// Honour the notebook the webview is currently filtered to, so a
					// new note lands where the user can see it.
					let parentId = message.folderId ?? null;
					if (!parentId) {
						const folder = await joplin.workspace.selectedFolder();
						parentId = folder?.id ?? null;
					}
					const created = await joplin.data.post(
						['notes'],
						null,
						{ title: '', body: '', parent_id: parentId },
					);
					return {
						id: created.id,
						title: created.title ?? '',
						body: '',
						user_created_time: created.user_created_time,
						user_updated_time: created.user_updated_time,
						parent_id: created.parent_id ?? null,
					};
				}

				case 'search':
					return await searchNotes(message.query);

				default:
					return null;
			}
		});

		await editors.onActivationCheck(handle, async () => true);

		await editors.onUpdate(handle, async (event) => {
			editors.postMessage(handle, {
				name: 'noteUpdated',
				noteId: event.noteId,
				body: event.newBody,
			});
		});

		// -------------------------------------------------------------------
		// Commands
		// -------------------------------------------------------------------

		await joplin.commands.register({
			name: 'showFanfold',
			label: 'Show Fanfold',
			execute: async () => {
				await joplin.commands.execute('showEditorPlugin');
			},
		});

		await joplin.commands.register({
			name: 'fanfoldFocusSearch',
			label: 'Fanfold: Focus search bar',
			execute: async () => {
				editors.postMessage(handle, { name: 'focusSearch' });
			},
		});

		await joplin.commands.register({
			name: 'fanfoldCommandPalette',
			label: 'Fanfold: Command palette',
			execute: async () => {
				editors.postMessage(handle, { name: 'openPalette' });
			},
		});

		await joplin.views.menus.create('fanfoldMenu', 'Fanfold', [
			{ commandName: 'showFanfold' },
			{ commandName: 'fanfoldFocusSearch' },
			{ commandName: 'fanfoldCommandPalette' },
		]);
	},
});
