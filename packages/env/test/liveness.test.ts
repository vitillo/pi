// The daemon's silence limit in real time: 30 s without a byte, which only the daemon's own process can count.

import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { daemon } from "./daemon.ts";

/** Past the limit and the ping that notices it (35 s). */
const PAST_LIMIT_MS = 38_000;

const children: ChildProcess[] = [];
afterAll(() => {
	for (const child of children) child.kill("SIGKILL");
});

/** A daemon whose client holds its pipes open and says nothing, as a frozen one does. */
function serve(...flags: string[]): ChildProcess {
	const child = spawn(daemon, ["serve", "--token", "ab", ...flags], { stdio: ["pipe", "pipe", "inherit"] });
	child.stdout!.resume();
	children.push(child);
	return child;
}

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

describe.concurrent("The daemon's silence limit", { timeout: 60_000 }, () => {
	it("ends a daemon whose client may be gone", async () => {
		const child = serve();
		await sleep(PAST_LIMIT_MS);
		expect(child.exitCode).toBe(0);
	});

	it("keeps a local daemon while its client is frozen, and ends it with the client", async () => {
		const child = serve("--local");
		await sleep(PAST_LIMIT_MS);
		expect(running(child)).toBe(true);
		const exited = new Promise((resolve) => child.once("exit", resolve));
		child.stdin!.end();
		expect(await exited).toBe(0);
	});

	// Windows has no SIGSTOP.
	it.skipIf(process.platform === "win32")("does not count the daemon's own freeze", async () => {
		const child = serve();
		await sleep(1000);
		child.kill("SIGSTOP");
		await sleep(PAST_LIMIT_MS);
		child.kill("SIGCONT");
		await sleep(6000);
		expect(running(child)).toBe(true);
	});
});
