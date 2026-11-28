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
