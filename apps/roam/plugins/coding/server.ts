// The coding plugin on the server (target §8, §20): the project kind, the app's pins (`pins.ts`: the mark and the
// Selection the rail's Pinned section lists) and Pi opening with the coding app (`starter.ts`).

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveMarks, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Pinned, PinnedOrder, PinnedSessions, SessionOrder, TopLevelOrder } from "./pins.ts";
import { serveProject } from "./project.ts";
import { serveStarter } from "./starter.ts";

export default defineFacet((host, self) => {
	serveProject(host);
	serveMarks(host, [Pinned, SessionOrder, PinnedOrder]);
	serveSelections(host, [PinnedSessions]);
	self.contribute(Preferences, [TopLevelOrder]);
	serveStarter(host);
});
