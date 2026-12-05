/**
 * Generates the Titanium SDK's `V8Snapshots.h` for SDK builds on macOS and
 * Windows, which can't run V8's Linux-only `mksnapshot` themselves.
 *
 * The SDK's Android build (`android/titanium/libv8-services.js`) posts
 * `{ v8, script }` to `/gen`: the V8 version from the SDK's
 * `android/package.json` and its rolled-up `ti.main.js`. It expects:
 *
 * - 200 with the header,
 * - 202 when the server is busy: it waits six seconds and posts again, up to
 *   20 times,
 * - anything else: it gives up and builds without snapshots, unless the build
 *   requires them.
 *
 * Anyone can post here, and the script runs through `mksnapshot`. That tool
 * has no file or network access, so what needs guarding is the machine's CPU,
 * memory and disk, which it shares with titaniumsdk.com:
 *
 * - The V8 version must be four dot-separated numbers. It goes into a path on
 *   disk and the download URL.
 * - One request at a time. Others get the 202 the SDK already retries on.
 * - `mksnapshot` gets a deadline for the whole request, so a script that never
 *   ends is killed.
 * - Bodies over `BODY_LIMIT` are refused before they are read in full.
 *
 * No dependencies: Node's own modules are enough, and a public, unauthenticated
 * service is better off with nothing to keep patched but Node itself.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { ARCHITECTURES, renderHeader } from './header.js';

const run = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;

/** Where downloaded V8 builds are kept, one directory per version. */
const DATA_DIR = process.env.DATA_DIR || path.join(os.tmpdir(), 'v8-snapshot');

/** How long `mksnapshot` may run, for all architectures together. */
const GEN_TIMEOUT_MS = Number(process.env.GEN_TIMEOUT_MS) || 60_000;

/** How long downloading and unpacking a V8 build may take. */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/**
 * The largest request accepted. Android's rolled-up `ti.main.js` was about
 * 650 KB in 2026, a little more once escaped into JSON. This leaves room for
 * it to grow; raise it on purpose if it ever gets close.
 */
const BODY_LIMIT = 2 * 1024 * 1024;

const VERSION = /^\d+\.\d+\.\d+\.\d+$/;

const STATIC = {
	'/': ['index.html', 'text/html; charset=utf-8'],
	'/favicon.ico': ['favicon.ico', 'image/x-icon']
};

/** A failure with the status to answer with. */
class HttpError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

let busy = false;

/**
 * Downloads and unpacks the V8 build for `version` once, and returns its
 * `libs` directory. It is unpacked beside its final place and renamed into it,
 * so a failure partway leaves nothing behind that looks complete.
 */
async function v8Libs(version) {
	const releaseDir = path.join(DATA_DIR, version, 'release');
	const libs = path.join(releaseDir, 'libs');
	if (existsSync(libs)) {
		return libs;
	}

	const name = `libv8-${version}-release.tar.bz2`;
	const url = `https://github.com/tidev/v8_titanium/releases/download/v${version}/${name}`;
	const work = await fs.mkdtemp(path.join(DATA_DIR, `.${version}-`));
	try {
		const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
		const res = await fetch(url, { signal });
		if (res.status === 404) {
			throw new HttpError(400, `There is no V8 ${version} build to make a snapshot with.`);
		}
		if (!res.ok) {
			throw new Error(`Downloading V8 ${version} failed: ${res.status}.`);
		}
		const archive = path.join(work, name);
		const file = await fs.open(archive, 'w');
		await pipeline(res.body, file.createWriteStream(), { signal });

		const unpacked = path.join(work, 'release');
		await fs.mkdir(unpacked);
		await run('tar', ['-xjf', archive, '-C', unpacked], { timeout: DOWNLOAD_TIMEOUT_MS });
		if (!existsSync(path.join(unpacked, 'libs'))) {
			throw new Error(`The V8 ${version} archive has no libs directory.`);
		}
		await fs.rm(releaseDir, { recursive: true, force: true });
		await fs.mkdir(path.dirname(releaseDir), { recursive: true });
		await fs.rename(unpacked, releaseDir);
		return libs;
	} finally {
		await fs.rm(work, { recursive: true, force: true });
	}
}

/** Runs `mksnapshot` for each architecture and renders the header. */
async function generate(version, script) {
	const libs = await v8Libs(version);
	const deadline = Date.now() + GEN_TIMEOUT_MS;
	const tooLong = `Generating the snapshot took longer than ${GEN_TIMEOUT_MS / 1000} seconds.`;
	const work = await fs.mkdtemp(path.join(os.tmpdir(), 'gen-'));
	try {
		const startup = path.join(work, 'startup.js');
		await fs.writeFile(startup, `this._startSnapshot = global => { ${script} };`);

		const blobs = {};
		for (const [arch] of ARCHITECTURES) {
			const mksnapshot = path.join(libs, arch, 'mksnapshot');
			if (!existsSync(mksnapshot)) {
				continue;
			}
			const blob = path.join(work, `${arch}.bin`);
			const args = [`--startup_blob=${blob}`, startup];
			// Builds that ship `embedded.S` need the embedded builtins
			// regenerated with the snapshot. They are written to the request's
			// own directory, not over the shipped file.
			if (existsSync(path.join(libs, arch, 'embedded.S'))) {
				args.unshift(
					'--turbo_instruction_scheduling',
					`--embedded_src=${path.join(work, `${arch}-embedded.S`)}`,
					'--embedded_variant=Default',
					'--no-native-code-counters'
				);
			}

			const timeout = deadline - Date.now();
			if (timeout <= 0) {
				throw new HttpError(422, tooLong);
			}
			await fs.chmod(mksnapshot, 0o755);
			try {
				await run(mksnapshot, args, {
					timeout,
					killSignal: 'SIGKILL',
					maxBuffer: 16 * 1024 * 1024
				});
			} catch (err) {
				throw new HttpError(422, err.killed ? tooLong : `Failed to generate snapshot: ${err.message}`);
			}
			if (existsSync(blob)) {
				blobs[arch] = await fs.readFile(blob);
			}
		}
		return renderHeader(blobs);
	} finally {
		await fs.rm(work, { recursive: true, force: true });
	}
}

/** Reads a JSON body of at most `BODY_LIMIT` bytes. */
async function readJson(req) {
	if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
		throw new HttpError(400, 'Invalid content type');
	}
	if (Number(req.headers['content-length']) > BODY_LIMIT) {
		throw new HttpError(413, 'Request too large');
	}
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > BODY_LIMIT) {
			throw new HttpError(413, 'Request too large');
		}
		chunks.push(chunk);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString('utf8'));
	} catch {
		throw new HttpError(400, 'Invalid JSON');
	}
}

async function handleGen(req, res) {
	const { v8, script } = (await readJson(req)) ?? {};
	if (typeof v8 !== 'string' || typeof script !== 'string' || !script) {
		throw new HttpError(400, 'Invalid JSON');
	}
	if (!VERSION.test(v8)) {
		throw new HttpError(400, 'Invalid V8 version');
	}

	if (busy) {
		send(res, 202, 'Already processing, check back in a few');
		return;
	}
	busy = true;
	const started = Date.now();
	try {
		send(res, 200, await generate(v8, script));
		console.log(`200 V8 ${v8}, ${script.length} characters, ${Date.now() - started} ms`);
	} finally {
		busy = false;
	}
}

function send(res, status, body) {
	res.writeHead(status, {
		'content-type': 'text/plain; charset=utf-8',
		'content-length': Buffer.byteLength(body)
	});
	res.end(body);
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://localhost');
	try {
		if (url.pathname === '/gen' && req.method === 'POST') {
			await handleGen(req, res);
		} else if (STATIC[url.pathname] && (req.method === 'GET' || req.method === 'HEAD')) {
			const [file, type] = STATIC[url.pathname];
			const body = await fs.readFile(new URL(`../static/${file}`, import.meta.url));
			res.writeHead(200, { 'content-type': type, 'content-length': body.length });
			res.end(req.method === 'HEAD' ? undefined : body);
		} else {
			send(res, 404, 'Not found');
		}
	} catch (err) {
		const status = err instanceof HttpError ? err.status : 500;
		console.log(`${status} ${req.method} ${url.pathname}: ${err.message}`);
		if (!res.headersSent) {
			// A refused body isn't read to the end, so close the connection
			// rather than leave the client sending into it.
			if (status === 413) {
				res.setHeader('connection', 'close');
			}
			send(res, status, err.message);
		}
	}
});

// The SDK waits up to five minutes for an answer.
server.requestTimeout = 6 * 60_000;

await fs.mkdir(DATA_DIR, { recursive: true });
server.listen(PORT, '0.0.0.0', () => {
	console.log(`Listening on port ${PORT}`);
});

// Node ignores stop signals when it is PID 1 in a container, so a stop would
// wait out Docker's grace period. Nothing here needs a clean shutdown.
for (const signal of ['SIGTERM', 'SIGINT']) {
	process.on(signal, () => process.exit(0));
}
