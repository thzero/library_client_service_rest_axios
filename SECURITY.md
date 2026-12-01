# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.19.x | Yes |
| Older | No |

Only the latest minor release receives security fixes. Upgrade before reporting.

## Reporting a vulnerability

Do not open a public issue for a security problem.

Report it privately through [GitHub security advisories](https://github.com/thzero/library_client_service_rest_axios/security/advisories/new). Include:

- the version of `@thzero/library_client_service_rest_axios` affected
- a description of the problem and its impact
- steps or code to reproduce it

You should get an acknowledgment within 7 days. Once a fix is released the advisory is published with credit to the reporter, unless you ask otherwise.

## Deployment notes

- Every request resolves under the backend's configured `baseUrl` (`allowAbsoluteUrls: false`), even if a caller asks otherwise, so the token and API key cannot be sent to another host. Use an `https` `baseUrl`.
- Requests time out after 30 seconds unless the backend config sets `timeout`.
- Url replacements are encoded, and a missing one throws.
- The `Authorization` and API key headers are redacted from serialized request errors.
