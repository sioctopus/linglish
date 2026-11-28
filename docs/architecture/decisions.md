# Architecture decisions

## 001. Buffered request parsing belongs to the HTTP boundary

**Status:** Implemented.

Routes collected body chunks independently and disagreed on whether absent or malformed JSON meant empty input or an error. Existing callers also use raw signed webhook bytes, bounded JSON and binary audio, optional telemetry and streaming uploads.

We considered requiring strict JSON with one universal byte limit and using a common reader with route-level policy. Changing validation and limits alongside relocation would change existing API behavior, especially for media. The selected implementation uses `app/backend/utils/parsers.js` for buffered byte collection and UTF-8 decoding. Routes specify existing bounds and malformed-input behavior and retain validation of fields and error codes. Raw payment bodies remain byte-for-byte. Optional metadata retains separate deadline and discard behavior. Upload handlers keep streaming.

All known production routes that collected request chunks now use the shared parser. Four legacy admin operations and two dictionary operations retain native JSON decoding errors on top of the shared raw reader. Video routes preserve their existing null and malformed-body fallback and remove request-content previews. `http-request-body.test.js` exercises chunk boundaries, size and decoding policy, and checks for direct buffering patterns in routes.

Deleting the shared parser would reintroduce byte handling and decoding into each route. The thin route adapters that remain capture documented route contracts, such as the roleplay error code and required-object checks.

## 002. One JSON writer preserves route response policies

**Status:** Implemented.

The JSON response helpers repeated stream guards, header dispatch and serialization. Existing clients consume several envelopes. Routes also ship different cache and CORS values. Media-library responses permit middleware to inspect or change the response headers immediately before sending.

We considered normalizing all envelopes and headers together or consolidating the transport alone. The latter keeps client contracts stable while exposing the policy differences. `middleware/error-handler.js` now owns one writer. Existing `sendJson` and `sendError` continue to mark the route handled even when the stream is closed. Route writers that previously returned false on closure still do so. The media writer keeps deferred headers, and specialized headers and envelopes stay with their routes.

The writer is for API JSON. Served documents such as the pretty-printed plugin manifest keep their text/HEAD and Content-Length contract. Tests cover stream closure, status/body/header values, late header mutation on a real response and direct API serialization patterns.

## 003. Shared sentence rules live outside the reader UI

**Status:** Implemented.

Caption grouping, sentence analysis and first-lesson segment identity are used by Node routes/services and browser code. The progress model receives storage and clock dependencies from its callers. Keeping them in the reader directory leaks a UI implementation path into backend imports. Copying the rules would also let backend and browser behavior drift.

All three modules moved byte-for-byte to `app/shared/learning`. Existing browser URL contracts still map to those files through the static route's exact allowlist. No generic URL exposes the shared filesystem directory. The existing globals, cache keys and API behavior are preserved. The integration test verifies GET/HEAD, cache headers, the served bytes and both runtime exports. The backend test suite disallows new direct imports from the reader directory.

The progress model kept its public methods and storage format. Splitting segment identity into another browser script would introduce load-order and cache compatibility work without changing its existing single implementation. The storage adapter remains supplied by the web caller.

## 004. Both login layouts use one form and return policy

**Status:** Implemented.

Mobile and desktop auth pages independently implemented the submit lock, active tab, restored history, account payload, registration profile and post-auth return policy. The layouts also have genuinely different OAuth entry and cached-session paths. Moving both pages to a single UI or credential coordinator would combine those differences with mechanical deduplication.

The shared `js/auth-page.js` controller owns the selected form and pending state. Each page supplies its controls and renders its own form and labels. The module assembles the same email/phone and onboarding payload on both pages. Completion and tracking resolve the current `next` against one local destination policy. Auth page loops, external destinations and ambiguous paths are treated as missing. The configured fallback and source still apply. Both pages read the visitor identity through `js/visitor-context.js`. Existing valid visitor IDs remain in place. A browser that cannot persist a visitor ID emits an anonymous event with no visitor ID.

Tests exercise history restoration, submission blocking, recovered account login, origin and path validation, payload compatibility and the established visitor link. Returning mobile and desktop users still get their existing navigation and session setup.

## 005. Browser visitor identity has one owner

**Status:** Implemented.

The visitor context already validates, stores and decorates a browser's visitor ID. Several pages and first-lesson entry also generated the same value independently. We considered retaining a generator behind each page's fallback and making the visitor context the owner for all callers. The latter removes competing writers and applies one storage-failure policy, while preserving each event's endpoint, payload shape and timing.

Routing, landing, home, pricing, onboarding, mobile Today and first-lesson entry now use the visitor context. It keeps every stored ID that matches the established server format. Invalid stored values can be replaced. Inaccessible or failed writes yield no visitor ID. Pricing lead submissions continue to accept that optional field.

Repository and history searches found no page or extension loading the old acquisition script. Its only application reference was a conditional first-lesson hook. Both were removed. Live first-lesson events still carry source, URL campaign and landing path. A browser fixture exercises one visitor ID through router, landing, first-lesson entry, practice and authentication. A source-level gate checks that browser code outside the visitor context does not implement the storage key or the ID format.

## 006. The access manager owns browser credential tiers

**Status:** Implemented in the manager.

Access data used two writers, two readers and separate clear paths. We considered routing startup through async login and retaining the synchronous write with shared tier policy. Script consumers can read the result immediately after the manager script, so blocking refresh continues to use a synchronous write. Login and async rotation retain the account-change and media-session ordering in `setToken`.

Both call the same private writer. Reads and deletes share the same enabled tiers and access aliases. Existing local, session, cookie and memory ordering, remember behavior and expiration handling are covered by tests. Both alias names still have real consumers and are part of the stored compatibility format. Refresh and device records have different lifetimes and retain their own policies. The old public storage-only method had one internal caller and was removed.

All script and preload references to the manager share a new immutable revision. Tests enforce revision consistency and exercise startup, ordinary rotation, inaccessible storage and account switching.

## 007. The mobile page guard delegates session operations

**Status:** Implemented for the guard, Explore, Arena and Vocabulary Power.

The mobile guard initialized a second credential reader and sign-out path. Vocabulary Power cached its own access value and copied session-scoped credentials to permanent storage. Keeping these fallbacks would allow mobile UI to bypass startup refresh, forget the remember preference and leave a server session alive after sign-out.

These pages use `window.AuthManager` for access and credential clearing. The mobile guard keeps the login destination, layout preview and cleanup of auxiliary account display fields. Explore's early header runs before that guard's deferred script and reaches the manager directly. Vocabulary Power follows the active credential and resolves the profile when authenticated.

Tests enforce the boundary for the four migrated consumers. A loopback browser case follows a non-remembered session through vocabulary initialization, token rotation and sign-out. It checks refresh revocation and media session cleanup before redirect.

## 008. Mobile learning pages inherit the manager's credential policy

**Status:** Implemented for Today, League, Treasure, Stats, More and the older vocabulary page.

Some mobile readers explicitly selected persistent storage. A non-remembered account could enter League and still send `Bearer null`. Today could read a session token for its profile but omit it for recommendations feedback and review counts. Other readers used incompatible alias precedence.

All six pages already load `AuthManager` before their page scripts. Each migrated caller uses it before its existing requests. The page-specific clients keep their endpoint, request and response policies. The older vocabulary page still collects its list credential on startup and resolves its speech request credential separately. Long-lived page state and request retries have their own migration scope.

The shared gamification and tracking scripts also run on desktop and still need their own checks. The boundary test covers ten migrated mobile readers. The loopback browser verifies that League, Today, Treasure and Stats send the session credential and leave durable access storage empty. Revised source and preload URLs are checked in the asset suite.

## 009. Page tracking shares the browser session and visitor identity

**Status:** Implemented for all 19 page-tracker consumers.

The tracker read two credential aliases and often had no visitor context. We kept the existing endpoints and event names because they carry different anonymous and authenticated payloads. The tracker now reads the credential through `AuthManager`, keeps the existing local guest flag and uses the shared visitor context on all its pages. Desktop practice loads the manager with `defer`, and its tracker runs after DOM readiness.

The browser case exercises the same visitor ID through an anonymous visit, an account with a session-only access alias and a guest-account visit. A source-level check verifies prerequisite script ordering and the tracking revision. Repository and history searches found no caller or active asset reference for the separate learning activity tracker, which was removed. Live retention endpoints and their callers remain in place.

The XP client also reads raw storage. Its unscoped cache and the server's per-account XP import make expanding sync to new credential tiers an attribution decision. Its existing behavior remains until that persisted-state contract is verified.

## 010. Vocabulary and coach lookup use the shared dictionary

**Status:** Implemented for the shared helpers, Vocabulary Power and voice-coach word cards.

The shared dictionary client and older utility had different credential fallbacks. Vocabulary Power and the voice coach also made parallel requests. Retaining per-page transport would leave the URL, payload and credential policy duplicated. Migrating the whole reader lifecycle at once would change unrelated caching, cancellation and popup behavior.

`shared/dictionary-lookup.js` now owns the shared entry read, including the entry and word gloss response, and the manual definition-translation request and control. It gets credentials from `AuthManager` and keeps anonymous lookup. Vocabulary Power supplies its configured API base. Saved vocabulary preserves its lookup key, including non-ASCII suffixes. Subtitle word taps retain text cleanup. The voice coach keeps its 2.5-second deadline and cancels the lookup on timeout. The active review poll still uses its existing timing with a shared entry request.

The old utility, a dead vocabulary detail poll and duplicate translation controls were removed. The service worker now preloads the shared client at the same revision as the HTML pages. Translation request errors are shown as text. Tests verify the localized saved word `café` through lookup, failed translation and retry, including the exact route key and credential.

## 011. Browser session changes invalidate pending credential work

**Status:** Implemented in `AuthManager`.

One refresh promise deduplicated concurrent requests but survived sign-out or replacement. An older successful refresh could restore the previous session. An old 401 could remove the new credentials. A delayed media teardown or implicit login-response capture could also write after clearance.

Each explicit session change advances a page-local revision and detaches pending refresh. Access changes share one installer so refresh can finish within its existing revision. Refresh results also compare the credential storage observed at request time. The managed request retry checks the sent Bearer subject and session ID before renewal and before replay. Implicit capture checks its page revision and completes before exposing the auth response to legacy access-only callers. Startup refresh still runs synchronously.

This provides same-page ordering for capture and pending media installs. Cross-tab changes are checked by the managed renewals and retries. It does not coordinate every browser write across tabs. The separate page-level response wrapper and some UI handlers still own their recovery policy. Tests exercise delayed responses, storage replacement, media cleanup and legacy metadata capture.

## 012. Guest transition and page expiry clear credentials through their owner

**Status:** Implemented for the guest banner, mobile registration marker and common expiry helper.

Guest registration removed only Web Storage aliases. A previous cookie-backed session could then send the visitor away from the registration screen. Both the banner and the legacy marker now clear the full browser session through `AuthManager` and share cleanup of the guest presentation flags. The banner uses synchronous local clearance before navigation. The mobile destination also clears the previous media session. The registration transition does not revoke the server session.

The common expiry helper continues to clear locally after its existing status and renewal checks. It uses the credential owner with server and media revocation disabled and no longer exposes an unused alternate global API. The independently implemented retry in that helper remains a separate consolidation task.

The desktop banner uses the desktop home's existing `auth=register` query parameter. The browser case verifies mobile and desktop banners and the direct mobile legacy marker with both access and renewal cookies. It checks the correct registration UI, expected guest flag cleanup and absence of a logout request. The asset gate verifies the guest and expiry script revisions and dependency order.

## 013. AuthManager owns the browser's global request recovery

**Status:** Implemented for the two formerly stacked authorization wrappers.

With both wrappers installed, a persistent protected 401 generated four renewals and four protected requests. The second wrapper could also replay a request after the credential owner had rejected it as superseded.

The manager now classifies and handles same-origin recovery once. It checks request ownership, uses a newer credential for the same session when available, or renews and replays with the original body and headers once. Requests that did not send a Bearer value keep their original authentication boundary. An ordinary uncredentialed 401 leaves a live account intact.

The page helper receives an expiry or ban notification and owns its message, local clearance and login destination. The manager keeps the public credential-entry exemptions and recognizes explicit backend bans during renewal, including startup. Transient renewal failures keep the session and the caller's original response. A late response from the terminal revision may present the same failure if clearance still owns the browser state. Newer credentials prevent that presentation.

The integrated tests reproduce the original request amplification before the change, then assert one renewal and one replay, intact response and request bodies, guest and preview exceptions, stale-session suppression and temporary service failures. The guard rejects additional fetch wrappers in the guest and expiry helpers.

## 014. The mobile auth form delegates browser session changes

**Status:** Implemented for the mobile password and registration forms.

The form duplicated storage probing, credential alias reads, credential writes and media cleanup, even though it loads the same session manager as its destinations. The page now requests local clearance and saves the issued credentials through the manager. Local clearance preserves the newly issued server session. Guest display cleanup stays with the guest helper. Remembered account and onboarding preferences remain optional page state.

Cached navigation requires a usable result from the manager's renewal path. An explicit account submit owns navigation from that point, including when the submit fails before cached renewal resolves. Password rejection leaves the manager's existing session state intact. The account form keeps its validated return path, OAuth completion and registration-conflict behavior.

Behavioral tests cover renewable and expired cached access, two timings for a competing password submit, and login in a browser with unavailable local preferences. A boundary check prevents the mobile form from regaining direct credential aliases. The desktop form, implicit legacy capture and cross-tab media coordination retain their separate migration items.

## 015. Credential responses are installed by their callers

**Status:** Implemented across browser credential-issuing requests.

The fetch wrapper used to clone successful responses and write the refresh credential to persistent storage. A sign-in with Remember unchecked therefore briefly used a durable value before its form chose a session-scoped store. Password and registration forms, the desktop modal, the modular app and OAuth already pass the full response to `saveLogin`. The two browser diagnostic pages used an access alias and relied on the wrapper for refresh data.

Both diagnostic pages now use `saveLogin` for access and refresh, read status through the manager and confirm that their local reset signs out the browser. A repository search found no reference to Today's guest writer, and the server's guest endpoint is disabled. Removed that writer and the wrapper's successful-response capture. The wrapper retains device identification and its existing authorization response policy. Direct refresh continues inside the manager.

Lifecycle cases verify that reading login, register and OAuth responses leaves credential storage unchanged until explicit installation. Chromium exercises each diagnostic form against a loopback fixture. The asset gate requires the new revision for all AuthManager loads.

## 016. A single manager operation commits each explicit sign-in

**Status:** Implemented for explicit browser sign-ins.

The old installer wrote refresh and device data before waiting for media teardown. A forced renewal could reach the new session before its access credential was installed. The mobile forms also cleared and installed in two operations, allowing a local sign-out during media teardown to lose to the later install.

`saveLogin` checks the access value before changing state and removes superseded credentials. When media cleanup is needed it waits within the same revision, then commits the access, refresh and device data in one synchronous section. An observed replacement from another tab also stops a waiting install. This check is limited to credential changes visible before that commit. The mobile forms preserve their explicit local reset and media cleanup through this operation.

Both standalone forms use the shared submission state before applying cached navigation. Desktop's support reset delegates local credential cleanup and keeps revocation disabled. OAuth and the desktop modal and legacy app check the install result before reporting success. A failed OAuth exchange stays on its retry screen, including when onboarding was previously completed. Existing browser renewal modes and older protected-page readers are tracked separately.

## 017. Startup and background renewal share one credential policy

**Status:** Implemented for both web renewal transports.

Startup needs to expose fresh access synchronously to scripts on older pages. Background renewal must remain asynchronous and single-flight. The two transports now use the same device header, request body, captured credential ownership and response policy. Renewal refuses known subject or session mismatches while accepting legacy values that do not carry these claims. Terminal expiry and bans clear only the session that initiated the request.

All successful installs use one credential writer. It replaces access copies that shadow the selected tier and leaves lower-priority copies available. It writes refresh and device metadata once per response. Background renewal that must await existing media cleanup checks its ownership before waiting and again before committing. This guards storage observed during the wait. Browser-wide synchronization of media requests remains a separate concern.

The behavioral tests cover both transports, reused session scope, stale aliases, invalid response identity and competing writes. The script revision gate protects cached browsers from mixing credential policy revisions.

## 018. Refresh fallback retains the observed lifetime and device

**Status:** Implemented for browser credential storage and both renewal transports.

Reading a refresh credential now yields a value and its lifetime together. The previous reader updated a shared flag and interpreted any refresh cookie as remembered. New temporary cookie installs record the issued session ID in a session cookie and verify the pair after writing. An unrelated replacement from an older tab does not acquire that marker's lifetime. Unmarked legacy cookies retain their existing remembered behavior because script access cannot inspect cookie expiry attributes.

Cookie stores may reject writes silently. Credential writes verify the result before selecting the cookie tier. If the temporary cookie pair cannot be established, the manager removes the partial write and falls back to the available storage policy. With storage denied, page memory continues to support the current document.

Auth requests keep a valid stored device ID. When it is unavailable they reuse the device carried by the current issued refresh credential, then fall back to a page-local ID. This avoids a silent device change on Cookie-only reload or a rejected sign-in attempt. The server still validates the session and device. Loopback Chromium checks the actual Cookie expiry and rejects requests with a different device header or request body.

## 019. Learning entry requests stay with their originating session

**Status:** Implemented for landing, Today and first-lesson selection.

Entry pages previously revived raw aliases or cleared the account currently in storage when an earlier request returned 401. These pages now use AuthManager for reads and rejection handling. The manager supplies rotated access only for the same session. Ordinary 401 clearance requires the exact rejected value and no renewable session. An explicit account ban can clear the same session after a managed replay rotates its access. Permission failures and transient renewal keep otherwise usable browser sessions.

First-lesson selection waits for managed renewal and falls back to the anonymous starter when no usable access exists. Its events and navigation check the initiating session, including after the final response. Today binds plan requests and their results to the displayed account. Landing renders Cookie-backed accounts and delegates explicit sign-out before refreshing the page.

Removed the unused Today guest-video selection and registration handlers. Existing public tracking names remain accepted for older clients. The boundary tests reject raw aliases on the migrated pages, and Chromium verifies the starter journey, Cookie sign-out, and a held Today response after account replacement.

## 020. Browser entry pages share access tiers and preserve survey request ownership

The router's direct storage loops did not consider a cookie-backed session. They also treated expired access as sufficient to select an account route. Reading through AuthManager uses the same access order and recoverable-expiry rules as the destination. Links for anonymous traffic retain the original campaign whitelist.

Survey profile saves bind the chosen payload to the starting session until completion. The stored preferences and completion event use that snapshot. Losing or replacing the initiating session ends the save flow without writing local progress or a deferred upload. A survey begun without a session continues to use the existing anonymous adoption flow. The browser-wide deferred marker for a genuine save failure is still tracked separately because legacy markers cannot identify their author.

Desktop home tracks anonymous activity through a beacon when accepted. Session-backed events need a Bearer header, so they use fetch with keepalive. This preserves both existing endpoints and payloads. Browser cases verify cookie-only and expired routing, session replacement and clearance during a held save, and delivery when the browser rejects a beacon.

## 021. The web survey has one snapshot and retry owner

The previous pending flag was browser-wide. Desktop and mobile Today independently assembled and sent whatever preferences happened to be in storage. Both registration forms removed the flag regardless of which plan was submitted. A failed save as A followed by login as B reproduced a PUT containing A’s plan under B’s credentials in both layouts.

Removing authenticated retry would require the learner to repeat a failed submission. Adding more boolean flags at each caller would keep payload reconstruction and acknowledgement dispersed. A versioned snapshot keeps the exact plan together with its account and completion status, and moves all five entry points to a single module. The separate snapshot key survives older forms clearing the legacy flag. Legacy flat preferences still support local presentation and initial adoption. An old flag cannot identify its writer, so the first registered session can still adopt it as before.

The browser keeps the latest deliberate survey. Opening the training page as a different user does not adopt or erase an owned survey. An account can retry its draft after signing in again because ownership is the account subject, while each in-flight write is scoped to its initiating session. A temporary guest can synchronize its preview once and leave the survey available for registration. Successful registration acknowledges only the snapshot it submitted with the installed session.

The plan owner serializes profile uploads by account. A brief separate storage lock coordinates claims and acknowledgements across participating tabs when Web Locks is available. The fallback serializes within each page and verifies the exact stored revision before uploading or acknowledging. Concurrent adoption of an older unowned draft across tabs without Web Locks remains best effort. The backend profile HTTP contract, field names, and authorization policy are unchanged.

## 022. The public web has one active entry graph

The initial public index already routed to the device router. No released page, extension, service worker, manifest, API route or documented integration loads the old root app.js graph. The desktop home and statistics page were the only production callers of its auth exports. The YouTube player and lazy loader in the same directory are live media helpers with independent callers.

Retaining a compatibility wrapper would keep unused UI, retry and session code behind a second public asset. The desktop modal installs issued credentials through AuthManager and stores only presentation details. Its submitted action remains fixed while the response is pending. Signup continues to the welcome page and login stays on home. Guest state goes through GuestCheck. Logout delegates revocation and media cleanup to AuthManager and public asset caches stay under the service worker’s lifecycle.

Home and statistics use the initiating session for protected profile requests and skip stale completions. Home’s level switch had no rendered controls or writer. Its unused handler and placeholder were removed while the level-aware training links still use the scoped profile. Statistics gathers the profile and metrics in one session before painting. The display-memory fallback for home and the browser-wide gamification cache remain separate browser state, and are recorded as further ownership work.

After migrating those two imports, the root entry and its ten private modules were removed. A source gate resolves local JS asset references and rejects references to the removed graph. The retired asset URLs now use the normal static 404 path.

## 023. Practice work stays with the session that opened the page

The two active practice pages keep their playback and recording state for the document that the learner opened. Looking up whichever account is currently signed in would let old state issue requests under a different account. Freezing the access token would interrupt normal renewal. The controllers capture the opening credential, then obtain current access for that session through AuthManager. Desktop loads the manager before evaluating the controller, and both layouts use new controller asset revisions.

The global request recovery now handles the mobile dialogue evaluation. Local replay and credential clearance were removed. Private role, speaker and cue requests require the opening session, including a fresh check before the established speaker fallback. Assessment, score history and media assignment check that session after asynchronous work. The desktop media retry skips cookie clearance once ownership is lost. Explicit share playback continues to use its share token.

Recording upload and deletion check ownership before writing local state or updating playback. An earlier file read cannot overwrite the replacement account's cache entry. This guard leaves existing recording data readable under its original key. The older browser-wide recording format has no account identity, and its migration is tracked separately.

Chromium checks cookie startup, access rotation, a late dialogue 401, and private speaker and role requests across account replacement. Controller tests cover successful late scoring, media cookie cleanup, waveform requests and delayed recording encoding. The pre-existing experiment route and the distinct catalogue and transcript pipelines are listed in the task pool.

## 024. Old practice bookmarks open an active controller

The experimental practice graph did not link even in the first public revision. It imports `escapeHtml`, `fetchPracticeSpeakers` and `saveUserRecording` from modules that do not export those names. The released pages, extension and worker use the two active controllers. Repairing the experiment would create a third implementation. Returning 404 for the page would break direct bookmarks.

The old HTML path now delegates to the existing device classifier and preserves its query and fragment in the navigation. Desktop-only share, assessment focus and external media handoffs select the desktop controller on any device. The remaining entries use the compact controller on phones and tablets and the desktop controller on desktop. Existing normalization in the destination remains in effect.

Removed 11 experiment scripts and four private stylesheets. Their URLs use the static 404 path. The original HTML remains as the compatibility entry. Source checks forbid loading the deleted asset trees. The tests for protected-media URLs apply to actual consumers, and the shared client's external-URL test remains in place.

## 025. Both practice layouts use one video catalogue

The route returns catalogue items, a nested video-detail record, and a transcript linked to its video ID. Desktop assigned the entire detail envelope when a video was absent from the list. Both controllers merged the envelope into their catalogue summary, leaving the real caption rows nested. The browser reproduced the failure with the server's actual response shapes.

Patching the individual decoders would leave selection, retries and alias handling spread across the two layouts and the mobile picker. The shared client now owns these rules. Each selection exposes its video ID before loading material so desktop can still start recording and caption reads in parallel. Mobile retains its level or recommendation query and the full-list fallback. Desktop retains its full list, anonymous reads and independent share and external media paths.

Each protected request checks its originating session before dispatch and after response decoding. A later request can use refreshed access for that session. Anonymous catalogue reads omit credentials. Late errors and delayed YouTube initialization stop once the opening session is replaced. The server's serializers have no producer for the alternate transcript URL, so both obsolete branches were removed. Existing captions keep their indices when malformed entries are skipped. Asset tests enforce script ordering and keep catalogue endpoint strings out of the controllers.
