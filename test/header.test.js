import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHeader } from '../app/header.js';

test('renders one block per architecture, in the SDK order', () => {
	const header = renderHeader({
		arm64: Buffer.from([4]),
		x86: Buffer.from([1, 2, 255])
	});
	assert.equal(
		header,
		`#include <v8.h>
#ifdef __i386__
#ifndef V8_SNAPSHOT_H
#define V8_SNAPSHOT_H
static const unsigned char snapshot_data[] = {
1,2,255
};
static const int snapshot_size = sizeof(snapshot_data);
static v8::StartupData snapshot = { (const char*) snapshot_data, snapshot_size };
#endif
#endif
#ifdef __aarch64__
#ifndef V8_SNAPSHOT_H
#define V8_SNAPSHOT_H
static const unsigned char snapshot_data[] = {
4
};
static const int snapshot_size = sizeof(snapshot_data);
static v8::StartupData snapshot = { (const char*) snapshot_data, snapshot_size };
#endif
#endif
`
	);
});

test('renders a placeholder when there are no blobs', () => {
	assert.equal(renderHeader({}), '// GENERATED AT BUILD TIME\n');
	assert.equal(renderHeader({ x86: Buffer.alloc(0) }), '// GENERATED AT BUILD TIME\n');
});
