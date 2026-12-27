// The Theme plugin's web facet: mounts a pageHold that activates `html[data-rgbkrk-theme="shadcn"]` globally
// while enabled, and removes the attribute cleanly if the plugin is switched off.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import styles from "./theme.module.css";

export default defineFacet((_host, self) => {
	pageHold(self, ThemeHold);
});

function ThemeHold() {
	useEffect(() => {
		const root = document.documentElement;
		root.setAttribute("data-rgbkrk-theme", "shadcn");
		return () => {
			if (root.getAttribute("data-rgbkrk-theme") === "shadcn") {
				root.removeAttribute("data-rgbkrk-theme");
			}
		};
	}, []);
	return <span className={styles.marker} />;
}
