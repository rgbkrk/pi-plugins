// Server facet for `rgbkrk.fork-edit`: person-only access to read and fork+patch session Durable SQLite stores.

import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { ForkEditService } from "./contract.ts";
import { cloneAndPatchSessionStore, readEditableEntries } from "./store.ts";

const NOT_PERSON = deny("fork-edit: only a signed-in person may fork and edit session history");

export default defineFacet((host) => {
	host.serve(
		ForkEditService,
		() => ({
			readEntries: async ({ session }) => readEditableEntries(session),
			cloneAndPatch: async (args) => cloneAndPatchSessionStore(args),
		}),
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : NOT_PERSON),
		},
	);
});
