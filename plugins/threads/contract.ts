// The Threads plugin's shared contract: thread link records, context inheritance modes, and seed message builder.

import { arr, bool, int, method, obj, oneOf, opt, PersonId, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { threadsPlugin } from "./plugin.ts";

/** How much context a new user-dispatched thread inherits from its parent session. */
export const ThreadContextMode = oneOf("excerpt", "message", "recent", "none");
export type ThreadContextMode = Static<typeof ThreadContextMode>;

/** Persistent metadata linking a child thread `SessionWorkspace` back to its parent session and originating response. */
export const ThreadRecord = obj({
	id: str(),
	parentSession: SessionId,
	threadSession: SessionId,
	title: str({ max: 200 }),
	quote: str({ max: 4_000 }),
	answerKey: opt(str({ max: 200 })),
	contextMode: ThreadContextMode,
	createdAt: int(),
	archived: bool(),
});
export type ThreadRecord = Static<typeof ThreadRecord>;

/** Server remote object storing persistent parent ↔ thread session relationships. */
export const ThreadsStore = threadsPlugin.remote("store", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		list: method(obj({ parentSession: SessionId }), obj({ threads: arr(ThreadRecord) })),
		listAll: method(obj({}), obj({ threads: arr(ThreadRecord) })),
		getByThread: method(obj({ threadSession: SessionId }), obj({ thread: opt(ThreadRecord) })),
		add: method(
			obj({
				parentSession: SessionId,
				threadSession: SessionId,
				title: str({ min: 1, max: 200 }),
				quote: str({ max: 4_000 }),
				answerKey: opt(str({ max: 200 })),
				contextMode: ThreadContextMode,
			}),
			obj({ thread: ThreadRecord }),
		),
		archive: method(obj({ id: str({ min: 1, max: 64 }), archived: bool() }), obj({ ok: bool() })),
		remove: method(obj({ id: str({ min: 1, max: 64 }) }), obj({ ok: bool() })),
	},
});

/** Derives a concise thread title from the user's prompt or selected quote. */
export function formatThreadTitle(prompt: string, quote: string): string {
	const raw = (prompt.trim() || quote.trim() || "Thread").replace(/\s+/g, " ");
	return raw.length <= 48 ? raw : `${raw.slice(0, 47)}…`;
}

/** Builds the seeded first message delivered to a newly launched thread session according to `contextMode`. */
export function buildThreadSeedMessage(args: {
	readonly prompt: string;
	readonly quote: string;
	readonly answerText?: string | undefined;
	readonly recentTurns?: string | undefined;
	readonly contextMode: ThreadContextMode;
}): string {
	const prompt = args.prompt.trim();
	const quote = args.quote.trim();
	const answer = args.answerText?.trim() ?? "";
	const recent = args.recentTurns?.trim() ?? "";

	if (args.contextMode === "none") {
		return prompt;
	}

	const sections: string[] = [];
	if (args.contextMode === "excerpt" && quote !== "") {
		const blockquoted = quote
			.split("\n")
			.map((line) => `> ${line}`)
			.join("\n");
		sections.push(`<parent-context mode="excerpt">\n${blockquoted}\n</parent-context>`);
	} else if (args.contextMode === "message") {
		const parts: string[] = [];
		if (quote !== "") parts.push(`Highlighted excerpt:\n> ${quote.replace(/\n/g, "\n> ")}`);
		if (answer !== "") parts.push(`Originating assistant response:\n${answer.slice(0, 6_000)}`);
		if (parts.length > 0) {
			sections.push(`<parent-context mode="message">\n${parts.join("\n\n")}\n</parent-context>`);
		}
	} else if (args.contextMode === "recent") {
		const parts: string[] = [];
		if (recent !== "") parts.push(recent.slice(-8_000));
		if (quote !== "") parts.push(`Highlighted excerpt:\n> ${quote.replace(/\n/g, "\n> ")}`);
		if (parts.length > 0) {
			sections.push(`<parent-context mode="recent">\n${parts.join("\n\n")}\n</parent-context>`);
		}
	}

	if (sections.length === 0) return prompt;
	return `${sections.join("\n\n")}\n\n${prompt}`;
}
