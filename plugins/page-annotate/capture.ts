// Zero-dependency in-app screenshot capture and annotation compositor.
// Clones the live viewport (excluding our overlay), preserves scroll positions, CSS rules, form values, and canvases,
// renders via SVG <foreignObject> onto a high-DPI <canvas>, then composites all annotations on top as a PNG File.

import { ANNOTATION_INK, type AnnotationShapeKind } from "./contract.ts";

export type Point = { readonly x: number; readonly y: number };

export type Rect = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

export type DrawnAnnotation = {
	readonly id: string;
	readonly number: number;
	readonly kind: AnnotationShapeKind;
	readonly note: string;
	readonly target: string;
	/** Box/arrow/pin coordinates in viewport pixels. */
	readonly start: Point;
	readonly end: Point;
	/** Freehand path points in viewport pixels (used when `kind === "draw"`). */
	readonly points: readonly Point[];
};

/** Normalizes two points into a positive-dimension Rect. */
export function rectFromPoints(a: Point, b: Point): Rect {
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return { x, y, width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** Where an annotation's numbered badge sits in viewport coordinates. */
export function badgePointOf(item: DrawnAnnotation): Point {
	switch (item.kind) {
		case "box": {
			const rect = rectFromPoints(item.start, item.end);
			return { x: rect.x, y: rect.y };
		}
		case "arrow":
			return item.start;
		case "pin":
			return item.start;
		case "draw":
			return item.points[0] ?? item.start;
	}
}

/**
 * Inspects the live DOM at viewport point `(x, y)` (ignoring our own annotation overlay) and returns a compact
 * descriptor useful for the agent (tag, key `data-*` / `aria-label`, and a short text snippet).
 */
export function describeElementAt(doc: Document, x: number, y: number): string {
	const stack = typeof doc.elementsFromPoint === "function" ? doc.elementsFromPoint(x, y) : [];
	const target = stack.find((el) => el.closest("[data-page-annotate-ui]") === null && el !== doc.documentElement);
	if (target === undefined) return "";

	// Prefer a semantically meaningful ancestor if we hit a bare span/svg/path.
	const meaningful =
		target.closest(
			"button, a, input, textarea, [role], [data-transcript-answer], [data-composer], [data-composer-field], [data-chip-kind], [data-pane], article, nav, header, aside",
		) ?? target;

	const tag = meaningful.tagName.toLowerCase();
	const attrs: string[] = [];
	const role = meaningful.getAttribute("role");
	if (role) attrs.push(`role="${role}"`);
	const aria = meaningful.getAttribute("aria-label");
	if (aria) attrs.push(`aria-label="${aria.slice(0, 40)}"`);
	for (const attr of Array.from(meaningful.attributes)) {
		if (attr.name.startsWith("data-") && attrs.length < 3) {
			attrs.push(attr.value ? `${attr.name}="${attr.value.slice(0, 28)}"` : attr.name);
		}
	}
	const text = (meaningful.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 48);
	const selector = attrs.length > 0 ? `${tag}[${attrs.join("][")}]` : tag;
	return text ? `${selector} “${text}”` : selector;
}

/** Collects CSS text from all accessible stylesheets on `doc`. */
function collectCssText(doc: Document): string {
	const chunks: string[] = [];
	for (const sheet of Array.from(doc.styleSheets)) {
		try {
			const rules = sheet.cssRules;
			if (!rules) continue;
			for (const rule of Array.from(rules)) {
				chunks.push(rule.cssText);
			}
		} catch {
			// Cross-origin stylesheet: skip silently.
		}
	}
	return chunks.join("\n");
}

/** Attempts to convert a loaded same-origin `<img>` to an inline PNG data URL. */
function inlineImageDataUrl(img: HTMLImageElement): string | undefined {
	if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) return undefined;
	if (img.src.startsWith("data:")) return img.src;
	try {
		const canvas = img.ownerDocument.createElement("canvas");
		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		const ctx = canvas.getContext("2d");
		if (!ctx) return undefined;
		ctx.drawImage(img, 0, 0);
		return canvas.toDataURL("image/png");
	} catch {
		return undefined;
	}
}

/**
 * Recursively clones `source`, omitting `[data-page-annotate-ui]` and `<script>` nodes, while copying live form
 * values, canvas bitmaps, same-origin images, and scroll offsets so the serialized DOM matches the visible screen.
 */
function cloneNodeForCapture(source: Element, doc: Document): Element | null {
	if (source.hasAttribute("data-page-annotate-ui")) return null;
	const tag = source.tagName.toLowerCase();
	if (tag === "script" || tag === "noscript") return null;

	// Replace <canvas> with an <img> snapshot of its bitmap.
	if (source instanceof HTMLCanvasElement) {
		try {
			const img = doc.createElement("img");
			img.src = source.toDataURL("image/png");
			const rect = source.getBoundingClientRect();
			img.setAttribute("style", source.getAttribute("style") ?? "");
			img.style.width = `${rect.width}px`;
			img.style.height = `${rect.height}px`;
			img.style.display = getComputedStyle(source).display;
			return img;
		} catch {
			return null;
		}
	}

	const clone = source.cloneNode(false) as Element;

	// Sync live form control states.
	if (source instanceof HTMLInputElement && clone instanceof HTMLInputElement) {
		if (source.type === "checkbox" || source.type === "radio") {
			if (source.checked) clone.setAttribute("checked", "");
			else clone.removeAttribute("checked");
		} else {
			clone.setAttribute("value", source.value);
		}
	} else if (source instanceof HTMLTextAreaElement && clone instanceof HTMLTextAreaElement) {
		clone.textContent = source.value;
	} else if (source instanceof HTMLImageElement && clone instanceof HTMLImageElement) {
		const inlined = inlineImageDataUrl(source);
		if (inlined !== undefined) clone.setAttribute("src", inlined);
	}

	const scrollLeft = source.scrollLeft;
	const scrollTop = source.scrollTop;
	const hasScroll = (scrollLeft > 0 || scrollTop > 0) && tag !== "html" && tag !== "body";

	const targetParent: Element = hasScroll
		? (() => {
				if (clone instanceof HTMLElement) {
					clone.style.overflow = "hidden";
				}
				const wrapper = doc.createElement("div");
				wrapper.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
				wrapper.style.width = "100%";
				wrapper.style.height = "100%";
				clone.appendChild(wrapper);
				return wrapper;
			})()
		: clone;

	for (const child of Array.from(source.childNodes)) {
		if (child.nodeType === Node.ELEMENT_NODE) {
			const clonedChild = cloneNodeForCapture(child as Element, doc);
			if (clonedChild !== null) targetParent.appendChild(clonedChild);
		} else if (child.nodeType === Node.TEXT_NODE) {
			targetParent.appendChild(doc.createTextNode(child.textContent ?? ""));
		}
	}

	return clone;
}

/** Captures the live viewport of `doc` onto a `<canvas>` using SVG `<foreignObject>`. */
async function captureViewportCanvas(doc: Document, scale: number): Promise<HTMLCanvasElement> {
	const win = doc.defaultView ?? window;
	const width = win.innerWidth;
	const height = win.innerHeight;

	const clonedBody = cloneNodeForCapture(doc.body, doc);
	if (clonedBody === null) throw new Error("Failed to clone document body");

	const rootClone = doc.documentElement.cloneNode(false) as HTMLElement;
	rootClone.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
	rootClone.style.width = `${width}px`;
	rootClone.style.height = `${height}px`;
	rootClone.style.overflow = "hidden";
	rootClone.style.margin = "0";

	const computedBg =
		getComputedStyle(doc.body).backgroundColor && getComputedStyle(doc.body).backgroundColor !== "rgba(0, 0, 0, 0)"
			? getComputedStyle(doc.body).backgroundColor
			: getComputedStyle(doc.documentElement).backgroundColor || "#ffffff";

	if (clonedBody instanceof HTMLElement) {
		clonedBody.style.width = `${width}px`;
		clonedBody.style.height = `${height}px`;
		clonedBody.style.overflow = "hidden";
		clonedBody.style.backgroundColor = computedBg;
	}

	const head = doc.createElement("head");
	const styleEl = doc.createElement("style");
	styleEl.textContent = collectCssText(doc);
	head.appendChild(styleEl);

	rootClone.appendChild(head);
	rootClone.appendChild(clonedBody);

	const xhtml = new XMLSerializer().serializeToString(rootClone);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;
	const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

	const img = new Image();
	img.width = width;
	img.height = height;
	await new Promise<void>((resolve, reject) => {
		const timer = win.setTimeout(() => reject(new Error("Screenshot timed out")), 8_000);
		img.onload = () => {
			win.clearTimeout(timer);
			resolve();
		};
		img.onerror = () => {
			win.clearTimeout(timer);
			reject(new Error("Failed to render SVG screenshot"));
		};
		img.src = dataUrl;
	});

	const canvas = doc.createElement("canvas");
	canvas.width = Math.round(width * scale);
	canvas.height = Math.round(height * scale);
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("Canvas 2D context unavailable");
	ctx.scale(scale, scale);
	ctx.fillStyle = computedBg;
	ctx.fillRect(0, 0, width, height);
	ctx.drawImage(img, 0, 0, width, height);
	return canvas;
}

/** Draws a single annotation (shape + numbered badge + optional short note pill) onto `ctx`. */
function drawAnnotationOnCanvas(ctx: CanvasRenderingContext2D, item: DrawnAnnotation, offsetX: number, offsetY: number): void {
	const colors = ANNOTATION_INK;
	ctx.save();
	ctx.lineCap = "round";
	ctx.lineJoin = "round";

	if (item.kind === "box") {
		const rect = rectFromPoints(item.start, item.end);
		const x = rect.x - offsetX;
		const y = rect.y - offsetY;
		ctx.fillStyle = colors.fill;
		ctx.strokeStyle = colors.stroke;
		ctx.lineWidth = 2.5;
		ctx.beginPath();
		ctx.roundRect(x, y, rect.width, rect.height, 6);
		ctx.fill();
		ctx.stroke();
	} else if (item.kind === "arrow") {
		const x1 = item.start.x - offsetX;
		const y1 = item.start.y - offsetY;
		const x2 = item.end.x - offsetX;
		const y2 = item.end.y - offsetY;
		const angle = Math.atan2(y2 - y1, x2 - x1);
		const headLen = 14;
		ctx.strokeStyle = colors.stroke;
		ctx.fillStyle = colors.stroke;
		ctx.lineWidth = 3;
		ctx.beginPath();
		ctx.moveTo(x1, y1);
		ctx.lineTo(x2, y2);
		ctx.stroke();

		ctx.beginPath();
		ctx.moveTo(x2, y2);
		ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
		ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
		ctx.closePath();
		ctx.fill();
	} else if (item.kind === "draw" && item.points.length > 1) {
		ctx.strokeStyle = colors.stroke;
		ctx.lineWidth = 3.5;
		ctx.beginPath();
		ctx.moveTo(item.points[0]!.x - offsetX, item.points[0]!.y - offsetY);
		for (let i = 1; i < item.points.length; i += 1) {
			ctx.lineTo(item.points[i]!.x - offsetX, item.points[i]!.y - offsetY);
		}
		ctx.stroke();
	}

	// Numbered badge
	const badge = badgePointOf(item);
	const bx = badge.x - offsetX;
	const by = badge.y - offsetY;
	const radius = 12;

	ctx.fillStyle = colors.stroke;
	ctx.strokeStyle = "#ffffff";
	ctx.lineWidth = 2;
	ctx.beginPath();
	ctx.arc(bx, by, radius, 0, Math.PI * 2);
	ctx.fill();
	ctx.stroke();

	ctx.fillStyle = "#ffffff";
	ctx.font = "700 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText(String(item.number), bx, by + 0.5);

	// Compact callout label pill next to the badge when a note is present
	const cleanNote = item.note.replace(/\s+/g, " ").trim();
	if (cleanNote !== "") {
		const label = cleanNote.length > 42 ? `${cleanNote.slice(0, 41)}…` : cleanNote;
		ctx.font = "600 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
		const textWidth = ctx.measureText(label).width;
		const pillX = bx + radius + 6;
		const pillY = by - 12;
		const pillW = textWidth + 14;
		const pillH = 24;

		ctx.fillStyle = "rgba(17, 24, 39, 0.88)";
		ctx.beginPath();
		ctx.roundRect(pillX, pillY, pillW, pillH, 6);
		ctx.fill();

		ctx.strokeStyle = colors.stroke;
		ctx.lineWidth = 1.5;
		ctx.stroke();

		ctx.fillStyle = "#ffffff";
		ctx.textAlign = "left";
		ctx.textBaseline = "middle";
		ctx.fillText(label, pillX + 7, pillY + pillH / 2 + 0.5);
	}

	ctx.restore();
}

/**
 * Captures the live page, applies optional `crop`, draws `annotations` on top at retina crispness, and returns a PNG
 * `File` ready to attach to the Pi Roam composer.
 */
export async function captureAnnotatedScreenshot(
	doc: Document,
	annotations: readonly DrawnAnnotation[],
	crop: Rect | null,
): Promise<File> {
	const win = doc.defaultView ?? window;
	const scale = Math.min(win.devicePixelRatio || 1, 2);
	const fullCanvas = await captureViewportCanvas(doc, scale);

	const outRect: Rect =
		crop !== null && crop.width >= 16 && crop.height >= 16
			? crop
			: { x: 0, y: 0, width: win.innerWidth, height: win.innerHeight };

	const outCanvas = doc.createElement("canvas");
	outCanvas.width = Math.round(outRect.width * scale);
	outCanvas.height = Math.round(outRect.height * scale);
	const ctx = outCanvas.getContext("2d");
	if (!ctx) throw new Error("Output canvas context unavailable");

	ctx.drawImage(
		fullCanvas,
		Math.round(outRect.x * scale),
		Math.round(outRect.y * scale),
		Math.round(outRect.width * scale),
		Math.round(outRect.height * scale),
		0,
		0,
		outCanvas.width,
		outCanvas.height,
	);

	ctx.scale(scale, scale);
	for (const item of annotations) {
		drawAnnotationOnCanvas(ctx, item, outRect.x, outRect.y);
	}

	const blob = await new Promise<Blob>((resolve, reject) => {
		outCanvas.toBlob((result) => {
			if (result === null) reject(new Error("Failed to encode PNG"));
			else resolve(result);
		}, "image/png");
	});

	const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
	return new File([blob], `page-annotation-${stamp}.png`, { type: "image/png" });
}
