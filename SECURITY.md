# Security Policy

## Supported versions

Security fixes are applied to the latest commit on the default branch.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security problems.

Email the maintainers (or use GitHub’s private vulnerability reporting if enabled on this repository) with:

- A description of the issue and its impact
- Steps to reproduce, or a proof of concept if available
- Affected commit / release if known

You should receive an acknowledgement within a few days. Please give us a reasonable window to investigate and ship a fix before any public disclosure.

## Scope notes

This app is a browser-only PWA: S3 credentials are encrypted with the user’s password (PBKDF2 + AES-GCM) and stored in IndexedDB on that device. There is no application backend. Issues that require physical access to an unlocked browser session, or misuse of a user’s own bucket keys, are generally out of scope unless they bypass the encryption or isolation the app intends to provide.
