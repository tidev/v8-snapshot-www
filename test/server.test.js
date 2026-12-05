// The request handling that needs no `mksnapshot`, so it runs anywhere.
// test/smoke.js covers generating, in the container.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const port = 30000 + Math.floor(Math.random() * 10000);
const base = `http://localhost:${port}`;
const dataDir = mkdtempSync(path.join(tmpdir(), 'v8-snapshot-test-'));
let server;

before(async () => {
	server = spawn(process.execPath, ['app/index.js'], {
		env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
		stdio: ['ignore', 'pipe', 'inherit']
	});
	await new Promise((resolve) => server.stdout.once('data', resolve));
});

after(() => {
	server.kill();
	rmSync(dataDir, { recursive: true, force: true });
});

const gen = (body, type = 'application/json') =>
	fetch(`${base}/gen`, {
		method: 'POST',
		headers: { 'content-type': type },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});

test('serves the home page and favicon', async () => {
	const home = await fetch(base);
	assert.equal(home.status, 200);
	assert.match(await home.text(), /V8Snapshots\.h Generator/);
	assert.equal((await fetch(`${base}/favicon.ico`)).status, 200);
	assert.equal((await fetch(`${base}/static/index.html`)).status, 404);
});

test('refuses anything but JSON', async () => {
	const res = await gen('v8=1.2.3.4', 'application/x-www-form-urlencoded');
	assert.equal(res.status, 400);
	assert.equal(await res.text(), 'Invalid content type');
	assert.equal((await gen('{not json')).status, 400);
	assert.equal((await gen({ v8: '8.8.278.17' })).status, 400);
	assert.equal((await gen({ v8: '8.8.278.17', script: '' })).status, 400);
	assert.equal((await gen({ v8: 8, script: 'x' })).status, 400);
});

test('accepts a charset on the content type', async () => {
	const res = await gen({ v8: '../8', script: 'x' }, 'application/json; charset=utf-8');
	assert.equal(await res.text(), 'Invalid V8 version');
});

test('accepts only four dot-separated numbers as the version', async () => {
	for (const v8 of ['../../etc', '8.8.278', '8.8.278.17/../x', '8.8.278.17 ', 'v8.8.278.17', '']) {
		const res = await gen({ v8, script: 'x' });
		assert.equal(res.status, 400, v8);
	}
});

// Only the headers are sent: the server answers from Content-Length without
// reading the body, and a client still writing one would race the close.
test('refuses a body over the limit', async () => {
	const status = await new Promise((resolve, reject) => {
		const req = http.request(`${base}/gen`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'content-length': 3 * 1024 * 1024 }
		});
		req.on('response', (res) => {
			res.resume();
			resolve(res.statusCode);
			req.destroy();
		});
		req.on('error', reject);
		req.flushHeaders();
	});
	assert.equal(status, 413);
});

test('answers anything else with 404', async () => {
	assert.equal((await fetch(`${base}/gen`)).status, 404);
	assert.equal((await fetch(`${base}/nope`)).status, 404);
});
