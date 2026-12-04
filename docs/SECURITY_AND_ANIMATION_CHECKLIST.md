# Harit security and animation checklist

This checklist separates implemented controls from deployment work and features this application does not currently use. It summarizes a manual code review of the workspace on 28 November 2026. It is not a third-party penetration test.

## Security

| Requirement | Status | Evidence / remaining work |
|---|---|---|
| Row-level security | **N/A in MongoDB** | MongoDB does not provide SQL-style row-level policies. Atlas credentials should be scoped to the Harit database; API routes enforce account, role, order ownership, and product ownership. |
| Authenticate and authorize API routes | **Implemented; manually reviewed** | Guest routes are catalogue browse, metadata, health, live event counters, and active public product photos. Account, farmer, customer, order, chat, and admin routes use server-side dependencies/ownership checks in `app/main.py` and `app/admin.py`. |
| Never trust the frontend | **Implemented** | Server validates request schemas, roles, ownership, stock, OTPs, allowed profile fields, and authoritative prices. Checkout price and stock are read/updated transactionally in `app/mongo_store.py`. |
| Rate limiting | **Implemented with scale limitation** | Login, signup, admin login, browsing, chat, SSE connections, and state-changing routes are bounded. The limiter is process-local memory; use a shared Redis-backed limiter behind multiple workers/instances. |
| Sanitize input and prevent XSS | **Implemented; manual review** | Text is bounded by Pydantic schemas and cleaned before storage/model prompts. Dynamic storefront strings are escaped by `esc()` in `static/app.js`; chat responses use `textContent`. Public CSP no longer allows inline scripts. |
| Database query safety | **Implemented; manual review** | MongoDB filters and update documents are constructed server-side; request strings are not accepted as Mongo query documents. |
| Lock down CORS | **Implemented** | Same-origin is the default. Wildcard origins are discarded; `CORS_ORIGINS` should contain only exact origins if a separately hosted frontend is introduced. |
| Force HTTPS | **Code ready; production setting required** | Set `FORCE_HTTPS=1` and configure the public reverse proxy for HTTPS. Local development keeps it off. Configure forwarded scheme handling at the trusted proxy; do not trust arbitrary client-supplied forwarding headers. |
| Stop idle connection bugs | **Implemented; single-worker constraint** | SSE checks disconnects, sends keepalives, and releases its connection count in `finally`. Use one API worker while event counters remain in process memory. |
| Turn off debug mode in production | **Implemented by default** | FastAPI debug is not enabled; `/docs` and `/openapi.json` are disabled unless `ENABLE_DOCS=1`. Keep that setting off in production. |
| CAPTCHA on public forms | **Implemented; production keys required** | Signup supports Cloudflare Turnstile and validates the token server-side. Configure both Turnstile keys and `REQUIRE_CAPTCHA=1`; otherwise signup is intentionally ungated for local development. |
| Log administrator actions | **Implemented** | Admin login successes/failures and management actions are written to the admin activity log and shown in the activity page. |
| Keep storage private | **Improved; public listing photos remain public by design** | Upload files are outside `static/`. `GET /uploads/{name}` only returns a file linked to an active public product, farmer profile, or hero slide; unattached files return 404. Render disk stores the bytes; Atlas stores image references. |
| Hide admin pages properly | **Implemented** | Admin UI files are outside `static/`; protected pages redirect to login, and every admin API except login requires a separate HttpOnly, SameSite=Strict session and anti-CSRF header/origin checks. |
| Update vulnerable packages | **Scanned; no known issues found** | `pip-audit -r requirements.txt` reported no known vulnerabilities on 4 December 2026. There is no lockfile, so rerun the audit against the exact production resolution after deploy. |
| Validate file upload type | **Implemented** | Server validates base64, byte limit, and JPEG/PNG/WebP file signatures in `app/images.py`; filenames are random and uploads are not executable. |
| Ask Claude for a security review | **Prepared; external review still pending** | No Claude review connection is available in this workspace. Use the prompt below with the repository and have Claude report evidence and line numbers; do not paste production secrets. |
| Add security headers | **Implemented** | `app/main.py` sets CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and HSTS on HTTPS responses. Cloudflare Turnstile and Google Fonts are explicitly allowlisted. |
| Verify webhook signatures | **Not applicable to current endpoints** | No inbound webhook or payment callback exists. The optional SMS connection sends outbound requests only and does not mark orders paid. If an inbound callback is added, verify the provider signature, timestamp, amount/order binding, and idempotency before acting. |
| Keep secrets out of logs | **Implemented** | Delivery OTP contents are no longer logged. SMS failures log only the exception class. |
| Avoid deceptive content | **Implemented in storefront copy** | The redesign does not invent testimonials, inventory, ratings, sales, or farmer impact counts. Catalogue, delivery totals, and purchase ratings are rendered from application data. |

### Claude review prompt

> Review this authorized Harit codebase as an application-security engineer. Read `docs/SECURITY_AND_ANIMATION_CHECKLIST.md` and the supplied security audit guide as references, not as proof of implementation. Inspect every FastAPI route, browser trust boundary, admin route, MongoDB query, session, upload, external request, dependency, and deployment setting. Report only evidence-backed findings with severity, file and line, exploit preconditions, and a concrete fix. Mark MongoDB row-level security and inbound webhook checks not applicable where appropriate, and clearly mark deployment-dependent items unverified. Do not print, infer, or request secrets. Do not modify code.

## Animation principles

The storefront animation is intentionally brief and yields to `prefers-reduced-motion`.

| Principle | Status | Where it appears |
|---|---|---|
| Squash and stretch | **Implemented** | Add-to-cart card feedback and pressed buttons in `static/index.html`. |
| Anticipation / wind-up | **Implemented** | The main call-to-action dips slightly on hover before the pressed response. |
| Staging / focus | **Implemented** | Hero title, supporting copy, and action arrive in a clear sequence. |
| Pose to pose | **Implemented** | Hero entrance and feedback keyframes use a visible intermediate pose. |
| Follow through | **Implemented** | Delivery count card has a restrained float after the hero arrives. |
| Slow in / slow out | **Implemented** | Reveal, card, and button transitions use eased timing. |
| Movement in arcs | **Implemented** | Category illustration icons use a small lift and angled turn. |
| Secondary action | **Implemented** | Category icon movement accompanies the card hover; count float supports the hero. |
| Snappy timing | **Implemented** | Hover/press interactions are short; reveal motion is reserved for scroll entry. |
| Exaggerated feedback | **Implemented** | Adding an item produces a brief, springy card pop. |
| Reduced-motion preference | **Implemented** | CSS suppresses animation/transition and reveal-hidden states for reduced-motion users. |

## Build and review record

- Frontend: `static/index.html`, `static/app.js`, and the existing farm hero asset.
- API/security: `app/main.py`, `app/images.py`, `app/notify.py`, `app/config.py`, `app/admin.py`, and `app/mongo_store.py`.
- Deployment-only work: configure Atlas and its database user/network access, set HTTPS and Turnstile values, audit the resolved dependency tree, choose a shared rate limiter if scaling beyond one worker, import legacy records, and obtain an independent Claude review.
