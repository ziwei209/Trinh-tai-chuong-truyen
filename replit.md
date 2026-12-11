# Chapter Zip

A Vietnamese web app that uses Playwright Chromium to collect chapter images and download individual or combined ZIP archives.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server
- `pnpm --filter @workspace/chapter-zip run dev` — run the web app
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)
- Browser automation: Playwright with Replit's system Chromium

## Where things live

- `artifacts/chapter-zip/` — Vietnamese React interface for entering chapters and downloading ZIPs
- `artifacts/api-server/src/lib/chapter-downloads.ts` — Playwright scraping, URL safety checks, temporary job state, and ZIP creation
- `artifacts/api-server/src/routes/downloads.ts` — download job and archive endpoints
- `lib/api-spec/openapi.yaml` — API source of truth

## Architecture decisions

- Use one active Chromium job at a time to limit memory use in a single Replit instance.
- Store job progress in memory and downloaded images under the OS temp directory; jobs and ZIPs expire after one hour.
- Restrict browser and image requests to public HTTP/HTTPS destinations to prevent private-network access.
- Prefer Replit-managed Chromium to avoid missing shared libraries in the bundled Playwright browser.

## Product

- Add up to 20 chapter URLs, including pages that insert images with JavaScript or lazy loading.
- Follow job progress, cancel a running job, and download per-chapter or combined ZIPs.
- Infer the story title from the page when possible, fall back to the URL, and derive chapter names from the URL; keep names editable.
- Supports raster images and SVG; only use pages and media the user owns or is authorized to save.

## User preferences

- The app should run directly on Replit.

## Gotchas

- Restart `artifacts/api-server: API Server` after backend changes.
- Job state and downloaded files are temporary and do not survive an API-server restart.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
