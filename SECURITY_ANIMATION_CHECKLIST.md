# Harit Build and Security Checklist

This checklist records what is present in the local code and what still depends on a deployment provider or an independent review. A checked code item does not certify a production deployment.

## Website and reference layout

- [x] Responsive storefront with an announcement strip, branded navigation, full-width harvest hero, category tiles, product cards, story section, marketplace/about content, and footer.
- [ ] The current About hero reuses the existing field photo; the requested close-up of farmer hands holding produce is pending because `OPENAI_API_KEY` is not configured for the approved CLI image-generation fallback.
- [x] Product and sales details come from marketplace records. The page does not invent product listings, ratings, testimonials, or sales totals.
- [x] Existing account, cart, farmer, order, and admin workflows remain part of the application.
- [x] Farmer pages use the storefront motion system; the protected admin pages have matching entrances, hover/action feedback, focus states, and reduced-motion handling.
- [x] Farmer signup falls back from unavailable device GPS to an approximate pincode location lookup; the entered pincode is rate limited and lookup failure is explained.
- [x] Customer/farmer login, registration, and admin login include accessible Show/Hide password controls.
- [x] Local images/scripts use paths that resolve from the page. For full functionality, start the API with `run.bat` or Uvicorn and open `http://localhost:8000/`; `file://` pages cannot use the same-origin API safely.

## Animation principles

- [x] Squash and stretch: pressed controls and add-to-cart feedback compress and spring back.
- [x] Anticipation: hover lift and staged entrance cue clickable elements before activation.
- [x] Staging: hero copy enters in sequence; keyboard focus receives a visible outline.
- [x] Pose to pose: entrance, count, and success keyframes define start, middle, and settle poses.
- [x] Follow through: the delivery counter overshoots slightly and settles after appearing.
- [x] Slow in and slow out: entrance and card movement use easing curves.
- [x] Arcs: counter movement combines curved offsets with a small rotation.
- [x] Secondary action: category icons and product photos move subtly with their tiles/cards.
- [x] Snappy timing: pressed controls use short timing; larger entrances use longer timing.
- [x] Exaggerated feedback: add-to-cart and confirmation states have a brief spring-like pop.
- [x] `prefers-reduced-motion` disables extended movement and reveals content without animation.

## Security review

| Check | Status | Evidence or deployment requirement |
|---|---|---|
| Authentication on API routes | Implemented | Customer/farmer routes use role/session dependencies. Public metadata, health, product browsing, and image routes are intentionally public and return limited data. Admin APIs use a separate admin session. |
| Server-side authorization and ownership | Implemented | Orders are scoped to their customer/farmer; product updates are scoped to the owning farmer; role checks are server-side. |
| Frontend is untrusted | Implemented | Prices and order totals are read from the database; roles, order state, stock, and OTPs are checked by the backend. |
| Rate limiting | Implemented with limits | Login/admin login/signup/chat/public browsing have tighter limits; state-changing API routes now also have an IP limit. Limits are in process memory, so use a shared limiter before running multiple workers. |
| Input validation and sanitization | Implemented | Pydantic bounds and `clean_text` are used on server inputs; dynamic browser text is escaped before HTML insertion. |
| Database query safety | Implemented | MongoDB filters and update documents are constructed server-side; request text is never interpreted as a query document. |
| CORS | Implemented | Wildcard CORS is removed. Same-origin is default; cross-origin access requires explicit origins in `CORS_ORIGINS`. |
| HTTPS | Configuration ready | `FORCE_HTTPS=1` redirects requests and HSTS is added on HTTPS responses. Configure TLS and the deployed hostname in `ALLOWED_HOSTS` at the production host/reverse proxy; local development keeps redirecting off. |
| Debug mode | Implemented | FastAPI debug mode is not enabled; `/docs` and OpenAPI are disabled unless `ENABLE_DOCS=1`. |
| CAPTCHA on public signup | Configuration ready | Cloudflare Turnstile verification is implemented. Set both Turnstile keys and `REQUIRE_CAPTCHA=1` in production; no keys are present in this workspace. |
| Admin action logging | Implemented | Admin login attempts and administrative changes are recorded in the activity log. |
| Private storage | Implemented for local files | Uploads are outside `static/`; only valid image names attached to active public listings are served. Render persistent disk stores media files; Atlas stores their references. |
| Admin page access | Implemented | Admin HTML is outside the public static directory; non-login pages require the admin session and admin APIs require authentication plus same-site request checks. |
| Dependency vulnerability scan | Scanned; no findings | `pip-audit -r requirements.txt` reported no known vulnerabilities on 4 December 2026. There is still no lockfile, so rerun the scan against the resolved production environment. |
| Image upload validation | Implemented | JPEG/PNG/WebP signatures and size are checked; server-generated filenames are used. |
| Security headers | Implemented | CSP, frame denial, nosniff, referrer, permissions, and HTTPS HSTS headers are set. CSP retains `unsafe-inline` because the current frontend contains inline styles/scripts; a stricter nonce/hash CSP needs a frontend refactor. |
| Webhook signature verification | Not applicable to current routes | There are no inbound payment/provider webhooks. SMS is outbound only. Add signature and replay checks if inbound webhooks are introduced. |
| Database row-level security | Not available in MongoDB | Atlas database roles restrict the service account to the Harit database. Per-user and per-role ownership rules are enforced in API routes and query filters. Never expose the Atlas URI to the browser. |
| Independent Claude security review | Not completed | No Claude review integration or external reviewer is available in this workspace. Request one before public deployment and compare findings against this checklist. |
| Runtime/build and deployment checks | Partially verified | Python compilation and API imports pass; browser JavaScript syntax, database API references, and Vercel config/build output pass. App startup and data flows require `MONGODB_URI`; Atlas connection/import, Render deployment, and authenticated workflows remain unverified. |

## Local verification

- [x] JavaScript syntax checked with `node --check static/app.js`.
- [x] Python sources compile, the FastAPI app imports, all `db.*` references resolve, and the Vercel build script produces both the production API origin and local same-origin config.
- [ ] Atlas connection, `/health`, signup/login, image visibility, orders, and admin behavior after the MongoDB migration.
- [ ] Import existing SQLite records and compare collection counts before switching production traffic.
- [ ] Vercel static build and Render service deployment with production environment variables.
- [ ] Farmer interface, role checks and complete order flow against an Atlas-backed test database.
- [ ] Visually review the storefront, responsive layout, reduced-motion setting, configured signup challenge, and complete farmer order flow in a browser.
- [ ] Before production, configure Atlas database credentials/network access, HTTPS, Turnstile, exact CORS origins, and a shared rate limiter if using multiple workers.
- [ ] Complete dependency audit and independent security review.
