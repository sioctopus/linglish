# Architecture governance progress

## Baseline

Public main `b054e45`. Web, backend, extension and native conditions are documented in the [architecture map](README.md). Baseline verification ran 1,498 passing backend tests, 36 environment-dependent skips and 45 passing browser checks.

## Batch 1. Buffered HTTP request reads

Migrated all nine routes that buffered requests themselves to the existing request parser module. Retained body size limits, declared-length checks, status/error mappings, raw webhook bytes and per-route fallback semantics. Removed video body and transcript excerpts from logging. Added four parser and boundary checks. The independent review checked the bounded and compatibility paths and identified additional video preview logs, which were removed.

Integration fixtures now load the real parser. The full backend suite passed 1,502 tests with 36 skipped. No database or dependency changes were necessary.

Next candidate: JSON response transport, including preserving current route headers and error envelopes.

## Batch 2. HTTP JSON response transport

Migrated the five local JSON responders, main server, rate limiter and admin definition writer to one implementation. Header policy and payload envelopes remain explicit at the HTTP boundary. The two legacy route-matching conventions and media compression behavior were verified independently. Both test VM loaders now resolve the real writer.

The backend suite passed 1,505 tests with 36 skipped. All 45 browser checks passed. Next candidate: separate shared learning rules from frontend reader controllers and persisted browser state.

## Batch 3. Shared learning rules

Moved caption grouping, sentence analysis and the guided progress model to `app/shared/learning`. All three Git blobs match the previous revision. The backend no longer imports reader UI modules. Existing browser script URLs still serve the canonical sources through an exact allowlist. The progress model keeps its injected storage and clock, stable IDs and existing persisted format.

A real HTTP test verifies script bytes, cache headers, GET and HEAD, classic-script globals and Node exports. Browser tests assert that the compact reader loads segmentation and progress and that the desktop reader also loads analysis. The independent review confirmed the production route boundary and the key assessment behavior using local fixtures.

The backend suite passed 1,507 tests with 36 skipped. All 45 browser checks passed. The separately maintained native baseline passed 221 tests, TypeScript checking and lint. The next web slice is auth and session ownership. Both login pages independently resolve the same `next` route and maintain the same submission guard. First inventory their credential, guest, storage and return-path contracts before moving shared behavior.

## Batch 4. Web auth form ownership

Both auth layouts now use the same active form and submit lock, restored history behavior, next-destination parser, profile reader and account payload builder. Both send the existing visitor ID through the canonical visitor context. Rejected next destinations no longer set auth event destination or source. Unavailable visitor storage uses the existing anonymous-event policy.

Backend verification passed 1,512 tests with 36 environment-dependent skips. All 45 browser checks passed, including duplicate registration, existing-account recovery and return to the same starter lesson on both layouts. The session owner and credential read/write audit are the next auth slice.

## Batch 5. Browser visitor identity

Unified the remaining web generators under `js/visitor-context.js`. Removed the unloaded acquisition module, its conditional caller and tests, and a private first-lesson guest-session writer with no caller. Bumped the existing versioned asset references for first-lesson entry and mobile Today. Added a browser-wide owner check and extended mobile/desktop funnel tests to check both levels of the visitor field and campaign continuity. The fixture captures the anonymous landing beacon as well as fetch requests.

The backend suite passed 1,510 tests with 36 environment-dependent skips. The lower total reflects removal of three tests for the unloaded acquisition module and addition of one owner check. The browser suite passed all 45 checks. Next, verify the synchronous startup and async refresh callers of `AuthManager` before unifying access credential storage. The manager is referenced by about 90 HTML assets, including preloads, so any runtime edit warrants checking immutable asset version coverage.

## Batch 6. Central browser credential tiers

Unified access alias, tier, read, write and removal policy inside `AuthManager`. Blocking startup and asynchronous login now use the same private writer. Startup remains synchronous. Account switches still clear the media session before accepting the next token. The new tests exercised the previous manager as a characterization baseline and passed with the consolidated manager. The revision check covers 89 script and preload references in 87 HTML files.

The backend suite passed 1,514 tests with 36 skipped, and all 45 browser checks passed. The next slice is consumer ownership. The mobile account adapter duplicates the credential read and sign-out, and mobile vocabulary copies session-scoped credentials into persistent storage.

## Batch 7. Mobile account lifecycle

The mobile guard, Arena, Explore and Vocabulary Power now receive access credentials through `AuthManager`. The guard waits for readiness, supports layout previews and delegates sign-out before clearing auxiliary display preferences. Vocabulary Power no longer duplicates or promotes credentials across storage tiers. Account profile lookup runs separately from vocabulary controls and list loading.

The loopback browser checks session-only startup, a suspended profile request, access rotation and a single refresh revocation and media cleanup on sign-out. The independent review verified the load order on all nine adapter pages. The backend suite passed 1,518 tests with 36 skipped. All 46 browser checks passed. Next, migrate the remaining page-specific mobile credential reads in Today, League, Treasure, Stats, More and the older vocabulary page.

## Batch 8. Mobile learning page credential reads

Migrated all six identified page-specific readers to `AuthManager`. League no longer sends a null bearer value when access is session-scoped. Today now uses the same credential for profile, review-queue counts, feedback and gamification requests. Treasure, Stats, More and the older vocabulary page keep their existing request policies and use the owner for credentials. Removed the More page log of the account profile response.

The browser check reproduced the League failure before migration, then verified authenticated requests and session-only storage across four pages. The independent review checked script order and cache versions and prompted correction of the League response fixture. The backend suite passed 1,518 tests with 36 skipped, and all 47 browser checks passed. The finalized browser fixture passed in a separate run that also checked for uncaught page errors.

The next shared-script slice can start with page tracking and gamification. The initial HTML inventory found `AuthManager` on all 19 direct page-tracker consumers and all five gamification consumers. Confirm executable script ordering and anonymous and authenticated behavior before removing their raw credential reads. Guest sign-out, dictionaries and the reader/practice controllers have separate state and compatibility contracts to verify.

## Batch 9. Browser page-visit attribution

The page tracker uses the central access manager and visitor context. All 19 consumer pages now load both owners. The two existing request shapes and guest category are preserved. Removed the unused learning tracker after checking page imports, service worker assets and repository history.

The backend suite passed 1,519 tests with 36 skipped. All 48 browser checks passed, including anonymous, session-only and guest visits in the same browser context. The browser test initially reproduced missing attribution. The new source gate checks dependencies and the common cache revision. XP storage and import attribution are recorded separately in the task pool.

## Batch 10. Shared dictionary client

Vocabulary Power detail and review and the reader voice-coach word card now use the shared dictionary client. The client reads the current session through `AuthManager` and shares entry fetching between lookup and polling. Mobile caller API prefixes, persisted lemma keys and spoken-practice time limits are covered. The old dictionary utility, unused detail poll and duplicated manual-translation handlers were removed.

The independent review identified a normalization issue for stored words with non-ASCII characters. The fixed browser case keeps `café` intact, exercises a failed manual translation, then retries successfully. It also checks that error messages are displayed as text. Mobile translation uses the shared feedback timing. The asset gate verifies each dictionary script and the worker install list use the same revision.

The backend suite passed 1,522 tests with 36 skipped, and all 49 browser checks passed. The review also verified delayed polling results are ignored after stop and that the coach's timeout aborts the request. Direct reader lookups, polling and cache lifecycles remain mapped in the task pool. Guest-to-account credential clearing and expiry handling are separate boundaries to audit next.

## Batch 11. Pending browser session changes

The credential owner now invalidates in-flight work when clearance or replacement starts. Held refresh successes and failures no longer update a superseded session, and a pending media teardown cannot restore a cleared page credential. The managed retry matches both the sent credential's account and its server session before and after renewal. Implicit capture awaits the issued body before legacy consumers install access and discards results after a page-local change.

Regression tests cover delayed success, delayed 401, replacement from the same or another tab, legacy capture and an old protected request. The independent review confirmed stable server session IDs through refresh and identified the cross-tab retry boundary. All 89 script and preload references use the new AuthManager revision. The backend suite passed 1,530 tests with 36 skipped. All 49 browser checks passed. Cross-tab login and media-install coordination and the additional page response wrapper remain in the task pool.

## Batch 12. Guest and expiry cleanup

Guests moving to registration now clear credential tiers through the access manager. The banner and mobile destination share guest flag cleanup, and the banner no longer delays navigation for synchronous local clearance. The mobile destination retains media session cleanup. The common expiry helper delegates local clearing and drops its unused global export and raw storage fallback.

A loopback Chromium check reproduced the retained guest cookies, then verified the mobile banner, direct legacy mobile link and desktop practice banner. The desktop branch now passes the desktop home's register parameter and opens its registration dialog. The test checks guest flags and both credential cookies are gone and no server logout request is sent. All 48 guest and expiry script or preload references were versioned. The backend suite passed 1,531 tests with 36 skipped. All 50 browser checks passed.

The next session slice is to remove the duplicate global retry. In a local fixture where the protected endpoint consistently returned 401 and renewal succeeded, the two wrappers issued four renewals and four protected requests for one page call. Preserve the existing public login and guest exceptions, response body handling and page error presentation as this ownership moves.

## Batch 13. Single browser request recovery

AuthManager now owns same-origin renewal and replay, and the common helper handles page presentation. The persistent-401 fixture went from four renewals and four protected requests to one renewal and two protected requests. Valid replay preserves the original method, body and custom headers. Superseded requests and uncredentialed calls cannot receive a replacement credential. Explicit bans stop renewal. Temporary failures preserve the session.

Independent review found the ordering where proactive renewal could fail before the protected response arrived. The corrected fixture verifies one expiry notice for the still-current terminal revision. The backend suite passed 1,534 tests with 36 skipped. All 50 browser checks passed. All 116 AuthManager and helper script or preload references use the new revision.

## Batch 14. Mobile authentication session ownership

The mobile forms now use `AuthManager` for cached-session recovery and credential installation. Removed the page's credential aliases, duplicate storage probe and version marker, and parallel media cleanup. An inaccessible preference store no longer interrupts password login. The page handles account text and return navigation, and the guest helper clears the guest flags.

The independent review identified a slow renewal that could redirect while the person was signing in. Two regression cases keep the form active when renewal arrives during a manual request or after a rejected password. The cases explicitly wait for the real page handler to start renewal. Cached navigation still works for usable access without a competing submission.

The backend suite passed 1,540 tests with 36 skips. All 50 browser checks passed. The desktop login forms and the legacy session capture inside the fetch wrapper are next.

## Upstream integration. Website starter experience

Integrated public main at `809711e`. The starter layout, audio and microphone coordination, and pending-profile analytics remain intact. The combined browser journey verifies the same visitor identity from the entry route through login and back to the next sentence, including while the returning profile is still pending. Landing and Today keep the current shared asset revisions.

The combined tree passed 1,540 backend tests with 36 skips and all 50 browser checks. The integration was reviewed independently.

## Batch 15. Explicit browser session issuance

Confirmed that the global fetch wrapper wrote the refresh credential to persistent storage before a form applied its Remember preference. Migrated both diagnostic login pages to the full session installer. Removed the obsolete Today guest writer and implicit successful-response capture. Auth requests still carry their device header and responses stay available to their callers.

The independent review traced the issued payload through desktop, mobile, modal, legacy app, OAuth and diagnostic forms. The backend suite passed 1,542 tests with 36 skips. All 52 browser checks passed, including both migrated diagnostic pages. Renewals and explicit credential installs still need a shared commit policy when media teardown is pending.

## Batch 16. Explicit sign-in installation and completion

The manager validates each issued access value, clears the previous credentials and commits the new access, refresh and device data after media cleanup. A pending install is rejected after local clearance or an observed replacement from another tab. The mobile password and registration paths now perform the whole transition through one manager call.

Mobile and desktop share submission precedence over cached navigation. The desktop login, desktop modal and compatibility app only continue after a confirmed install. OAuth exchange no longer writes its own fallback access aliases. Independent review identified that returning through the welcome page with previous onboarding state could bypass the OAuth retry screen. A loopback browser test reproduced that redirect and verifies the retry screen now remains visible.

The backend suite passed 1,549 tests with 36 skips, and all 54 browser checks passed. The asset gate verifies 89 manager references and checks the order and versions of the two form-controller and four OAuth loads. Startup and asynchronous renewal, cross-tab media coordination and remaining protected-page credential reads are recorded in the task pool.

## Batch 17. Unified browser renewal policy

Startup XHR and background fetch now share one request and response policy, one ownership check and one credential writer. Both previously wrote refresh storage twice. A startup renewal into session storage could leave an older local access value shadowing its result. Background renewal could overwrite new credentials from another tab after waiting for media cleanup. New tests reproduced each issue.

Independent review checked the backend session ID contract and the preserved blocking startup. It also identified lower-priority access copies and stale responses waiting on a newer media clear. The final tests verify that valid fallback copies are preserved and that superseded requests settle without waiting. The backend suite passed 1,555 tests with 36 skips. All 54 browser checks passed. All 89 manager loads use the updated asset revision.

## Batch 18. Cookie fallback lifetime and device continuity

Removed the mutable refresh lifetime flag. Credential reads carry the observed storage mode. New temporary fallback cookies retain their lifetime across reload and renewal. The lifetime marker belongs to the issued session ID, so a remembered credential written by an older tab stays remembered. Denied or incomplete cookie writes fall back to in-page memory.

Independent review traced renewal to the backend device check and found that denied Web Storage could cause the browser to generate a different device on reload. The browser now restores the issued device from the stored refresh when no durable ID is available. The Chromium case rejects a mismatched device header or body and confirms that a rejected password attempt before renewal does not change the device. It also verifies the actual Cookie expiry and local clearance.

The backend suite passed 1,560 tests with 36 skips. All 55 browser checks passed, and all 89 manager loads use the latest asset revision. The next ownership slice is the remaining homepage and first-lesson credential fallbacks.

## Batch 19. Account ownership across learning entry

Landing, Today and first-lesson entry now use the same credential owner. First-lesson selection waits for usable renewed access, retains the anonymous starter and scopes telemetry to the session that began the action. Today uses current access for its original session and accepts plan results only while that session still owns the page action. Obsolete guest entry code was removed.

The browser tests reproduced two user-visible failures. Landing ignored Cookie-only accounts, and Today cleared a newer sign-in when a held request from the previous account returned 401. The review also caught a ban received after request replay and fallback analytics using a replacement account. Updated tests verify same-session ban handling, exact rejected-access ownership, Cookie sign-out, and anonymous attribution after replacement.

The backend suite passed 1,567 tests with 36 skips. All 57 browser checks passed. The asset gates cover the manager and all three first-lesson consumers. The next entry scope is the device router, onboarding and desktop analytics.

## Batch 20. Session ownership at the router, survey and desktop home

The root router and desktop home tracking now use the browser session owner. The router accepts cookie-backed access and discards expired access without renewal. Anonymous router links retain their campaign values. Desktop home sends authenticated analytics with a Bearer header and uses an anonymous fetch if a beacon cannot be queued.

The survey snapshots the chosen level, goal and minutes before requesting a profile update. Browser preferences, completion analytics and navigation require the initiating session to remain current. A rotation within the same session is accepted. Replacement or sign-out interrupts completion and asks the learner to confirm the account before retrying. The visit that began anonymously still saves its preferences for later registration or login.

An independent review identified the lost-owner and authenticated beacon paths. Chromium reproduced both and checks the corrected paths, including a deliberate retry from the replacement account and matching server, browser and tracking preferences. The source gate verifies manager load order and rules out raw credential aliases on all three pages. The backend suite passed 1,568 tests with 36 skips. All 61 browser checks passed.

The browser-wide pending profile flag still affects both Today layouts and the auth forms. Its current-account association and conditional cleanup require a separate storage and caller migration.

## Upstream integration. Starter pronunciation and fallback

Merged public main at 91b09be (PR 14). Kept the managed access, guest transition, and first-lesson entry revisions. The integrated funnel checks the visitor and campaign through the router, landing, starter and auth, as well as Ava playback and the explicit system speech fallback. Today keeps its account-owned requests and analytics.

The independent review verified both browser asset references and the combined funnel. The backend suite passed 1,568 tests with 36 skips. All 62 browser checks passed.

## Batch 21. Account-owned survey retry and guest handoff

The versioned plan owner replaces the shared pending flag and the duplicate profile retry in both Today layouts. Welcome saves the chosen level, goal and minutes as one snapshot, and retries use those values even when local display preferences change. Both auth forms consume only their submitted plan. An old registration or retry acknowledgement keeps a newer snapshot intact. Asset checks cover all five consumers and 89 AuthManager references.

The desktop and mobile Chromium regressions turned red before the change and now verify that another account skips the upload, the initiating account can retry after a fresh sign-in, and a completed plan is not sent twice. Both registration layouts also verified the temporary guest handoff through the actual form. The review identified and rechecked upload ordering, storage readback, and account changes during registration completion.

The backend suite passed 1,576 tests with 36 skips. All 66 browser checks passed. The Web Locks fallback and the single current survey policy are recorded in Decision 021.

## Batch 22. Retire the legacy web shell and unify desktop session use

Migrated the desktop modal and statistics page to AuthManager, then removed the root app.js and ten private modules. The player and lazy loader still serve the reader pages. Public page routes and practice API contracts are preserved.

The browser reproduced a login retagged as registration, a logout purging public caches, and requests or UI updates continuing from an earlier session in both desktop views. Five Chromium cases verify login and registration payloads and completion, protected logout with public-cache retention, and safe account replacement in the two views. A source gate blocks reintroduction of the old dependency graph.

Independent review confirmed the retired dependency graph, worker cache boundary and kept API shapes. The backend suite passed 1,577 tests with 36 skips. All 70 browser checks passed. The next trace reproduced an old mobile dialogue assessment clearing a replacement session after a late 401.

## Batch 23. Bind practice requests and completions to the opening session

Mobile dialogue assessment uses the common renewal and retry path. Both active practice controllers receive current access for the session that opened their page. Private role reads cannot fall through to a replacement Cookie, and the speaker fallback stops once the owner changes. Desktop media retry skips cookie clearance when it loses its owner. A delayed file read or recording delete response cannot overwrite or clear a replacement account's local recording.

Independent review and Chromium reproduced the old account clearance and private role fallback. The browser now verifies cookie startup, same-session rotation and protection after replacement in both layouts. Controller tests cover held scoring, media authorization, file encoding and anonymous waveform behavior. The backend suite passed 1,582 tests with 36 skips. All 73 browser checks passed.

The experimental practice URL failed to link in the original public code. Its compatibility route and dead asset graph have a separate migration. Remaining catalogue reads and legacy video-only recording keys are tracked in the task pool.

## Batch 24. Retire the practice experiment and keep its bookmark

Linked the original public modules in a local VM and confirmed a missing export. The browser also reached the old page without making its first practice request. Live pages, service workers and the extension do not load the experimental asset tree.

The old URL now opens the active controller using the shared device classification or a desktop-only query. It retains the original query and fragment. Removed 11 JavaScript modules and four stylesheets. The independent review confirmed the compatibility page and active static script return 200 while the deleted assets return 404.

All four bookmark regressions passed, including the mobile share path rendering the replay controls from a fixture. The backend suite passed 1,581 tests with 36 skips, and all 77 browser checks passed. The retired adapter's isolated test was removed. The shared media client's external URL and legacy-token tests still run.

## Upstream integration. Starter continuation into the core course

Integrated public main at `a5ec0b9` (PR 15). Kept the current AuthManager asset and the Today page's account owner when resolving the two conflicts. The first three starter lines still unlock the existing core course. Both login layouts return to the optional fourth line. The opening course request reports the rendered course outcome through the shared visitor context.

Independent review identified optional server cookie authentication on the visitor tracking route. A Chromium fixture added an HttpOnly account cookie after the starter opened. The original public request carried it. Visitor events now omit credentials, and Today stops emitting events from an old account-owned page if it loses that session. The final browser journey verifies that ordinary navigation carries the cookie, both events omit it, and their visitor IDs match.

All 1,581 backend tests and 77 browser checks passed, with 36 backend skips. The next catalogue trace reproduced a desktop selection failing to unwrap the backend's video-detail envelope when the selected video is absent from the list.

## Batch 25. Unify practice video selection and transcript loading

Both practice layouts and the mobile picker now share the catalogue client. It decodes the server's video-detail envelope, checks that the detail and fallback transcript belong to the selected video, and restores the intended captions when the list supplies only a summary. The desktop controller keeps recording and caption loads parallel. Removed both copies of an alternate transcript field with no server producer and the unused desktop catalogue variable.

The client accepts access renewal within the opening session and ignores late results and errors after account replacement. Anonymous desktop catalogue reads omit credentials. Both practice pages skip a delayed YouTube mount if the opening session changes. Share and external practice entry contracts remain available.

Independent review passed. The final backend run passed 1,587 tests with 36 skips. The final browser run passed 83 of 85 checks. Two navigation timeouts passed on a focused rerun alongside all 14 practice journeys. The open tag synchronization and historical recording ownership work remains in the task pool.
