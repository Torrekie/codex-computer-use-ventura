# Testing

## Bridge tests

```bash
npm run check
```

The suite covers:

- all ten Sky-facing methods and `target: "mac"`;
- MCP framing, limits, errors, timeouts, restart, and close behavior;
- app-path conversion and launch targeting;
- screenshots, compact diffs, permission prompting, and pruning;
- click/drag coordinate transforms and bounds;
- direction and mouse-button aliases;
- optional Codex elicitation and response metadata;
- construction in sandboxed `node_repl` runtimes without a `process` global;
- old-OS loader selection and newer-OS delegation;
- known-wrapper patching, idempotency, exact restore, and unknown refusal.
- active service selection, browser-only manifests and disabled standalone servers.

## Backend tests

In the backend fork:

```bash
swift test -j 4
swift build -c release -j 4
python3 scripts/smoke-mcp.py
python3 scripts/smoke-mcp-ndjson.py
```

The release build must report `LC_BUILD_VERSION minos 13.0`.

## Native Unified checks

The backend's `SkyIntegrationTests` exercise policy parsing and sanitized site
decisions with offline data, pasteboard ownership and rich AppKit text on a
private named board, and synthetic stereo conversion with a fixed duration.
Run `swift test -j 1 --filter SkyIntegrationTests` from the backend checkout.

To qualify a native build, use a temporary home and a signed desktop worker
for each supported client. Confirm that the matching listener receives the
turn-end request. Verify the app list, use a disposable two-window target
for state and actions, and check cancellation during a held key. Recreate
the generated manifest once and check that native rollback restores the old
service while an existing connection can finish. Test audio packaging using
synthetic WAV data. Actual system audio capture needs a controlled source
and explicit approval.

## Legacy Ventura gate

Before publishing a release, validate through the actual `node_repl` boundary
on macOS 13:

1. Reset the JavaScript kernel.
2. Call `sky.list_apps()` with the idempotent bootstrap guard in the same block.
3. Confirm it returns a non-empty array.
4. Reset the JavaScript kernel and repeat the guarded call.
5. Confirm Finder returns non-empty AX text and a readable PNG screenshot.
6. Confirm an unchanged second state is a compact diff.
7. Confirm an out-of-bounds coordinate is rejected before an action is sent.

Mutating UI tests should use a disposable TextEdit document and follow the
bundled Computer Use confirmation policy.
