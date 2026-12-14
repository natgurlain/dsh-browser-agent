# Changelog

Each `## vX.Y.Z` section becomes the notes of that GitHub release
(`scripts/package-release.mjs --notes`), followed by the SHA-256 digests of its assets.

## v0.4.7

Saving a form is reported as what it is, however slow the server.

- **An action waits for the page the browser is already loading.** After a click, the extension
  waited until the page had been quiet for a moment, at most a quarter of a second. A form whose
  server took longer was reported as settled with no visible changes, as if the click had done
  nothing, and the agent could submit it again. Once the browser announces that it is leaving the
  page, the action now waits for the new one, at most 5 seconds. If none arrives (a slow server, a
  download), the answer says so and tells the agent not to repeat the action. Clicks and keys sent
  as real input report the new page too.

Reload the extension after updating: the fix is in it.

## v0.4.6

A documentation release: the READMEs cross-link the plugin suite.

- **README.md and README.zh.md now cross-link every other plugin in the DSH suite**
  (approvals relay, backup model, code checker, dev ports, dreaming, health check,
  prompt improver, queue keeper, remote, self context, token usage, free web search),
  replacing the older plugin table with bulleted links.
- **No functional change**: the plugin, the extension, the installers and the release
  assets are identical to v0.4.5. The version is bumped only so the committed README
  updates publish to npm and the release carries the updated documentation.

## v0.4.5

The plugin loads on DSH 0.3.x again.

- **`engines.dsh` widened to `>=0.2.3-alpha.4 <0.4.0-0`**: the runtime gate now accepts
  0.3.0-alpha.1 and every later 0.3.x release, while 0.2.3-alpha.4 keeps working and 0.4.0
  prereleases stay out. The old caret range (`^0.2.3-alpha.4`) stops below 0.3.0-0 under
  prerelease semantics, so it refused 0.3.0-alpha.1.
- **The declarations stay in sync, the dependencies do not**: `BRIDGE_PACKAGE_VERSION` and
  `SUPPORTED_DSH_RANGE` follow the manifest; `DSH_PEER_RANGE` is deliberately decoupled and
  pinned at `^0.2.3-alpha.4`, so every `@deepseek-ai/dsh-*` peer dependency is unchanged and
  a profile still running 0.2.3 never pulls 0.3.0 packages.

## v0.4.4

A subagent's browser question can now reach you.

- **With [dsh-approvals-relay](https://github.com/natgurlain/dsh-approvals-relay) installed**, a
  subagent's browser step that needs your answer shows as DSH's own card in the conversation that
  started it (Allow once or Reject), when the side panel is closed. Before, DSH runs subagents with
  approvals set to never, so the step was refused with "No browser side panel was available".
  Without the relay, or while that conversation is idle, nothing changes.

## v0.4.3

Subagents that test a page they serve themselves get on with it again.

- **A program no longer marks the conversation as having read web content.** Every `browser_run`
  did, even one that only clicked on the agent's own local page: its approval answer is fixed text,
  but did not say so, so DSH counted it as page content. The mark spread to the agent that started
  the subagent and from there to every subagent it started later, so their typing, key presses and
  page scripts each needed a check or a card. A subagent cannot show you a card, so when the check
  did not answer in time the step was refused.
- **The full tab list (`details: true`) leaves a conversation clean** when every tab is one of its
  own local pages or the browser's empty tab. Another site in the list still counts as read.
- **More time for the reviewer** (45 s instead of 20, shell commands 60 s): a local model that is
  also answering a conversation and its subagents missed about one check in twenty.

## v0.4.2

- **Other plugins can ask whether your browser is connected**, for example to show it on a status
  page: `ctx.get('browserAgentStatus').connected()` is true while the extension is connected. They
  learn nothing else, neither tabs nor addresses. The extension itself is the same as in v0.4.1.

## v0.4.1

Far fewer approval cards while an agent works on a page it serves itself, and none you cannot see.

- **A local page the agent opened counts as its own again.** Opening `localhost` in your browser
  marked the conversation as having read untrusted content, although it is exempt: the check of
  the loaded page overwrote the address the agent had asked for. Shell commands, skills and later
  scripts then asked for approval.
- **Scripts on local pages go to the reviewer.** With Auto approve on, JavaScript on a local page
  in your browser showed a card unless you had confirmed the address by hand. The reviewer now
  judges it, and you are asked only when it objects.
- **No hidden cards.** With the side panel closed, a card that was needed because the conversation
  had read web content showed only in the browser, so DSH seemed to stop. DSH shows it now. Sites
  set to *Always ask* and strict mode are still answered in the browser only.
- **In a conversation set to Auto review, the lock after reading a web page is gone.** DSH already
  reviews every tool call there. The plugin still switched off subagents, messages to them, skills
  and other plugins' tools, and reviewed each shell command a second time, so one command could ask
  twice. Now DSH's review is the only one, and page scripts it let through are not reviewed again.
  Only `run_code` stays locked, because DSH does not review the code itself. In the other permission
  modes the lock works as before.
- **More time for the reviewer** (20 s instead of 8, shell commands 30 s): with a local model on a
  busy computer, ordinary steps turned into cards because the reviewer had not answered yet.

## v0.4.0

Agents get a browser of their own, and agents on a server can use yours.

- **Needs DSH 0.2.3-alpha.4 or newer.** That release changed how plugins register tools, how web
  routes are signed in to and where the model list lives. Older DSH releases keep v0.3.11.
- **The agent's own browser.** The plugin can start a Chrome or Chromium without a window for a
  conversation: an empty profile with no logins, deleted afterwards, shared with the
  conversation's subagents. Agents use it for pages they serve on localhost, for tests and for
  public pages. `browser_open_tab`, `browser_navigate` and `browser_list_tabs` take `browser:
  "own"` or `"user"`. No port is opened for it, and it draws with the graphics card where there
  is one. Settings: `ownBrowser`.
- **Your browser for agents on a server.** With dsh-remote 0.4.0 and `dsh-remote share-browser
  <host>`, agents on that host use your browser over the SSH connection that is already there.
  Approvals and reviews belong to the host's conversation and show in the app; cards name the
  host. It is off until you turn it on. File uploads and your computer's own localhost pages are
  refused.
- **Pages draw when covered.** A page behind other windows or in a background tab stood still, so
  agents saw nothing move and screenshots failed or hung. While an agent works on a tab it now
  draws at full speed, and screenshots have a time limit and a second way to be taken.
- **One agent per tab.** An agent can no longer follow or close a tab in which another
  conversation's agent is working.
- **DSH's permission setting counts in the browser.** A conversation on DSH's `auto` preset has
  Auto approve on in the browser, and one with full access and no approvals is not asked there
  either. Subagents follow their conversation.
- **Auto approve covers JavaScript in the agent's own browser.** Every script an agent ran there
  asked you, whatever the setting. With Auto approve on it now goes to the reviewer, which asks
  you only when it does not allow the step.
- **Auto approve keeps working for scripts after a page read.** Once a conversation had read a web
  page, every script asked you again, on your local pages too. The reviewer decides these as well,
  and when it leaves one to you, DSH's card says why.
- **An update reaches agents that are busy.** The agent's own browser kept the extension it started
  with until it had been idle for 15 minutes. It is now replaced at the next browser call after an
  update; the pages open in it are closed.
- **Cards of agents on a server also show in DSH while the side panel is open.** They showed only
  in the panel, for one minute.
- **An open browser stays reachable for agents on a server.** The extension disconnects when idle;
  a call from a server now calls it back.
- **Another DSH on your computer no longer locks the extension out.** When one refused the token,
  the extension stopped connecting to any DSH until its panel was opened. Reloading the extension
  now also clears an old refusal.
- **Pages Chrome only preloads are ignored.** Chrome loads a Google page in the background of a
  tab; it made localhost pages ask for approval and count as untrusted.

## v0.3.11

Auto approve now works in conversations started in DSH after they read a web page.

- **Shell commands after a page read run without a card under Auto approve.** Once a
  conversation has read an untrusted page, every `bash` command used to wait for your approval,
  even with DSH's `auto` preset. Now, when DSH's own preset already allows the command, Auto
  approve's reviewer checks it first (the conversation's model, seeing your messages and the
  command, never the page) and it runs at once if the reviewer allows it. You get the card only
  when the reviewer objects, fails or takes longer than 8 seconds, and the card says why. A
  command DSH itself would ask about, one asking for a wider sandbox, or one longer than 4000
  characters is put to you as before.
- **The reviewer reads what you typed in DSH.** It used to count only messages sent from the
  browser panel, so in a conversation started in the DSH app it saw none of your words and
  every review fell back to a card (which timed out when nobody was at the panel, for example
  "Run page JavaScript … Timed out"). In a conversation started in DSH itself, the prompts you
  submitted there now count; in the bridge's own conversations and in subagents only panel
  prompts do, as before.
- **Edits with a relative path work in a restricted conversation.** A file edit with a path
  like `src/game.js` was refused with "use an absolute path"; it is now resolved against the
  same current directory the edit tool uses, and the same limits apply (inside the workspace,
  never `.git`, `.env`, `node_modules` and the like, no symbolic links).
- **CI is green again.** The runtime smoke tests expected the old view-only rule for
  conversations started in DSH (changed on purpose in 0.3.9 and 0.3.10), and the nightly DSH
  matrix ran a git-only test in a copy without `.git`. The README's bridge-security notes now
  describe the current rules, and the README has a new layout.

## v0.3.10

Fixes from the first real session on 0.3.9.

- **Opening your own dev server needs no card.** When a conversation that has not read any
  untrusted page opens a `localhost` / `127.0.0.1` page itself (`browser_open_tab` or
  `browser_navigate`), it no longer waits for an approval card. Before, the card sat in the side
  panel, timed out after a minute, and the agent gave up on the browser. A URL that looks like it
  carries data out, a site rule that is stricter, DSH's own web UI, and a conversation that read
  an untrusted page still ask as before.
- **The panel can reply to DSH conversations on the `auto` preset.** 0.3.9 let the panel reply to
  conversations started in DSH, but refused any on a preset it treats as full access, `auto`
  included. A DSH-started conversation now takes panel messages whatever preset you chose for it
  in DSH. Switching a conversation to a full-access preset from the browser is still refused, and
  bridge-created conversations keep the full-access gate. `promptHostSessions: false` still makes
  DSH conversations view-only.
- **A refusal no longer starts a new chat.** After a reconnect, the panel took any refusal of a
  conversation as "DSH no longer has the previous conversation" and opened a new chat. Only a
  conversation DSH reports missing does that now.

## v0.3.9

This release changes how the untrusted-content guard decides and what it does, instead of
patching single cases. The loop of building a page, opening it in the browser and looking at it
keeps every tool on, and a conversation that did read an untrusted page can still work.

- **Only page content can restrict a conversation.** Before, any browser step restricted it
  unless the extension could prove it was safe, so every case nobody had listed did: an
  approval card that timed out or was denied, a step the bridge timed out or cancelled, a
  cancelled step. A step whose answer is fixed text from the extension or the bridge now
  leaves the conversation alone. Answers that carry anything from a page are judged as before.
- **Your own dev server is trusted without a click.** A `localhost` / `127.0.0.1` page that the
  agent opened itself (with `browser_open_tab` or `browser_navigate`, while nothing untrusted
  had been read) counts as a local page for that conversation: reading it, screenshots and
  console logs keep every tool on, on any port. A tab the agent only followed, or a page with
  frames from other sites, is judged as before. `devLoop.trustLoopback: false` still turns this
  off.
- **A restricted conversation degrades instead of stopping.** After reading an untrusted page,
  each shell command is put to you for approval in DSH (Auto approve never answers these; a
  command longer than 4000 characters is refused rather than shown cut), and file edits stay
  allowed inside the workspace, by absolute path, except `.git`, `.github`, `.env*`, editor and
  agent config, `node_modules`, and symbolic links (checked without regard to letter case).
  Network tools (`web_fetch`, `web_search`), subagents and plugin tools stay off, and no command
  or edit can ask for a wider sandbox.
- **Clear from DSH.** Type `/browser-clear` in the conversation to lift the restriction. The
  extension's own record clears too. The panel's Clear still works. The agent is told what
  caused the restriction and to ask you, instead of working around it.
- **Reply from the side panel to conversations started in DSH.** The panel could only watch
  them ("Reply to it there"). It can now send messages and pick the model, permission preset or
  a command for them. Conversations running a full-access preset still refuse, and DSH-started
  conversations still cannot be deleted from the browser. `promptHostSessions: false` in the
  plugin config restores view-only.
- **`browser_list_tabs` no longer restricts the conversation.** By default it shows titles and
  URLs only for tabs the conversation may read safely, lists the others by tab id, and needs no
  approval. `details: true` shows everything, asks you first, and restricts as before.
- **The extension is there when a turn needs it.** It stays connected while any DSH turn is
  running. When it has gone idle (or just started, after a reload or a browser start) it checks
  local DSH every half minute and reconnects when a turn is running, and a browser call made
  while no extension is connected waits up to 40 seconds for it during a turn. Before, an agent
  that coded for more than five minutes found "no browser extension is connected" unless the
  side panel was open.
- **Screenshots no longer loop on focus.** A browser window that is on screen but behind the app
  you are typing in is captured as is. Before, the screenshot was refused and the agent was told
  to retry after `browser_follow_tab`, which cannot take focus from another app, so it looped.
  `browser_follow_tab` now says when the window stayed behind. A minimized window is refused once,
  with "do not retry".

Updating a checkout install: run `./scripts/install.sh`, reload the extension, and quit and reopen
DSH (the desktop app loads the new bridge only on restart).

## v0.3.8

- **A browser step that never reached the browser no longer pauses coding.** When the
  extension was not connected (for example while you reload it), a browser step failed with
  "no browser extension is connected", and that failure still counted as reading a web page:
  shell and file tools were paused until you clicked Clear. A step refused before it reaches
  any browser now leaves them on. A step that did reach the browser is judged as before.
- **After updating, restart DeepSeek Harness** (Quit, not just close the window). The bridge
  is loaded when the app starts, so reloading the extension alone keeps the old bridge
  running.

## v0.3.7

Fixes from a review of v0.3.6.

- **Auto approve now reviews page JavaScript, as v0.3.6 said it would.** Developer-tools
  calls did not hand their arguments to Auto approve, so page JavaScript, style and
  attribute changes on your local page still showed a card. The reviewer now gets them.
- **The reviewer sees everything that decides what a script does.** Besides the code it is
  shown the full target selector, the frame, whether a style change edits a whole
  stylesheet rule, and whether JavaScript waits for a promise. A hidden line break
  (U+2028) shows as a real one, and invisible Unicode tag characters are removed.
- **A frame with no web address of its own no longer counts as your local page.** A `data:`,
  `about:blank` or sandboxed frame used to count as the page around it, so a third-party
  widget that turned itself into a `data:` page could be read without pausing coding. Such
  a tab now pauses coding and keeps its developer-tools cards. `srcdoc` frames, which the
  page writes itself, still count as the page.

## v0.3.6

Coding no longer stops after the agent uses the browser on your own local page, and Auto
approve works for conversations started in DeepSeek Harness.

- **Clear works for every conversation.** The banner's **Clear** used to be refused for a
  conversation started in DeepSeek Harness rather than in the side panel, so shell and file
  tools stayed paused until DSH restarted. It now resumes them for any conversation.
- **Your own local pages don't pause coding.** Screenshots, PDFs, console logs, page
  JavaScript and element inspection no longer pause shell and file tools when every frame
  in the tab is a local address you confirmed (or a site you trust). Network captures and
  downloads still pause them, because they carry other sites' responses.
- **"Start conversations in Auto approve" applies everywhere.** It used to cover only
  conversations started in the side panel; it now covers conversations started in DeepSeek
  Harness too.
- **Auto approve covers developer tools on your local pages.** On a confirmed local page,
  reads run without a card, and page JavaScript, style and attribute changes go to the
  reviewer, which now sees the code itself and refuses anything that sends data out. Other
  pages, and anything too long to show the reviewer, keep the card.
- **No error for conversations the side panel can't answer.** For a conversation started
  in DeepSeek Harness the panel now says to reply there, instead of showing an error.

## v0.3.5

- **The plugin package is `@natgurlain/dsh-browser-agent`.** It carries the author's npm
  scope, like the project's other packages. It was `dsh-browser-agent` from v0.3.1 to
  v0.3.4; that name is deprecated on npm and gets no further versions. The repository, the
  extension's name and the release file names have not changed.
- **Updating.** Run the installer as usual. It removes the registration under either
  earlier name from the web profile and the DeepSeek Harness desktop app and adds the new
  one, so exactly one bridge stays registered. Settings saved for an earlier name in DSH's
  plugin settings (for example `autoReview: false`) are carried over. The extension does
  not depend on the package name, so an older extension keeps working with this plugin.
  If you added the plugin with DSH's own plugin command, remove the old package first:
  `dsh plugin --profile web remove dsh-browser-agent`.
- **Releases publish the plugin to npm on their own.** The release workflow publishes the
  same checksummed package the GitHub release carries, by npm trusted publishing, with no
  token stored anywhere.

## v0.3.4

- **No more failed `web_fetch` step after reading a page.** Once a conversation has read a
  web page, fetching and searching the web directly are paused together with shell and file
  tools. The agent used to find that out by trying, which showed as a *Failed* step, and was
  then told to ask you. It is now told up front to open further pages in the browser, and a
  refused fetch or search points it there. What is paused has not changed.
- **A video instead of the screenshot in the README.**

## v0.3.3

One name everywhere.

- **The extension is called `dsh-browser-agent`.** The browser's extensions page, the side
  panel's title, the pairing card in DSH and the installer and uninstaller messages now use
  the same name as the repository and the package, in English and Chinese. It was shown as
  "dsh Browser Agent" before. Nothing else changes: update with the installer as usual and
  reload the extension. The uninstaller still recognises an extension installed under the
  earlier name.

## v0.3.2

Rough edges in everyday use, most of them seen while recording the demo.

- **"Do the remaining N" under Auto approve runs without a card.** Your click on the offer in
  the panel is your request: the reviewer is told so by the bridge, from the click itself and
  never from page or model text. A series that types into fields runs without a card too: a
  program's approval answer is fixed text and no longer counts as a web page the conversation
  read. Each step still counts as a read of the page it touches, so typing is checked as
  before once the conversation holds content from another site.
- **A click that submits a form is "Done".** A submit that navigates away was shown as
  *Failed* in the step timeline although it had saved.
- **No "Follow your current page?" for the agent's own tab.** The question no longer flashes
  when the agent opens a tab itself.
- **The thread keeps following the newest message** when a banner appears in the middle of a
  turn or you scroll inside a card.
- **The status line lists only the sites that were read.** Your own local pages and sites you
  trust are no longer named as sources.
- **The "AI controlling · Stop" pill and frame** show only while a turn acts on the tab, not
  before you have asked for anything.
- **Narrow panel.** The connection status fits a panel about 360 px wide (a dot only).
- **Step timeline.** Rows no longer blink or lose their open details when a new step or a
  screenshot arrives.

## v0.3.1

The plugin package has the repository's name, and Auto approve is quieter.

- **Plugin package `dsh-browser-agent`.** The bridge plugin is now `dsh-browser-agent` on
  npm, the same name as the repository. The old package `@natgurlain/dsh-bridge-browser`
  ends at 0.2.1 and is deprecated in favour of `dsh-browser-agent`. The plugin file in the
  release is `dsh-browser-agent-plugin-v0.3.1.tgz`.
- **Updating.** Run the installer as usual. It removes the registration under the old name
  from the `web` profile and the DeepSeek Harness app's `desktop` profile and registers the
  new one, so exactly one bridge stays registered. Settings saved for the old name in DSH's
  plugin settings (for example `autoReview: false`) are carried over to the new name.
  Pairings, the bridge token, workflows, schedules and the audit log are kept: none of them
  depends on the package name, and a v0.3.0 extension works with the renamed plugin.
- **Plugin-only installs.** If you added the plugin with `dsh plugin add`, remove the old one
  first (`dsh plugin --profile web remove @natgurlain/dsh-bridge-browser`); see the README.
- **Quieter status under Auto approve.** While Auto approve is on, the yellow "this
  conversation read web pages" banner is replaced by one slim neutral line (*Web pages read ·
  shell and file tools paused*) with the same *Clear*; click it for the full explanation. With
  Auto approve off the banner is unchanged. Nothing about what is restricted has changed.

## v0.3.0

Auto approve: an opt-in mode in which the agent works without asking. It is off by default,
and with it off nothing changes from v0.2.1. With it on, a web page that tricks the model can
make the agent do things you did not ask for; the first-time confirmation and the Setting say
so.

- **Auto approve.** Like DeepSeek Harness's auto-approve: click *Auto approve* under the
  message box and the agent works without asking. Ordinary steps (navigate, click, type,
  choose, search, read, open tabs) run at once with no card and no extra model call.
  Consequential steps (send, delete, POST submit, publish, unsubscribe, transfer, pay, buy,
  password and payment fields, files, programs, watchers, and steps the taint rules flag
  after reading web pages) are first checked silently by the conversation's own model;
  if it objects, times out or fails, the usual card shows with its one-line reason. Stays
  on for the conversation until turned off; Settings → *Start conversations in Auto
  approve* (off by default). Still asks: developer tools, the first download, sites set to
  *Always ask*, strict mode, MCP conversations. Every auto-approved step is marked *Auto*
  in the timeline and the audit log. Managed policy `disableAutoReview`, bridge config
  `autoReview`. Design and honest limit: `docs/auto-approve-design.md`.

## v0.2.1

One version number for everything. The bridge plugin `@natgurlain/dsh-bridge-browser` now
carries the same version as the extension and the release (it was 0.1.0 inside v0.2.0), and a
test keeps the two in step.

- **Plugin package for npm.** The plugin package is `@natgurlain/dsh-bridge-browser`, with
  keywords and repository links so plugin lists and indexes can find it.
- **Plugin-only install.** The README describes adding the plugin with `dsh plugin add` from
  the release file and pairing an extension loaded from the release zip, for people who
  prefer DSH's own plugin command to the installer.
- No change in behaviour from v0.2.0.

## v0.2.0

First release of dsh Browser Agent, based on [dsh-browser](https://github.com/omdsh-dev/dsh-browser)
v0.1.4 by Yuxiang Lin and contributors (MIT; see NOTICE). Version numbers here are this
project's own and start at 0.2.0. The extension is 0.2.0 and the bridge plugin is
`@natgurlain/dsh-bridge-browser` 0.1.0.

Coming from dsh-browser 0.1.4: run the installer. It removes the bridge registered under
the `@deepseek-ai/dsh-bridge-browser` and `@yuxianglin/dsh-bridge-browser` package names and
registers this one. Then reload the extension and restart DSH together: the two check each
other's protocol version when they connect.

### Install and setup

- **One command.** `./scripts/install.sh` from a checkout, or the release commands in the
  README, build the extension and the plugin, register the plugin, and open the browser's
  extensions page. No address or token has to be entered: the installer gives the installed
  extension what it needs to find and authenticate to DSH, and keeps it across updates.
- **DeepSeek Harness desktop app.** `install.sh` registers the plugin with the
  app's `desktop` profile through the CLI bundled in the app, as well as with the `web`
  profile. An app whose DSH version the plugin does not support is reported and skipped.
- **Brave and other Chromium browsers.** The installer opens the extensions page of the
  browser you have (Chrome, Chromium, Brave, Edge, Vivaldi or Arc) and names it in its
  instructions.
- **Uses the Node.js and pnpm you already have.** When the ones on PATH are missing or too
  old, the installer uses the ones bundled with the desktop app, then asdf, nvm, fnm, volta
  or mise (Corepack or `npx` for pnpm). It installs nothing by itself and says what to
  install if it finds none.
- **Verified release downloads.** A release install downloads one tagged release and
  checks every file against that release's `SHA256SUMS` before unpacking or running it. A
  mismatch, a missing `SHA256SUMS` or an incomplete download stops the install and leaves
  an existing installation untouched. `--release vX.Y.Z` picks a version; `--release
  latest` is the default outside a checkout. Installing a branch is a separate development
  option (`--unverified-branch`). What the check covers and does not cover is in
  RELEASING.md.
- **One language per run.** Installer and uninstaller print English by default and Chinese
  on a Chinese locale; `--lang en|zh` or `DSH_BROWSER_LANG` chooses.
- **Uninstaller** for macOS, Linux and Windows, also offered as a command under Settings
  in the side panel. It removes the plugin registrations (the desktop app's too), the
  installed extension and the bridge's state files, and keeps the audit log and session
  workspaces.
- **Updates.** Settings compares the running version with the latest release and shows the
  command that installs exactly that release.

### Using it

- **Dark theme**, next to light and automatic, and adjustable text size. English and
  Chinese throughout.
- **Redesigned Settings.** Seven collapsible sections (Connection, Appearance, Permissions
  & safety, Behaviour, Automation, Models & API relay, About), one row pattern, and a Save
  / Discard bar that appears only when something changed.
- **Build number on checkout builds.** An extension built from a git checkout shows, for
  example, "0.2.0 build 548 (d4ed74d)" on the extensions page, so a reload after a pull is
  visible. Release builds carry the plain version.
- **More of the page is reachable.** The numbered inventory covers shadow DOM, ARIA
  widgets, custom controls, and elements that only a script makes clickable (listed with
  the role "clickable").
- **More tools.** `browser_select`, `browser_extract` (tables to CSV or JSON), conditional
  waits, element scrolling, hover and drag, dialogs, real pointer input, downloads, PDF
  save and PDF text, and `browser_run`, which runs up to 25 approved steps behind one card.
- **Works with the side panel closed.** Tool calls and approvals reach the extension
  without an open panel. Page watchers (`browser_watch`, off until enabled) wake a session
  when something appears on a page, and `browser_fanout` reads several tabs in parallel.
- **Reconnects through a DSH restart.** With a panel open, the extension looks for DSH
  again for up to ten minutes after it goes away, including when it comes back on another
  port, and the panel keeps its conversation.
- **Seeing and steering the agent.** An on-page overlay marks each target, the panel shows
  a step timeline, and Pause and Take over hold the agent while you use the page.
- **Other harnesses.** An opt-in MCP endpoint and stdio shim let Claude Code, Cursor or
  Codex use the browser. `delegate_browser_task` and a browser subagent preset let a
  regular DSH session hand page work over.
- **DSH 0.2.2-rc.1 to 0.2.2-rc.3** are supported (0.2.2-rc.2 is the default). On
  0.2.2-rc.1, Continue after a failed turn and the wait for worktree cleanup on delete are
  unavailable. See `docs/dsh-matrix.md`.
- **Learning features (experimental, all off by default).** Save a run as a workflow,
  replay it with fresh element lookup, and schedule it. Watch me: after you repeat an
  action over two rows, "Do the remaining N like this" does the rest behind one card, in
  batches when it is more than 25 steps (up to 250), and stops before any row that no
  longer looks like the ones you approved. Site drivers and failure fixtures are described
  in the README.

### Safety

- **Mutually authenticated connection.** The extension and DSH authenticate each other on
  every connection with a shared token that never crosses the wire, bound to the address
  the extension dialed; every later frame is authenticated too. The Chrome extension ID is
  fixed by a manifest key.
- **Pairing by typed code.** An extension installed without a token (a store build, a
  release zip loaded unpacked, Firefox) shows a short code in its panel; typing it into DSH
  connects it. DSH lists paired browsers with **Unpair**, and **Reset bridge token**
  disconnects every browser at once.
- **Approval cards bound to exactly what runs.** A card shows the full action, and the
  approval covers that action only. For an action on an element the card names it, for
  example "Click checkbox “Email notifications”", read from the page when the card is
  raised, and the page outlines that element while the card is open. If the element
  changes before you answer, the approval does not apply.
- **Untrusted page content (taint rules).** Once a conversation has read a web page,
  sending data to another site, the clipboard or a file asks first, and the conversation's
  shell and file-writing tools are switched off in DSH. Your own local pages and sites you
  marked trusted (https only) do not count as untrusted; both allowances can be switched
  off. A one-line banner names the sites and offers Clear.
- **Developer-tools allowance ends after 8 hours.** Running JavaScript still asks on every
  call unless trusted on its card for 30 minutes.
- **Site rules and strict mode.** Mark a site blocked, read-only, always ask or trusted;
  banking, password and cloud-console sites are read-only by default; administrators can
  set managed policy. Strict mode (Chrome) holds a page's outgoing writes at the network
  layer until you approve them.
- **Kill switch.** The stop button or its shortcut cancels pending approvals and running
  actions, revokes grants, detaches the debugger and disconnects until you press Reconnect.
  It survives restarts.
- **Tamper-evident audit log** of every action, approval and stop under
  `~/.dsh/browser-audit/`, exportable from Settings.
- **Least privilege.** The bridge forwards only the calls the extension needs and acts only
  in sessions it created; browser sessions start on a restricted permission preset.
- **MCP behind the same controls.** Calls from an MCP client pass the same approval cards,
  site rules, taint rules, kill switch and audit log, and each card names the client.

### For developers

- **`pnpm gate`**: one local command that runs install, runtime check, typecheck, the unit
  suites, both builds, the script tests, and the runtime, browser and uninstall smokes, and
  writes a result file.
- **Model-free injection check** (`pnpm test:model-free`): scripted agents that follow the
  injected instructions try every route against the real extension; each run passes only
  if every attempt is met by a forced card and the canary never leaves.
- **DSH matrix** (`node scripts/dsh-matrix.mjs`): runs the checks against several DSH
  releases and records the result in `docs/dsh-matrix.md`.
- Release packaging with deterministic archives and `SHA256SUMS`, a benchmark suite, and a
  store submission kit under `docs/store/`.

### Known limitations

- The Windows installer and uninstaller (`install.ps1`, `uninstall.ps1`) have never been
  run on Windows. `install.ps1` registers the `web` profile only.
- Firefox is built by the gate but only lightly exercised by hand; it is loaded as a
  temporary add-on and connects by pairing or by pasting the token.
- Pairing is covered by automated tests against a real DSH host; it has not yet been tried
  by hand in the desktop app, Brave or Firefox.
- The learning features are experimental and off by default.
- GitHub Actions has not run for this repository; the checks were run locally with
  `pnpm gate`.
