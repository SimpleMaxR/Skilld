# Optional: Cloudflare Workers + D1

This is an alternate serverless backend for Skilld. The primary path is the Go
`skilld-server` binary (Docker on a server, or a native desktop install).

```bash
# from repo root
npm run build:web
cd extras/cloudflare
npx wrangler d1 execute skilld-db --remote --file=./schema.sql
npx wrangler deploy
```
