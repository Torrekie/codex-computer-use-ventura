# Security

## Trust model

The native backend runs as the current macOS user and receives Accessibility
and Screen Recording permission from macOS. Those permissions are powerful:
the process can inspect visible UI, capture windows, and inject input into apps
allowed by its policy.

This project does not bypass TCC, SIP, Gatekeeper, or Codex confirmations. The
user must grant macOS permissions to the locally built helper. Codex's Computer
Use confirmation policy remains the agent-facing safety boundary.

The adapter communicates with one child process over private stdio. It does not
open a listening TCP or Unix socket. Screenshots are written mode `0600` under
the user's temporary directory and pruned to a bounded set.

## Wrapper integrity

The installer only replaces a locally installed Computer Use wrapper when its
SHA-256 is listed in `resources/wrappers.json`. It saves the original bytes next
to that wrapper and refuses unknown revisions. The restore path likewise
refuses unknown current files or unknown backups.

The public repository contains no OpenAI wrapper, plugin assets, native
binaries, credentials, or signed artifacts.

## App policy

The backend supports an allowlist at
`~/.config/claudex-computer-use/allowlist.json`. Its upstream default is
`allowAll`; users who need a stricter boundary should select `allowlistOnly`
and explicitly list permitted bundle identifiers.

## Reporting

Please report vulnerabilities privately through GitHub's security-advisory
feature for this repository. Do not include screenshots, accessibility trees,
credentials, or other private user data in a public issue.
