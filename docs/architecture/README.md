# Linglish architecture

The public main branch contains the web app, Node backend, browser extension and database migrations. The native Expo client is maintained on `codex/native-app-implementation`. Its last inspected source revision was `a824789`. Both clients use the public HTTP API.

```mermaid
flowchart LR
    Web["Web pages and reader"] --> HTTP["Node HTTP routes"]
    Native["Expo screens and local repositories"] --> HTTP
    Extension["Chrome extension and site bridge"] --> HTTP
    Extension --> Web
    HTTP --> Domain["Services and domain policies"]
    HTTP --> Store["Data-store facade"]
    Domain --> Store
    Store --> PG["PostgreSQL"]
    Domain --> Providers["External AI, mail and media providers"]
    Domain --> Cache["Redis / local caches"]
    WS["Group chat WebSocket"] --> Store
    Jobs["Scheduled jobs"] --> Domain
    Web --> Rules["Shared learning rules"]
    HTTP --> Rules
    Domain --> Rules
```

## Module boundaries

| Surface | Entry and module ownership | Integration contracts |
| --- | --- | --- |
| Web | `app/frontend` HTML documents load the appropriate page controller. Reader, practice, game and workbench code lives in the corresponding `js` modules. The two practice entries load controllers from `js/pages` and use shared helpers in `js/practice`. Theme tokens live in `styles/tokens.css`. | Directly served JS and CSS, browser globals and ES modules. Script order, asset URLs, cache versions and entry routes are observable behavior. The former experimental practice URL forwards to an active page. Shared media loaders remain in js/app. |
| Shared learning rules | `app/shared/learning` owns caption grouping, sentence analysis and the first-lesson progress/segment identity contract. | CommonJS exports and existing versioned browser script URLs. |
| HTTP | `app/backend/server.js` applies middleware and dispatches ordered `register*Routes` handlers. Routes translate between HTTP and domain/service calls. | Raw Node request/response, explicit handled booleans, CORS, streaming and client-specific payloads. `docs/api/openapi.yaml` covers early routes. |
| Backend services | `app/backend/services` owns workflows and policy, including media access and publication, learning plans, vocabulary, entitlement and provider integration. `ai-services` contains roleplay, retrieval and related AI logic. | Services call the data-store facade and provider adapters. Several routes still query the facade directly. |
| Persistence | `app/backend/data-store.js` provides the public data-store import. `data-store/index.js` composes query groups. `data-store/core.js` configures the connection pool and startup. | Query modules and `docs/db/migrations` own persisted fields and migrations. Startup has auxiliary table initialization. |
| Background work | `app/backend/cron` schedules gamification. `app/backend/ws/group-chat.js` handles live chat. Media processing delegates to FFmpeg and transcription providers. | Job scheduling, WebSocket authentication and HTTP media lifetimes each have their own entry point. |
| Chrome extension | `app/extension/manifest.json` starts a service worker, popup and two content scripts. `config.js` provides deployment configuration. | Browser messages, persisted extension settings, bridge messages to the web app and video import HTTP calls. |
| Native app | `app/mobile/src/app` Expo Router entries lead to screens and UI components. `providers` exposes `services/runtime.ts`. Domain logic belongs in `src/core`, media lifecycles in `src/media`, persistence and HTTP adapters in `src/services`. | Device-scoped session, browser-independent API client, local progress schema, Android/iOS playback and update interfaces. |

## State ownership

| State | Current owner | Boundary to preserve |
| --- | --- | --- |
| Login form and return intent | `js/auth-page.js` owns form mode, submission state and validated next destination. `js/visitor-context.js` owns the visitor ID used by both forms. | Pages own layout and completion destinations. Both auth forms defer cached navigation to an explicit submission and delegate credential operations to `AuthManager`. |
| Onboarding plans | js/onboarding-plan.js owns the normalized survey preferences and the browser’s latest survey snapshot. It handles profile submission, adoption, retry and acknowledgement. AuthManager supplies the issued account identity and checks each originating session. | Welcome, both Today layouts and both registration forms share the same snapshot. A temporary guest can use an unowned plan before registration. Completed account-owned plans cannot be adopted by another account. |
| Guest-to-account transition | `guest-check.js` clears guest display flags on the registration link and marker. `AuthManager` clears browser credentials. | The banner opens the mobile register tab or desktop register dialog using each destination's existing query parameter. The mobile destination also clears the previous media session. |
| Account, revocation and roles | PostgreSQL through backend auth service and middleware. | `js/auth-manager.js` owns web credential tiers, recovery and validation of a request's originating session. Landing, Today, first-lesson entry, the root router, onboarding, desktop home and desktop statistics use that boundary. `auth-helpers.js` owns page-level request failure presentation. Expo uses `services/session.ts` and SecureStore. Extension storage and bridge have independent lifetimes. |
| Media and vocabulary | Database and uploaded files on the backend. Video access/publication policies and entitlement services enforce visibility and limits. | Web and native can keep cached metadata and local UI state. Access decisions stay on the backend. |
| Browser dictionary | `shared/dictionary-lookup.js` owns the shared lookup and definition-translation HTTP calls. It reads access credentials through `AuthManager`. | Vocabulary Power list and review, voice-coach word cards and existing shared callers use this client. Caller context owns audio and positioning. Some reader paths still own direct dictionary requests. |
| Web lesson, captions and controls | Reader and practice page controllers hold active cue, playback and recording state. AuthManager supplies the current access for the session that opened either active practice page. The shared `first-lesson-progress.js` owns progress identity and format, with storage injected by the reader. | Resume must match the learner and video. Private practice assessment, media assignment, roles and recording completions check session ownership before applying results. First-lesson data is also consumed by backend assessment. |
| Practice video material | `js/practice/video-catalogue.js` owns catalogue selection, video-detail decoding and transcript fallback for both active practice controllers. | Mobile recommendations may fall back to the full list. Desktop keeps the full list and anonymous public reads. An explicit selection stays on its requested video. Practice sharing and external podcast handoffs have separate entry contracts. |
| Starter session | `js/starter-sentence.js` owns the daily local counter and sentence sequence. `today.html` binds UI, Ava playback, system speech fallback and speech recognition. | Progress carries across same-browser login. Analytics distinguish audio request and start, and distinguish self-report and speech recognition. |
| Native study progress | `app/mobile/src/services/repository.ts` stores local progress. Course catalog and session models are in `content` and `core`. | Saved words and review can sync with backend. The current on-device progress contract remains local. |
| Review scheduling | Backend vocabulary routes reach both legacy scheduling and SM-2 through `srs-bridge.js`. Native also shows locally cached due dates. | Review rows, due times and explicit `SRS_ENGINE` deployment configuration need compatibility evidence before consolidation. |
| Analytics | `js/visitor-context.js` owns web visitor identity. `js/page-tracker.js` uses it and the access manager to record visits on pages that load the tracker. The backend persists allowlisted events with visitor and account IDs where available. | The page tracker keeps the anonymous and authenticated endpoints and the authenticated guest event name. Page-specific events retain their own payloads. Browser, server and native-local activity have different coverage. |
| Configuration and presentation | Backend environment variables, `config/ai-config.js`, `config/performance.js` and the generated browser `/env.js`. Native has Expo config and its own theme. | Secrets are server-only. Browser/native themes and breakpoint rules each have runtime constraints. |

## Dependency and technology inventory

A syntax scan on public baseline `b054e45` and native `a824789` counted literal local imports, exports, `require`, HTML script/style references and CSS imports. It excluded tests, build scripts, vendor files and media. The counts are 173 backend modules with 504 local edges, 310 web files with 779 local edges, 8 extension files with 3 local edges, and 65 native files with 183 local edges. No strongly connected components with dependency cycles were identified in that explicit graph. Inline scripts, browser-global lookup, runtime dependency injection and computed paths still need an audit.

The baseline had three runtime imports from the backend into the frontend reader. All three now live under `app/shared/learning`. The dependency gate rejects new backend route/service imports from the frontend reader directory. Backend static serving, asset compilation and tests also read frontend files by design. The browser graph resolves `/env.js` at runtime. Native images and fonts are bundled beyond the source graph.

The backend uses CommonJS, Node's built-in HTTP server, PostgreSQL / `pg`, Redis-compatible cache clients and `node:test`. The web serves HTML/CSS with classic scripts and ES modules. The extension uses Manifest V3 messaging. The native client uses Expo, React Native, TypeScript, native modules and platform-specific config. Playwright covers web behavior and device sizes. Backend tests optionally use disposable PostgreSQL or Docker. Native JS and Android/JVM checks run separately on the native branch.

See [decisions](decisions.md), [task pool](backlog.md) and [progress](progress.md).
