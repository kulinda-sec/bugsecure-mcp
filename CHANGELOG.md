# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, minor
versions may contain breaking changes. The 0.1.0 section below is the
hand-written entry for the first release; from 0.2.0 on, release sections
are generated from the commit history by [cocogitto](https://docs.cocogitto.io)
(`cog bump`), newest first, above the separator below, and this file is no
longer edited by hand.

- - -
## [v0.3.4](https://github.com/kulinda-sec/bugsecure-mcp/compare/4dc4925131635cb16e5b74cd8c8c746b4651e04b..v0.3.4) - 2026-12-30
#### Bug Fixes
- (**tools**) report a Critical on a disclosure programme as final, and never guess what is owed (#66) - ([4dc4925](https://github.com/kulinda-sec/bugsecure-mcp/commit/4dc4925131635cb16e5b74cd8c8c746b4651e04b)) - Baakey Dow, dependabot[bot]
#### Chores
- (**deps**) fold three Dependabot updates, and move semver and pnpm past advisories (#70) - ([b649d64](https://github.com/kulinda-sec/bugsecure-mcp/commit/b649d649c66eb7f174dd11b2d34a3c182eb8473a)) - Baakey Dow, dependabot[bot]

- - -

## [v0.3.3](https://github.com/kulinda-sec/bugsecure-mcp/compare/2d82829e6b0a85603d1d8f447d031d52c3ee1025..v0.3.3) - 2026-11-20
#### Bug Fixes
- (**untrusted**) close fence, slug, hidden-text and key-outage gaps found in review (#43) - ([2d82829](https://github.com/kulinda-sec/bugsecure-mcp/commit/2d82829e6b0a85603d1d8f447d031d52c3ee1025)) - Baakey Dow
#### Chores
- (**deps**) bump the development group across 1 directory with 7 updates (#45) - ([3cd5881](https://github.com/kulinda-sec/bugsecure-mcp/commit/3cd5881b1acb5ff5c2def17d40bf8927b95aa01e)) - dependabot[bot], dependabot[bot], Baakey Dow
- (**deps**) bump jose from 6.2.13 to 6.2.15 in the production group (#36) - ([41e4186](https://github.com/kulinda-sec/bugsecure-mcp/commit/41e4186841bcaa4dd32fef00c176688dc8359452)) - dependabot[bot], dependabot[bot], Baakey Dow
- (**docker**) bump distroless/nodejs24-debian13 from `b8cec4b` to `9fc11f6` (#39) - ([086deec](https://github.com/kulinda-sec/bugsecure-mcp/commit/086deec9302c9cf1ec3db36fa18a0b9647e60534)) - dependabot[bot], dependabot[bot], Baakey Dow
- (**docker**) bump node from 24.22.0-trixie-slim to 24.22.3-trixie-slim (#44) - ([9322aaa](https://github.com/kulinda-sec/bugsecure-mcp/commit/9322aaa407cdd7d194c4b3a318c2c0d76e7e5178)) - dependabot[bot], dependabot[bot], Baakey Dow

- - -

## [v0.3.2](https://github.com/kulinda-sec/bugsecure-mcp/compare/833b31c6237abea83bee4277bec6cfb139193176..v0.3.2) - 2026-11-04
#### Chores
- (**deps**) bump source-map-js from 1.2.1 to 1.2.2 (#33) - ([d2c0282](https://github.com/kulinda-sec/bugsecure-mcp/commit/d2c0282b56bd145522a7a3779bc172c47bf9a810)) - dependabot[bot], dependabot[bot]
- (**deps**) bump vite from 8.3.0 to 8.3.5 (#32) - ([0d28c45](https://github.com/kulinda-sec/bugsecure-mcp/commit/0d28c45ca84948b24f517d587eabdaad2993a4bb)) - dependabot[bot], dependabot[bot]
- (**deps**) bump the development group across 1 directory with 7 updates (#31) - ([1466cfe](https://github.com/kulinda-sec/bugsecure-mcp/commit/1466cfea7789f6c1a946a93d67c0623e1392f451)) - dependabot[bot], dependabot[bot]
- (**deps**) bump the production group across 1 directory with 4 updates (#30) - ([3105911](https://github.com/kulinda-sec/bugsecure-mcp/commit/31059119e52e3bd29f76105bc2bca0f1e4372aa1)) - dependabot[bot], dependabot[bot], Baakey Dow
- (**docker**) bump distroless/nodejs24-debian13 from `59c479c` to `b8cec4b` (#25) - ([b9ac73d](https://github.com/kulinda-sec/bugsecure-mcp/commit/b9ac73d648b2e5e4e5ff0e17760e8bc49508bf8d)) - dependabot[bot], dependabot[bot], Baakey Dow
- (**docker**) bump node from 24.21.0-trixie-slim to 24.22.0-trixie-slim (#29) - ([4cf3819](https://github.com/kulinda-sec/bugsecure-mcp/commit/4cf38190c5eaa38df33d7ad48ffef780436d6cd5)) - dependabot[bot], dependabot[bot], Baakey Dow
- (**release**) bump the patch version on chore commits (#34) - ([3a11379](https://github.com/kulinda-sec/bugsecure-mcp/commit/3a113798a42518234ab948a7dafc7c9559e3c3ad)) - Baakey Dow

- - -

## [v0.3.1](https://github.com/kulinda-sec/bugsecure-mcp/compare/fecf316047b26ffe016cb74d02b13ef6b8e45bab..v0.3.1) - 2026-10-18
#### Bug Fixes
- fail closed on report-side lookup errors (#20) - ([6bfb244](https://github.com/kulinda-sec/bugsecure-mcp/commit/6bfb244c2bc6698b7ab461f38b6629dea82d47d2)) - TORSOOEtehG, Bad Hack, baakeydow
#### Chores
- (**deps**) bump the development group across 1 directory with 8 updates (#23) - ([48df98f](https://github.com/kulinda-sec/bugsecure-mcp/commit/48df98f97a2ab20839a61546d0ed09c6fe9f9189)) - dependabot[bot], dependabot[bot]
- (**deps**) bump the production group across 1 directory with 3 updates (#22) - ([9741dc5](https://github.com/kulinda-sec/bugsecure-mcp/commit/9741dc555af32877435c358a27b225d542861fc3)) - dependabot[bot], dependabot[bot]
- (**docker**) bump node from `8ec5d75` to `173f125` (#19) - ([7c48c7a](https://github.com/kulinda-sec/bugsecure-mcp/commit/7c48c7a54a8db7646c9151529078ce7ccd1aeada)) - dependabot[bot], dependabot[bot]
- (**docker**) bump distroless/nodejs24-debian13 from `bb6b03d` to `59c479c` (#15) - ([ead8b17](https://github.com/kulinda-sec/bugsecure-mcp/commit/ead8b17e076552999ce1273ac2a992dbd7ae84f7)) - dependabot[bot], dependabot[bot]

- - -

## [v0.3.0](https://github.com/kulinda-sec/bugsecure-mcp/compare/01a31f0b5700cd96858e06998448920d6e168ef2..v0.3.0) - 2026-10-06
#### Features
- (**tools**) approve writes on the BugSecure review page (#11) - ([01a31f0](https://github.com/kulinda-sec/bugsecure-mcp/commit/01a31f0b5700cd96858e06998448920d6e168ef2)) - Baakey Dow
#### Bug Fixes
- keep a call's deadline past the deadline, and take the lock guard Windows refuses with EPERM (#13) - ([5062df8](https://github.com/kulinda-sec/bugsecure-mcp/commit/5062df8f84b0a20adc30c7c62e4d76b9fbf12d68)) - Baakey Dow
#### Chores
- (**deps**) bump the development group across 1 directory with 8 updates (#12) - ([29fc091](https://github.com/kulinda-sec/bugsecure-mcp/commit/29fc0915ee5a36ad79d97dfd8cc72db15f05b00c)) - dependabot[bot], dependabot[bot]
- (**deps**) bump @modelcontextprotocol/server from 2.0.0 to 2.2.0 (#8) - ([b66fab2](https://github.com/kulinda-sec/bugsecure-mcp/commit/b66fab2db0dc9048b9483681f5ab4fcf66b477fc)) - dependabot[bot], dependabot[bot]

- - -

## [v0.2.2](https://github.com/kulinda-sec/bugsecure-mcp/compare/fe6b22f0dde1955fbf6a4011c43bc006a49f9493..v0.2.2) - 2026-10-02
#### Bug Fixes
- (**tools**) the country is an ISO 3166-1 alpha-2 code, and the docs name the MCP Contributor badge (#7) - ([fe6b22f](https://github.com/kulinda-sec/bugsecure-mcp/commit/fe6b22f0dde1955fbf6a4011c43bc006a49f9493)) - Baakey Dow

- - -

## [v0.2.1](https://github.com/kulinda-sec/bugsecure-mcp/compare/ec90cabbf26290a80bd3296ee3c38f2bd25809f8..v0.2.1) - 2026-09-29
#### Bug Fixes
- (**tools**) refuse organisation report writes whose report cannot be read (#5) - ([ec90cab](https://github.com/kulinda-sec/bugsecure-mcp/commit/ec90cabbf26290a80bd3296ee3c38f2bd25809f8)) - Sipikat, mbaye, Baakey Dow

- - -

## [v0.2.0](https://github.com/kulinda-sec/bugsecure-mcp/compare/6facb944907e3a2f653d228d6ff6b89f6d0d6b54..v0.2.0) - 2026-09-26
#### Features
- (**tools**) idempotency keys on every write, one resend of a lost answer (#4) - ([6facb94](https://github.com/kulinda-sec/bugsecure-mcp/commit/6facb944907e3a2f653d228d6ff6b89f6d0d6b54)) - Baakey Dow

- - -


## [0.1.0] - 2026-09-25

### Added

- MCP server for BugSecure implementing MCP specification revision **2026-07-28**
  (also serves 2025-era clients), on the official TypeScript SDK v2.
- **Local mode** (stdio): `login` (OAuth 2.1 authorization code + PKCE S256 via a
  127.0.0.1 loopback redirect, `state` and RFC 9207 `iss` validation; the read
  scopes and `reports:write` by default, other write scopes opt-in), `logout` (RFC 7009 revocation), `whoami`; tokens in the OS keychain
  with a 0600-file fallback, refused when stored for a different API; refresh-token
  rotation, login and logout serialised across processes by a heartbeat file lock.
- **Hosted mode** (`serve --http`): stateless Streamable HTTP, OAuth 2.1 protected
  resource with RFC 9728 metadata (read scopes and `reports:write` advertised;
  other writes by `insufficient_scope` step-up naming granted plus missing scopes), local JWT
  validation (RFC 9068, maximum token age) against the authorization server's JWKS,
  RFC 8693 token exchange (no token passthrough), Host/Origin allowlists checked
  before any body is read, body-size limits, request deadlines, and per-user,
  per-client rate limiting of tool calls. Distroless container image.
- **User approval of every write** through MCP elicitation (form mode, multi
  round-trip requests), bound to the user, the exact arguments and ten minutes,
  single use; fail-closed for clients without elicitation.
- Tool framework: every tool listed (scopes checked per call), `--read-only`,
  required annotations, zod input/output schemas with `structuredContent` plus the
  same JSON as text, and third-party text fenced in `<untrusted-content-NONCE>`
  blocks with a per-response nonce; every other output string strictly shaped.
- Tools — programmes (`programs:read`): `search_programs` (also the private
  programmes you were invited to), `get_program` (optionally with its published
  disclosures, hall of fame and reward statistics), `get_program_terms` (a
  programme's or the platform's published terms, read-only), `search`,
  `get_leaderboard`, `get_researcher_profile`, `list_badges`, `verify_certificate`
  (returns the signed bytes — rebuilt with BugSecure's canonical JSON, as the API
  returns the document parsed — the detached JWS and the published public key
  that signed it), `get_taxonomy` (the vulnerability taxonomy grades are judged
  against).
- Tools — profile (`profile:read`): `get_my_profile` (optionally with report
  statistics and monthly activity), `list_notifications`, `list_my_certificates`
  (who graded, Critical review outcome, dispute window), `get_my_kyc_status`.
- Tools — researcher reports: `list_my_reports` (with the grade in brief and the
  deadline state), `get_report` (`reports:read`); `submit_report`,
  `add_report_comment`, `raise_appeal` (`reports:write`).
- Tools — your own account: `mark_notifications_read` (`notifications:write`);
  `update_my_profile` (`profile:write`: bio, website, country; never the avatar);
  `save_disclosure_draft` (`disclosures:write`: drafts the public disclosure of
  your own report and never publishes it — publication needs both parties'
  approval on the website; a published disclosure is refused). `get_report`
  returns the draft and its revision when `disclosures:write` is granted.
- Tools — triage, limited to organizations that enabled AI triage access:
  `list_my_organizations` (with each one's AI triage and AI grading consent),
  `list_org_programs` (drafts included), `list_org_reports`, `get_org_report`
  (with the grade in force and appeals), `get_org_report_stats` (with monthly
  payouts), `get_program_stats`, `check_duplicates`, `list_org_certificates`
  (what the organization owes, never settlement details) (`triage:read`);
  `update_report_status`, `add_triage_comment` (internal note unless
  `visibleToResearcher: true`), `assign_report` (to yourself only)
  (`triage:write`). Internal organization notes are never returned to the model.
- Tools — grading as the organization (`grade:write`, organizations that also
  enabled AI grading): `grade_report`, a binding grade that issues the payout
  certificate the organization owes; a Critical grade waits on BugSecure's review.
- **Organization-side safeguards.** Triage and grading writes refuse BugSecure
  staff accounts (roles read through `profile:read`, which those tools require),
  and a grade the API records as BugSecure's is reported as an error. Where one
  token reaches both sides, researcher tools act only on the user's own reports
  and organization tools never on them. Hosted step-up is never used for
  scopes only some accounts can hold, organization-side or researcher-only (the
  tool explains eligibility instead); the researcher-only writes are requested
  on first connection instead; `login` says
  which requested scopes were not granted and why.
- **Approval prompts** show what the ids refer to (programme, report title,
  researcher, the grade appealed), looked up read-only; prefix every value line
  so content cannot fake the dialog's own text; escape control, invisible and
  direction-changing characters and markup openers; state each value's size; and
  refuse payloads over 50,000 characters. Inputs refuse control characters.
  `submit_report` refuses an apparent replay (same title, programme and user
  within the approval lifetime).
- **Bounded, fenced output.** Report comments and status history are paged, long
  report fields are cut inside their fence with a marker (`fullText` for all),
  certificate and badge lists are paged; API error messages are fenced; unknown
  API refusals are relayed (fenced), not reported as internal errors; firewall
  refusals (`REQUEST_BLOCKED`), unaccepted terms (the researcher's own, or the
  organisation's, per `termsKind`), a staff account refused organization-side
  access (`PLATFORM_STAFF_SCOPE_REFUSED`), files still being checked and
  `scopeMatch: any` scope errors each get specific advice. Output schemas are
  published compactly (tools/list about 77 KB for 33 tools).
- **Hosted hardening.** A dedicated approval-sealing key
  (`BUGSECURE_MCP_APPROVAL_KEY`, required outside localhost); exact Origin
  matching (scheme, host and port); no loopback `Host` names by default in
  production; per-user and write-tool rate limits on top of per-client ones;
  a 1 MiB body limit matching the largest approvable write; token exchange
  refuses an empty scope and any broader-than-requested result, and treats
  `invalid_scope` as a dead token. Local mode treats `invalid_scope` on refresh
  as an ended session. Logs carry error names and codes only, never messages.
