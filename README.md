# V8Snapshots.h Generator Site

This site generates a `V8Snapshots.h` file so that macOS and Windows machines can build the Titanium
SDK. Generating the snapshot header requires a Linux machine, because V8's `mksnapshot` is a Linux
binary.

Production: https://v8-snapshot.titaniumsdk.com/

Every SDK release has that hostname built in (`android/titanium/libv8-services.js`), so it has to
stay exactly as it is.

## API

`POST /gen` with `Content-Type: application/json` and a body of
`{ "v8": "<V8 version>", "script": "<rolled-up ti.main.js>" }`. The answer is:

- **200** with the header.
- **202** when another request is being handled. Post again in a few seconds; the SDK does.
- **400** for a body that isn't that shape, a version that isn't four dot-separated numbers, or a
  version with no V8 build.
- **413** for a body over 2 MiB.
- **422** when `mksnapshot` fails on the script, or runs for more than 60 seconds.

## Dev

No dependencies.

	npm start
	npm test

Open [http://localhost:3000](http://localhost:3000) to see it. Generating needs Linux on x86-64, so
on a Mac `/gen` only answers its errors. `test/smoke.js` checks a running server end to end:

	node test/smoke.js http://localhost:3000

## Deploy

It runs on titaniumsdk.com's droplet under Coolify, as the application **v8-snapshot** in the
**TiDev** project, on a Docker network of its own, with 1 CPU and 512 MB, and no swap. A request peaks at about 110 MB. A script that tries to use
more gets `mksnapshot` killed by the limit, and the server answers 422 and carries on.

`.github/workflows/container.yml` builds the image, runs the smoke test against it, pushes it to
`ghcr.io/tidev/v8-snapshot-www` and has Coolify deploy it, on every push to `main`. Nothing builds on
the server. The workflow needs the `COOLIFY_DEPLOY_TOKEN` secret: a Coolify API token with read and
deploy. It is the same token titaniumsdk.com deploys with, and its access in Coolify lists both
applications. A token without the v8-snapshot application in its access gets a 404 from the deploy
call.

To roll back, set the application's image tag in Coolify to an earlier commit's SHA and deploy.
Put it back to `latest` afterwards, or later pushes won't reach it.
