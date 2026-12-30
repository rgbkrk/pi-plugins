// Shared contract for `rgbkrk.fork-edit`: reading editable user/assistant turns from a session's Durable SQLite
// store and cloning + patching them into a freshly created forked session.

import { arr, bool, int, method, obj, oneOf, opt, PersonId, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { forkEditPlugin } from "./plugin.ts";

export const EditablePart = obj({
	partIndex: int(),
	kind: oneOf("thinking", "text"),
	text: str(),
});
export type EditablePart = Static<typeof EditablePart>;

export const EditableEntry = obj({
	id: int(),
	kind: oneOf("user", "assistant"),
	parts: arr(EditablePart),
});
export type EditableEntry = Static<typeof EditableEntry>;

export const EntryPatch = obj({
	id: int(),
	parts: arr(
		obj({
			partIndex: int(),
			text: str(),
		}),
	),
});
export type EntryPatch = Static<typeof EntryPatch>;

export const ForkEditService = forkEditPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		readEntries: method(
			obj({ session: SessionId }),
			obj({ entries: arr(EditableEntry), error: opt(str()) }),
		),
		cloneAndPatch: method(
			obj({
				sourceSession: SessionId,
				targetSession: SessionId,
				patches: arr(EntryPatch),
				upToEntryId: opt(int()),
			}),
			obj({
				ok: bool(),
				patchedCount: int(),
				truncatedCount: int(),
				error: opt(str()),
			}),
		),
	},
});
