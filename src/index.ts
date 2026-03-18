import joplin from 'api';

// ---------------------------------------------------------------------------
// Data helpers
// ---------------------------------------------------------------------------

async function getAllNotes(): Promise<any[]> {
	const all: any[] = [];
	let page = 1;
	while (true) {
		const r = await joplin.data.get(['notes'], {
			fields: ['id', 'title', 'body', 'user_created_time', 'user_updated_time', 'parent_id'],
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

async function searchNotes(query: string): Promise<any[]> {
	const all: any[] = [];
	let page = 1;
	while (true) {
		const r = await joplin.data.get(['search'], {
			query,
			fields: ['id', 'title', 'body', 'user_created_time', 'user_updated_time', 'parent_id'],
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

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

joplin.plugins.register({
	onStart: async function() {
		console.log('fanfold: onStart');

		const editors = joplin.views.editors;

		// Use the older create() API — broader compatibility
		const handle = await editors.create('fanfold_editor');
		console.log('fanfold: editor created, handle =', handle);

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
			console.log('fanfold: message from webview:', message.name);
			switch (message.name) {

				case 'loadNotes':
					return await getAllNotes();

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
					const folder = await joplin.workspace.selectedFolder();
					const created = await joplin.data.post(
						['notes'],
						null,
						{
							title: '',
							body: '',
							parent_id: folder?.id ?? null,
						},
					);
					return {
						id: created.id,
						title: created.title ?? '',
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

		await editors.onActivationCheck(handle, async () => {
			console.log('fanfold: onActivationCheck — returning true');
			return true;
		});

		await editors.onUpdate(handle, async (event) => {
			console.log('fanfold: onUpdate, noteId =', event.noteId);
			editors.postMessage(handle, {
				name: 'noteUpdated',
				noteId: event.noteId,
				body: event.newBody,
			});
		});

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

		await joplin.views.menus.create('fanfoldMenu', 'Fanfold', [
			{ commandName: 'showFanfold' },
			{ commandName: 'fanfoldFocusSearch' },
		]);

		console.log('fanfold: setup complete');
	},
});
