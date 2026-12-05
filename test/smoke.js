// Checks a running server end to end, `mksnapshot` included:
//
//   node test/smoke.js http://localhost:3000
//
// Run against the container in CI (.github/workflows/container.yml), which is
// the only place `mksnapshot` runs: it is a Linux x86-64 binary.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const base = process.argv[2] ?? 'http://localhost:3000';
const payload = await readFile(new URL('payload.json', import.meta.url), 'utf8');
const { v8 } = JSON.parse(payload);

const gen = (body) =>
	fetch(`${base}/gen`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body
	});

const step = async (name, fn) => {
	const started = Date.now();
	await fn();
	console.log(`ok - ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
};

// `mksnapshot` is deterministic: the same script and V8 version give the same
// header. This is the SHA-256 of the header the Dokku server returned for
// test/payload.json on 2026-12-05, so a match means the move changed nothing
// the SDK receives. Change it only with test/payload.json.
const EXPECTED = '4cd45db8fec13524dde9c6be836359fd80520409ed99b9557a2f86659bd9770a';

await step('generates the same header as the old server', async () => {
	const res = await gen(payload);
	const body = await res.text();
	assert.equal(res.status, 200, body.slice(0, 500));
	assert.equal(createHash('sha256').update(body).digest('hex'), EXPECTED);
});

await step('rejects a bad version', async () => {
	const res = await gen(JSON.stringify({ v8: '../../etc', script: 'x' }));
	assert.equal(res.status, 400);
});

await step('rejects a version with no V8 build', async () => {
	const res = await gen(JSON.stringify({ v8: '0.0.0.0', script: 'x' }));
	assert.equal(res.status, 400);
});

await step('stops a script that never ends, and is busy meanwhile', async () => {
	// The script is wrapped in a function that `mksnapshot` only compiles, so
	// the loop has to close that function to run at the top level.
	const endless = gen(JSON.stringify({ v8, script: '}; while (true) {} {' }));
	// Let the endless one take the server first.
	await new Promise((resolve) => setTimeout(resolve, 2000));
	const meanwhile = await gen(payload);
	assert.equal(meanwhile.status, 202);

	const res = await endless;
	const body = await res.text();
	assert.equal(res.status, 422, body);
	assert.match(body, /took longer than/);
});

await step('survives a script that eats memory', async () => {
	// Either V8 gives up or the container's memory limit kills `mksnapshot`,
	// the biggest process in it. The server itself carries on.
	const res = await gen(
		JSON.stringify({ v8, script: '}; const a = []; while (true) a.push(new Array(1e6).fill(1)); {' })
	);
	assert.equal(res.status, 422, await res.text());
});

await step('works again afterwards', async () => {
	const res = await gen(payload);
	assert.equal(res.status, 200);
});
