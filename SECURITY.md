# Security

## Desktop access

The helper runs as the current macOS user. Accessibility allows it to inspect
and operate controls. Screen Recording allows window capture and system audio
capture. Grant both to the intended signed helper in macOS. The installer does
not edit TCC, SIP, Gatekeeper, approval settings, skill files or ChatGPT.

Native Sky is opt-in. The desktop broker checks grants with `doctor` and
`prompt: false`. Each native listener checks its own grants before announcing
readiness. The installer validates the candidate signature and compares it
with the existing helper's designated requirement when upgrading.

## Local endpoints

The broker uses Unix sockets in a user-owned `0700` directory. The `0600`
native sockets are separate for each Codex home. Native clients must match
the current user, the peer audit token and an OpenAI-signed `node_repl` with
an OpenAI-signed `codex` parent. The older `backend.sock` relay serves stdio
MCP over a private Unix socket and does not provide the native peer checks.
A process with access to the user's files and desktop privileges is trusted
by that legacy route. No TCP listener is installed.

Native tool approvals run in the bundled Sky JavaScript service. The helper
checks the target path, bundle, process and current window before an action.
A disconnected client or matching turn-end notification releases the session
and removes its temporary files. Images and WAV files have mode `0600` in a
private temporary directory. A forced process kill can leave temporary files
behind. Audio captures system output across apps. The recorder registers no
microphone or video output. Host audio and model controls still apply.

## Application and website policies

The native service reads organization requirements and local configuration
from a signed Codex app-server for the corresponding Codex home. Both access
maps must allow the bundle. This release caches the result for 15 minutes.
The local application risk rules target Sky 26.1216.1002597. Listed terminals,
the host itself and authentication services are forbidden. Password managers
and apps advertising the HTTP URL scheme receive elevated risk. The host
handles approval persistence. The existing backend allowlist also applies.

When using web content, the native helper requests a ChatGPT session from
the signed app-server in memory. It sends the HTTP(S) address from the
selected window to `https://chatgpt.com/backend-api/aura/site_status`. The
request includes the scheme, host, port if present, and path. Paths can
contain sensitive information. The helper removes usernames, passwords,
query strings and fragments. It does not read credential files directly,
send link targets or browsing history, follow redirects, or persist the token.
The helper requires a successful response with `feature_status.agent` set to
the Boolean `true`. An unavailable or malformed decision blocks the page.
Discovery does not request site status.

The helper checks the visible AX web areas again before input. A new or
removed area requires a fresh capture. Only a recognized browser can supply
a page address through its window document. Embedded web areas in other
apps must provide their own addresses, since a native document may have a
remote storage URL. An unidentified browser page is blocked.

Detection depends on the bounded Accessibility tree. Custom rendering or
content outside the traversal budget can prevent detection. For strict app
restrictions use the backend allowlist, including for direct tools.
Direct MCP and the legacy adapter have distinct permission paths and
do not implement the native site check.
The local allowlist defaults to `allowAll`. Use `allowlistOnly` and list
permitted bundle IDs in `~/.config/claudex-computer-use/allowlist.json` to
restrict it.

## Integrity and reporting

The native route uses the installed Sky client after checking a recognized
Mac client digest. The legacy loader accepts only wrapper hashes listed in
`resources/wrappers.json` and preserves a local backup. No OpenAI binaries
or credentials are included in this repository.

Please report vulnerabilities privately through GitHub's security advisory
feature. Keep screenshots, accessibility trees, tokens, private URLs and
other user data out of public issues.
