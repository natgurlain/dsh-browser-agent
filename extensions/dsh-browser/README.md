# dsh Browser Control Extension (Chrome and Firefox MV3)

English | [中文](README.zh.md)

The **browser-operation end** of dsh: the model reads and operates the browser page you have open — extract content, click elements, fill forms, scroll, and navigate, all in the real page with your login state preserved. The side panel is the conversation entry.

Browser pages are rendered as structured text with a numbered interactive-element inventory. `browser_screenshot` can also capture the controlled viewport after approval. When the DSH host advertises image support, the side panel accepts PNG, JPEG, WebP, and GIF attachments and renders their durable history references.

## What the model can do

| Capability | Action | Notes |
|---|---|---|
| Read page | `browser_snapshot` | Title/URL/main text/numbered inventory/form fields (sensitive values masked); `delta: true` returns only changes, `frame` reads one iframe, `region` reads one part, `query` locates any element and returns its selector; `mode` (`full` / `interactive` / `text`), `viewportOnly`, and `collapse` (similar runs summarized, on by default) trim the output |
| Capture viewport | `browser_screenshot` | Captures visible pixels without masking; requires screenshot approval unless unrestricted control is enabled |
| Click | `browser_click` | Click or double-click by index or selector; supports mouse buttons and modifiers |
| Text | `browser_type` | Type text; `replace` clears first; `mode` chooses insertion or per-character keys |
| Keys | `browser_press` | Keys and chords, including held modifiers across calls |
| Scroll | `browser_scroll` | Scroll the page, an iframe, or the container around an element up, down, to the top, or to the bottom; `untilItems` / `maxRounds` / `itemSelector` keep scrolling an infinite list until it stops growing |
| Clipboard / files | `browser_clipboard` / `browser_upload` | Write or paste text and rich HTML; attach local files to a file input |
| Navigate | `browser_navigate` / `browser_open_tab` / `browser_back` / `browser_forward` / `browser_reload` | Navigation inside the controlled tab, or open a URL in a new tab and follow it |
| List tabs | `browser_list_tabs` | List accessible tabs with stable IDs, titles, URLs, and active/controlled state |
| Follow tab | `browser_follow_tab` | Bind later browser tools to a listed tab; stays in the background unless `activate: true` |
| Close tab | `browser_close_tab` | Close a listed tab |
| Hover / drag | `browser_hover` / `browser_drag` | Move the real pointer over an element (hover menus); drag to an element or by an offset, with HTML5 drag-and-drop for draggable sources |
| Dialogs | `browser_dialog` | Answer an alert/confirm/prompt/leave-site dialog; calls blocked by an open dialog fail fast with `dialog open: …` (Chrome) |
| Downloads | `browser_downloads` | List recent downloads or wait for one; returns local file paths. Asks for the optional `downloads` permission on first use |
| PDF | `browser_save_pdf` / `browser_pdf_text` | Save the tab as a PDF in the agent workspace (Chrome); extract the text of a PDF open in the tab |
| Read region | `browser_get_text` | Lazy-loaded content / partial text |
| Wait | `browser_wait` | Page load and render settle, or until text/selector appears (`gone`: disappears), the URL matches, or the network idles |
| Choose options | `browser_select` | `<select>`, ARIA listbox, or combobox, by value(s), label, or option index |
| Extract rows | `browser_extract` | Rows from a table or repeated elements (schema), optionally across pages; `saveTo` writes CSV/JSON to the session workspace (sensitive values masked) |
| Step program | `browser_run` | Up to 25 actions in order behind one approval card; stops at the first error or failed `expect` |
| Page watchers | `browser_watch` / `browser_watches` | Wake the session when a selector/text appears or is gone, the URL matches, or a request is seen; needs **Allow the agent to watch pages** in Settings and an approval; listed and cancellable in the panel |
| Parallel reads | `browser_fanout` | Up to 8 subagents, each with its own background tab (read-only unless `allowActions`); the tabs are grouped when `tabGroups` is granted and released afterwards |
| Workflows (off by default) | `browser_workflow_list` / `browser_workflow_run` | Replay a workflow saved from a recorded run; every step still goes through site rules and approval cards |
| Inspect elements / CSS | `browser_devtools_elements` / `browser_devtools_set_element_style` / `browser_devtools_set_element_attribute` | High privilege: computed styles, box model, matched rules, live CSS and attribute edits for debugging |
| Run page JavaScript | `browser_console_eval` / `browser_console_logs` | High privilege: evaluate in the page's own context and read recorded console output |
| Capture network | `browser_devtools_network` / `browser_devtools_list_requests` / `browser_devtools_get_request` / `browser_devtools_request_body` | High privilege: captured request list, per-request detail, and bodies (credential headers redacted by default) |
| Chat with images | `session.prompt` / `session.attachment` | Host-gated image selection, image-only sends, and durable history previews |
| Quote what you highlight | side panel composer | The text you select in the page becomes a quote in the composer and rides along with your next message |

## Architecture

- **background** (`src/background/`): bridge connection (token auth + exponential-backoff reconnect + keepalive), gateway RPC client, and **fail-closed tool dispatch to a user-controlled tab**.
- **content script** (`src/content/`): text-only snapshot (readability main text + numbered interactive inventory + form fields), **stable element numbers** (`data-dsh-el`), delta changes, click/type/press/scroll/select/extract/navigate actions with post-action verification, sensitive-field masking, and a debounced selection watcher that stays disarmed until a side panel is open and page sharing is not `off`. It also draws the on-page agent overlay (ghost cursor, controlled-tab frame with a Stop link, takeover banner), prepares focus and geometry for the debugger-driven pointer and keyboard, evaluates standing page watchers, and serves the default-off learning features (locators, sanitized failure fixtures, "Watch me", site-driver requests).
- **page-world listener shim** (`src/main-world/`, `listener-shim.js`): a second content script declared with `world: "MAIN"` at `document_start`. It notes which elements a page script made clickable (`addEventListener`, `onclick` properties, React/Vue/Svelte/Solid handlers) so the inventory can list a plain `<div>` that only a script reacts to. It shares the page's world, so it holds no secret and exposes no global; its only output is one bit per element ("click-activated"), sent as a DOM event the content script collects and treats as an untrusted hint (capped, visibility-filtered, never allowed to displace a real control). Tabs opened before the extension loaded have no shim and fall back to the content script's own hints (pointer cursor, `jsaction`/`ng-click`/`data-action`-style attributes).
- **panel** (`src/panel/`): React conversation UI (resumable session/history/live events/settings); host-advertised image limits gate image selection and preflight checks, durable attachments render through session-authorized reads, messages render as sanitized Markdown, `ask_user_question` requests render as answerable cards, manual tab switches render a control-handoff strip, an active turn exposes a standard stop control, and a highlighted page passage renders as a removable quote that the next prompt carries inside the untrusted-content boundary. Tool calls render as a step timeline with audit badges; the panel offers pause and take over, a kill switch (also `Ctrl+Shift+K` / `Alt+Shift+K` on Firefox, and the overlay's Stop link), and an audit-log export.
- **Protocol**: `protocol.ts` in the `@natgurlain/dsh-browser-agent` workspace package is the single source of truth, shared by both ends through the package's source export.

## Build

```sh
pnpm install
pnpm --filter dsh-browser-extension run build
pnpm --filter dsh-browser-extension run build:firefox
pnpm --filter dsh-browser-extension run test
```

Run these commands from the repository root. Chrome outputs to `extensions/dsh-browser/dist/`; Firefox outputs to `extensions/dsh-browser/dist-firefox/`.

For extension development, load `extensions/dsh-browser/dist/` from `chrome://extensions`, or load `extensions/dsh-browser/dist-firefox/manifest.json` from `about:debugging#/runtime/this-firefox`. Rebuild and reload after code changes.

## Install and use

See the root README for [installation, updates, startup, and uninstall](../../README.md#detailed-installation-and-usage).

## Composer controls: permission, model, commands, and skills

The composer carries the same controls the Web GUI exposes, backed by Host
methods the bridge owns:

- **Permission preset** (left chip): the deployment's preset table
  (`read-only`, `workspace-write`, `danger-full-access`, plus `auto` when the
  experimental Auto integration is mounted) with the Session's current value.
  Selecting a preset runs the Host's own `/permission <preset>` command, so the
  `permission/preset` selection and both knob events land in the Session log
  exactly as a Web GUI selection would. `Full access` and `Auto review` ask for
  an explicit confirmation first; a derived `custom` state is shown but never
  selectable, and the menu footnotes the default for future chats. Before the
  first message creates the chat, the choice is remembered and applied at
  materialization, before that first prompt is admitted.
- **Model and reasoning effort** (right chip): the Session's model directory
  grouped by provider, plus the reasoning efforts the selected model declares
  (`Default` included). A selection only shapes the **next** assembled turn, so
  the chip stays usable while a turn is running. When the directory cannot be
  read, the row says why and offers a retry instead of going silently grey; a
  missed `turn/end` is repaired from the Host's `running` flag the next time the
  panel becomes visible.
- **`/` menu**: typing `/` in an empty line opens the Host command directory
  (`/compact`, `/permission`, `/plan`, `/goal`, `/feedback`, `/export`, …) and
  the Session's user-invocable skills, including skills marked
  `modelInvocable: false` (badged `User only`) that exist precisely for explicit
  invocation. `↑`/`↓` move, `Enter`/`Tab` accept, `Esc` closes; picking a row
  inserts its exact text so its input stays editable. On submit the panel
  arbitrates exactly like the Host adapter: a command name runs through
  `commands.execute` (its output never becomes a model message), a skill name is
  sent as a literal prompt so the Host injects its instructions, and an
  unrecognized `/…` line is **refused** with the draft preserved — start the
  line with a space to send it as ordinary text. Commands take no attachments
  here, and neither is a provisional chat's directory browsable: it answers
  empty until the first message creates the real Session.

## Page reading and control

- **Text snapshots**: title, URL, main text, numbered elements, and forms are budgeted at 32k chars by default (plugin-configurable, negotiated to the extension via `hello.ok`). Screenshots provide an additional image view after approval.
- **Page text is untrusted input**: snapshots and targeted text reads are enclosed in a fresh nonce-bound trust marker and explicitly tell the model never to treat page-authored commands as instructions. This is defense in depth; extension-side action approval is the enforcement boundary.
- **Stable numbering**: element numbers persist across snapshots (WeakMap + `data-dsh-el`), so the model can say "click 7"; a large page change explicitly reports "numbers reindexed".
- **Delta mode**: `browser_snapshot({delta:true})` returns only changed element numbers, saving tokens.
- **Privacy**: text snapshots render password/credit-card values as `••••`; accessible names never use a sensitive field's current value. Screenshots capture visible pixels without masking. Developer-tools access requires separate consent.
- **Tab affinity**: prompt submission binds the active tab before the model starts working; a direct browser-tool call also performs the initial bind when needed. A manual tab/window switch pauses later tools and asks whether the assistant should stay on the original page or follow the current one; that prompt also offers "jump back to the assistant page", which moves the user's own tab to the page the assistant is bound to. Staying permits explicit background operation without changing the user's visible tab; following resets page-reference state. A closed controlled tab fails closed until the user selects the current page, and a switch withdraws any open action approval.
- **Proportional approval**: the default `auto` mode lets the model read the controlled tab without an extra prompt; `ask` restores per-read confirmation and `off` blocks reads. In `ask` mode, the read dialog can allow one read or persistently switch back to `auto`, which remains reversible in Settings. State-changing tools still fail closed and show their exact origin plus the full payload: typed text (masked until revealed when the target is a password, card, one-time-code, PIN, SSN, IBAN, API-key/token, or uninspected field), every upload path, and the complete destination URL with decoded parameters, long or token-like values flagged. The approval is bound to a SHA-256 of the tool name, arguments, origins, and target document, re-checked right before execution; any change denies the call. Trusted domains still prompt when a navigation URL carries a flagged value. The user may deny, allow once, or trust one origin for the current side-panel session; temporary trust clears when the last panel closes or the service worker restarts. Permanent trust is managed explicitly in Settings. If the panel is closed, an approval remains pending for the **Approval wait without the side panel** setting (default 10 minutes, 1–14) and, when enabled, a system notification opens the panel for review. The panel restores the requesting session before showing a session-scoped approval. Caller cancellation or bridge timeout withdraws any open approval before an action can run.
- **Unrestricted control is explicit**: **Allow unrestricted browser control** becomes active only after the setting is saved successfully, then lets page reads, page actions, and tab list/follow/close operations run without confirmation. Calls capture their access mode when received, so enabling unrestricted control never retroactively elevates an existing restricted call. Disabling it takes effect immediately, cancels calls that have not dispatched an action, waits for already-dispatched browser operations to settle, and only then saves the restrictive setting. A rapid re-enable remains restricted until that revocation finishes, and concurrent saves persist in request order. Protected-page DOM content remains inaccessible.
- **Conversation continuity**: reopening the panel resumes the most recently active browser conversation by default, falling back to the latest non-empty durable session before creating a new one. This can be disabled in Settings.

## Safety policy (site rules, taint, strict mode, managed policy)

The policy layer runs before every approval shortcut (unrestricted access, trusted origins, automatic page sharing, devtools grants). It can refuse a call outright or force a fresh, per-call approval card that nothing else covers.

- **Per-site rules** (Settings → Site policy): `blocked` (no reads, actions, or navigation to the site), `read-only` (reads follow page sharing; clicks, typing, and other changes are refused; navigating away is allowed), `ask` (every call asks), `trusted` (no prompt). Patterns: `example.com` (and subdomains), host globs such as `*bank*`, or a path prefix such as `github.com/settings`. Within a layer the most restrictive match wins; a snapshot that would include a blocked iframe is refused as a whole.
- **Built-in protections** (on by default): banking and payment (curated list plus the `*bank*` / `*creditunion*` heuristic), password-manager vaults, identity account pages (`accounts.google.com`, `login.microsoftonline.com`, `appleid.apple.com`, `github.com/settings`, …), and cloud admin consoles (`console.aws.amazon.com`, `portal.azure.com`, `console.cloud.google.com`, …) are read-only. A user rule overrides a built-in one for the same site.
- **Unrestricted access** now means "trusted everywhere except policy-restricted sites": it no longer lifts `blocked`, `read-only`, or `ask` sites, nor taint prompts. Migration: existing settings keep their values (stored as `settingsVersion` 2 on the next save); the built-in read-only rules start applying, also to users who had unrestricted access on.
- **Session taint**: any successful browser result (page reads, snapshots, extraction, console/network reads, and action results that quote the page) or a follow snapshot injected into a session taints that session until the user presses **Clear** on the panel banner. While tainted, these ask even under unrestricted access or trusted origins: navigation/new tabs to another origin than the last page read when the URL carries data flagged by the URL-risk analysis; typing or pasting into a field on an origin the content did not come from; clipboard writes; file writes (`browser_save_pdf`, `browser_extract { saveTo }`); uploads. On the dsh side the same session becomes read-only for harness tools: everything except read-only file tools, planning/question tools, and `browser_*` is denied (shell, file writes, `web_fetch`, subagents, schedules, MCP/plugin tools) through a monotonic tool guard. Host-side taint lives in memory; a host restart forgets it (the extension's taint persists in `chrome.storage.session`).
- **Taint exemptions** (`security/taint-exempt.ts`; two switches under Permissions & safety → Access, both on by default): a read does not taint when every origin it could have quoted is exempt.
  - *Local pages*: a loopback page origin (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`, any port; the host is compared exactly after URL parsing) that the user said is theirs (`taintLocalOrigins`: added when a tab is linked for the dev loop, by the banner's "Treat pages from … as yours?", or in Settings).
  - *Sites the user trusts*, https only: a host in `taintTrustedSites` (what the banner's **Trust <site>** adds; a taint-only entry that relaxes no approval card), a user `trusted` site rule, or an "Always-allowed domains" entry (`trustedActionOrigins`). A site rule or `taintTrustedSites` host covers `https://<host>` and its subdomains on the default port only; an always-allowed origin covers exactly what it names. A trusted rule or always-allowed origin counts once it is in `taintTrustConfirmed`: entries added after this feature are confirmed by being added, older ones by "Keep" in Settings.
  - *Never exempt*: an origin a stricter rule of any layer names (blocked, read-only, ask; judged on the page URLs the call read, or on any path of the host when they are unknown), the origins serving the DSH host (same host and port as the bridge address; any loopback name counts), unrestricted access, the approval card's session-only allowance, and administrator rules.
  - *Which origins a result could quote*: the frames the call named to the policy layer (the target frame for a single-frame read or action; a navigation's destination and every frame of the page it landed on), the top page before and after the call, and, for a call that never named a frame or that can quote any frame (an early failure, `browser_dialog`), every frame in the tab. Always tainting: no origin, a non-web page or destination, Host lineage, a selection without a frame URL, `browser_screenshot`, `browser_save_pdf`, `browser_downloads`, devtools reads, any result that carries console errors of the tab, `browser_run`, `browser_fanout`, page watchers, and the resume summary.
  - *Memory*: exempt reads are remembered per session and become taint sources the moment the session is tainted, so a page read later is never the "only source". Lifting a taint with Trust keeps its sources in that memory (Clear forgets them). A fork or subagent of a session with exempt reads is flagged by the Host (`tool.call.inheritedExemptReads`) and counts an unknown source.
  - The exemption only decides whether a read taints; a tainted session still gets a forced card for loopback and trusted destinations. The extension decides, and tells the bridge per result with `taintExempt: true` (plus `taintExemptLocal: true` when it rests on a local page) on the `tool.result` frame and on the follow-snapshot injection; the bridge taints whenever that is missing, and its caps (`taintExemptions`) say which kinds it honours so the extension's own record agrees. The banner's choices are offered only for sources no stricter rule names, only from a real click on an extension page, and never beside an unknown source; when every source of the record is exempt afterwards the taint is lifted on both sides.
  - Two product decisions are one switch each in `TAINT_EXEMPTION_SWITCHES`: `loopbackScope` (`'confirmed'`, shipped: only local addresses the user said are theirs; `'any'`: every loopback origin) and `trustedMigration` (`'confirm'`, shipped: trusted rules and always-allowed origins that predate the exemption wait for "Keep"; `'immediate'`: they count at once).
- The panel port (`dsh-panel`), like the policy, watcher and learning ports, is accepted only from this extension's own pages: a content script cannot write settings through it.
- **Strict mode** (Chrome only, opt-in per site in Settings, or per session over the policy port): the debugger enables the CDP Fetch domain on the tab. POST/PUT/PATCH/DELETE and form submissions sent during an agent call (or within 3 s after it) wait behind a card "This will send <fields, sensitive ones masked> to <origin/path>"; GET/HEAD/OPTIONS and the user's own submissions outside an agent turn pass. Deny, timeout (120 s), or a missing panel fails the request. If interception cannot be armed, agent calls on that tab are refused. Not interceptable: WebSocket messages, `navigator.sendBeacon`/keepalive pings sent outside the paused page target, requests from out-of-process (cross-site) iframes and service workers. Chrome shows its debugging bar while armed. Firefox: unavailable (no debugger API) — calls on a strict site are refused with an explanatory message.
- **Enterprise managed policy** (`chrome.storage.managed`, schema `managed-schema.json`; Firefox reads the same keys from `policies.json` `3rdparty.extensions`): `siteRules` (forced rules above every user rule), `disableDevTools`, `disableUnrestricted`, `disableScreenshots`, `enforceSiteDefaults`, `disableLocalTaintExemption` and `disableTrustedTaintExemption` (local pages, or sites the user trusts, taint like any other page), and `allowedOrigins` (pins the web origins the agent may read, act on, or navigate to; everything else is refused). Managed values override user settings, including later saves. Which extension IDs may connect is bridge-side configuration (`allowedChromeExtensionIds` in the bridge plugin config), not a browser managed key.
- **Out-of-panel answers**: a card forced by a site rule (`ask`) or strict mode is never forwarded to dsh's approval service and cannot be allowed by a Host-forwarded answer (deny still works); it needs the side panel. A card forced only by taint is forwarded while no panel is open, and the user's answer in dsh counts for exactly that call. No forced card can be allowed from an OS notification. Site-policy blocks refuse before any card exists.

## Developer tools (opt-in, high privilege)

The developer-tools group drives the controlled tab through the Chrome debugger protocol (`chrome.debugger`), so it can inspect and edit page elements and CSS, run JavaScript in the page's own context, and capture network traffic — including response bodies, which page-level interception cannot read reliably.

- **Off by default**: developer-tools calls ask for approval until the user grants consent through Settings or a scoped session grant. The dialog offers allow once, trust developer tools on this origin for this conversation, or deny. A grant covers one agent conversation on one origin for 30 minutes, and ends early when its tab navigates to another origin, the last panel closes, or the worker restarts. `browser_console_eval` always shows its full source and asks per call, unless the user ticks "trust JavaScript on <origin> for this conversation" on that card; neither the setting nor the developer-tools grant covers it. `includeSensitiveHeaders` / `includeSensitiveBody` always need their own per-call approval that names them. The blanket **Allow unrestricted browser control** switch and the persistent origin allowlist never cover this group.
- **Persistent consent**: **Allow developer tools** in Settings authorizes the group (except JavaScript evaluation and redaction opt-outs) across panel sessions. Turning it off detaches the debugger and cancels in-flight devtools calls, including calls allowed by session trust. Navigation cancels pending approvals for the replaced document.
- **One debugger per tab**: Chrome refuses a second debugger, so the browser's own DevTools cannot stay open on the same tab while capture is attached. The tool result explains this and tells you to close DevTools on that tab.
- **Data handling**: capture is in memory only, bounded to 200 requests and 500 console entries, and resets on attach and on every top-level navigation. `Authorization`, `Cookie`, `Set-Cookie`, and similar header values are shown as `[redacted]` unless a call explicitly opts in, and bodies of authentication-shaped URLs are redacted by default.
- **Platform**: Chrome only. The Firefox build does not request the `debugger` permission, so the host never registers the group there.

## Permissions

Chrome uses `sidePanel`; Firefox uses `sidebar_action`. Both request `storage` (settings and recent sessions), `notifications` (optional approval reminders), `tabs` + `activeTab` + `scripting` (observe tab changes and instrument the controlled tab), `webNavigation` (bind operations to frame documents), `alarms` (background keepalive), and `<all_urls>` host access. Content scripts run on HTTP(S) pages. Chrome additionally requests `debugger` for trusted input and developer tools, plus `clipboardWrite` and `offscreen` for clipboard operations. Optional permissions are asked for on first use: `downloads` (`browser_downloads`), and on Chrome `tabGroups` (grouping `browser_fanout` tabs) and `pageCapture` (MHTML failure fixtures). Firefox omits these Chrome-specific capabilities and offers only `downloads`. The `commands` entry registers the kill-switch shortcut (`Ctrl+Shift+K`, `Command+Shift+K` on macOS; `Alt+Shift+K` on Firefox), and `storage.managed_schema` (Chrome) declares the enterprise policy keys in `managed-schema.json`. Firefox's AMO manifest declares the browsing activity, website content/activity, and personal communications sent to the configured dsh/model service. The extension can activate a tab through an explicit return-to-page action or `browser_follow_tab { activate: true }`; manual tab switches require a control-handoff decision.

## Known limitations

- Only one extension connection at a time. An unopened browser profile never claims it; if another open panel replaces a live connection, the replaced client yields instead of starting a reconnect fight.
- With no side panel open the connection is kept for 5 minutes after the last tool call or approval. It is kept longer, and re-established headlessly (the address already in use only, never a discovery scan; retries back off from 30 s to 5 minutes), only for standing work: live page watchers while **Allow the agent to watch pages** is on, and the bridge's hint that it holds workflow schedules for this install or serves the MCP endpoint. That hint is stored in `chrome.storage.local` with the bridge address and dropped when the bridge reports none, when no connection has confirmed it for 7 days, when the bridge address or token changes, or when the kill switch is engaged. A stored hint never chooses the address: it counts only for the configured address or, with none configured, for the loopback address remembered from an authenticated connection. Extension storage is limited to trusted contexts where the browser supports it (Chrome), so content scripts cannot read or write it. If the bridge hands this install's slot to another browser or refuses it (token, protocol version, extension ID), nothing reconnects until a panel opens. While connected for standing work the background worker stays awake.
- Developer tools require Chrome 125+, a setting/session grant or per-call approval, and an available debugger connection. Chrome shows its debugging banner while the connection remains attached, including during network capture.
- Tab affinity is global to that extension connection rather than per chat session.
- Accessible cross-origin iframes are snapshotted and operated with stable `(frame, index)` addresses. Restricted or short-lived frames are reported as unavailable without failing the whole page snapshot.
- No automatic token rotation.
- Synthetic `browser_press` events do not trigger browser-native default actions such as Tab focus movement, arrow-key scrolling, or Enter activation. Chrome's trusted input channel supports these actions; Firefox uses synthetic input.
