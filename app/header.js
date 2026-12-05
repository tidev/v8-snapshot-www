/**
 * Renders `V8Snapshots.h` from the snapshot blobs, byte for byte as the EJS
 * template that used to do it did. The SDK `#include`s the result, so its
 * layout is part of the contract: one `#ifdef` block per architecture, in this
 * order, each defining `snapshot_data`, `snapshot_size` and `snapshot`.
 */

/** The directory names in V8's `libs/`, and the compiler macro for each. */
export const ARCHITECTURES = [
	['x86', 'i386'],
	['x86_64', 'x86_64'],
	['arm', 'arm'],
	['arm64', 'aarch64']
];

/**
 * @param {Record<string, Buffer>} blobs Snapshot blobs keyed by `libs/` directory name.
 * @returns {string} The header.
 */
export function renderHeader(blobs) {
	const present = ARCHITECTURES.filter(([dir]) => blobs[dir]?.length);
	if (!present.length) {
		return '// GENERATED AT BUILD TIME\n';
	}

	let out = '#include <v8.h>\n';
	for (const [dir, macro] of present) {
		out += `#ifdef __${macro}__
#ifndef V8_SNAPSHOT_H
#define V8_SNAPSHOT_H
static const unsigned char snapshot_data[] = {
${blobs[dir].join(',')}
};
static const int snapshot_size = sizeof(snapshot_data);
static v8::StartupData snapshot = { (const char*) snapshot_data, snapshot_size };
#endif
#endif
`;
	}
	return out;
}
