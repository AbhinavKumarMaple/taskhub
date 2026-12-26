# Taskhub

A hosted task tracker for one person and the AI chats working for them: a Kanban board, task details with
acceptance criteria and Definition of Done, drafts, milestones, documents, decisions, canvases, statistics and
an activity log. It runs on Next.js with Postgres, so it deploys to Vercel.

Work is split into **Spaces**. Each Space has a key (`sk_…`). A chat connects with the shared agent token and
can only see the Spaces whose keys it passes. Give a chat another Space's key to let it see that work too.
You, the owner, sign into the web app and see every Space.

- Web app: board, lists, task sheet, ⌘K search, light and dark themes.
- REST API under `/api/v1` (see [docs/API.md](docs/API.md)).
- A skill any AI can install from the site: `GET /api/v1/skill` has the steps, `/api/v1/skill/SKILL.md` and
  `/api/v1/skill/th` are its two files (see [Connect Claude](#connect-claude)).
- MCP server at `/api/mcp` (Streamable HTTP) with 42 tools for chats.
- Canvases: sheets with before and after screenshots, flowcharts and notes, written by chats and edited in the
  app, with share links for people who do not sign in (see [Canvas and share links](#canvas-and-share-links)).
- The full feature contract is [docs/SPEC.md](docs/SPEC.md), and [docs/canvas/SPEC.md](docs/canvas/SPEC.md) for Canvas.

## Run it locally

```bash
npm i
npm run db:seed   # optional: two demo Spaces with tasks, a milestone, a document and a decision
npm run dev       # http://localhost:3100
```

Sign in with the password `dev`. With no `DATABASE_URL`, data lives in an embedded Postgres (PGlite) under
`.data/pglite` and migrations run on first connection; delete that folder to start fresh. Local dev defaults:
`OWNER_PASSWORD=dev`, `AGENT_TOKEN=dev-token`, `SESSION_SECRET=dev-secret`. To use a real Postgres locally, put
`DATABASE_URL=…` in `.env.local` and run `npm run db:migrate` once.

Checks:

```bash
npx tsc --noEmit
npm run lint
npm test            # service, REST and MCP tests on in-memory PGlite
npm run build
npm run smoke:mcp   # needs a running server; TASKHUB_URL and AGENT_TOKEN override the defaults
```

## Deploy to Vercel with Neon

1. Create a Neon project (or add Neon from the Vercel Marketplace) and copy its connection string.
2. Apply the schema from your machine (again after every update that adds a file to `drizzle/`):
   ```bash
   DATABASE_URL="postgres://…" npm run db:migrate
   ```
3. Import the repository in Vercel (framework preset: Next.js).
4. Set these environment variables for Production (and Preview if you use it):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | the Neon connection string (pooled is fine) |
   | `OWNER_PASSWORD` | the password you sign in with, at least 12 characters |
   | `AGENT_TOKEN` | a random string of at least 32 characters; chats send it as `Authorization: Bearer …` |
   | `SESSION_SECRET` | a random string of at least 32 characters used to sign the session cookie |
   | `SHARE_SECRET` | optional: signs canvas share links, at least 32 characters (see [Canvas and share links](#canvas-and-share-links)) |
   | `SHARE_ORIGIN` | optional: a second hostname for share pages, on a different site from the app |

   Generate random values with `openssl rand -base64 32`. In production a missing or too-short variable
   makes the app refuse to serve with a clear error instead of falling back to the dev defaults, and a
   missing `DATABASE_URL` is an error rather than a silent switch to local files.
5. Deploy, open the site and sign in. Ten wrong passwords from one address lock sign-in for that address
   for 15 minutes. Changing `OWNER_PASSWORD` (or `SESSION_SECRET`) and redeploying signs out every browser.
6. Add the firewall rate rule for share links (see [Canvas and share links](#canvas-and-share-links)).
7. Optional: `DATABASE_URL="postgres://…" npm run db:seed` for demo data.

## Canvas and share links

A canvas (`CV-3`) is a sheet for before and after screenshots, flowcharts, notes and charts. Chats write to it
over REST or MCP, and you edit it in the app under **Canvases**. A share link (`/share/<token>`) opens one canvas
without signing in, to view or to edit, until it expires or you revoke it. The contract is
[docs/canvas/SPEC.md](docs/canvas/SPEC.md).

Two optional environment variables:

| Variable | Value |
|---|---|
| `SHARE_SECRET` | signs share link tokens; at least 32 characters in production. Not set: the key is derived from `SESSION_SECRET` |
| `SHARE_ORIGIN` | a second hostname for share pages, e.g. `https://<second-name>.vercel.app`, pointing at the same deployment |

**`SHARE_SECRET` and the kill switch.** A share URL holds a link id and a signature made with this secret. The
database stores only the id.

- A changed secret ends every share URL in circulation at once: the old signatures no longer match, and a
  request with one is refused before any database query. This is the kill switch when links are being abused.
- The link rows stay. Open the Share dialog of a canvas afterwards and each link that was not revoked or
  expired shows a new working URL, with its mode, label and expiry unchanged. Send that URL to the people who
  should still have access. To end a single link, revoke it instead.
- Without `SHARE_SECRET`, changing `SESSION_SECRET` does the same to every link, as well as signing out every
  browser. Set `SHARE_SECRET` if you want to rotate the two apart.
- Changing `OWNER_PASSWORD` leaves share links alone.

**`SHARE_ORIGIN` must be a different site.** With it set, share pages are served only on that hostname, so the
owner's session cookie is never sent to a page that shows content written by guests. The two hostnames must not
share a registrable domain. Two `*.vercel.app` names qualify, because `vercel.app` is on the public suffix list.
`share.example.com` beside `app.example.com` does not: that is the same site, and the cookie would be sent. The
server answers a `config` error when the two hosts are equal or one is a subdomain of the other, and it cannot
check the rest of the rule, so check it yourself. On the app's hostname `/share/*` then redirects to
`SHARE_ORIGIN`, and on the share hostname everything except `/share/*`, `/api/share/*` and static files answers
404, the API and the MCP endpoint included. Without `SHARE_ORIGIN` everything runs on one origin.

**Deploy step: a firewall rate rule.** Add a rule on the host that limits `/share/*`, `/api/share/*` and
`/_next/image` to 120 requests a minute per IP address. Anyone who holds a share URL can call the server with
it, even after the link is revoked, and this rule is the only limit that acts before a function runs. The app's
own limits (240 weighted requests a minute per link on each server instance, upload and image transfer caps per
link) come after it. Whether a given hosting plan includes such a rule, or a second hostname for `SHARE_ORIGIN`,
has not been checked: look before you rely on either.

**Share URLs reach the host's logs.** The token is part of the URL path, so it shows in the host's request logs
and in the browser history of whoever opens it. The app's own logs and the activity log never hold a token.
Give links an expiry and revoke the ones you no longer need.

## Connect Claude

Open **Connect** in the app: it shows the commands with your host filled in and the token behind a reveal
button. For Claude Code:

```bash
claude mcp add --transport http taskhub https://<host>/api/mcp --header "Authorization: Bearer <AGENT_TOKEN>"
```

Check it with `claude mcp list`. Then, in a chat: "Create a Taskhub Space called *my project* and remember
its key." The chat gets the key back from `space_create` and passes it as `space_key` on later calls (or add
`--header "X-Space-Key: sk_…"` to the command above to pin one chat to one Space). To share work between
chats, copy a key from the **Spaces** page and give it to the other chat. Regenerating a key cuts off every
chat holding the old one, and archiving a Space cuts chats off until you restore it.

For Claude Desktop (or any client that only runs local MCP servers), bridge with `mcp-remote`, which can send
the header:

```json
{
  "mcpServers": {
    "taskhub": {
      "command": "npx",
      "args": ["mcp-remote", "https://<host>/api/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer <AGENT_TOKEN>" }
    }
  }
}
```

**The skill.** A chat that can run `curl` and save files needs no MCP setup. The top block of the Connect page
is a short message to paste into it: the chat reads the install steps at `https://<host>/api/v1/skill`, saves
`SKILL.md` and the `th` script into its skills folder, and tracks work with them. Both files are served by the
app with your host filled in, and neither holds a token or a key: the chat gets those from the message, as
`TASKHUB_TOKEN` and `TASKHUB_KEY`, or from the macOS Keychain. `th version` tells a chat whether its copy is
behind the site's, and `th update` replaces it. The files live in `src/server/skill/`; change `SKILL_VERSION`
there whenever one of them changes. A chat that cannot save files gets the second block instead, which points
it at the guide at `/api/v1`.

REST works from anything that can send headers; `curl` examples are on the Connect page and in
[docs/API.md](docs/API.md). Prefer the `X-Space-Key` header over the `space_key` query parameter, since URLs
end up in logs.

The Connect page also has the tracking rules text to paste into a global `CLAUDE.md`, so every chat keeps its
tasks up to date the same way, and a short Canvas paragraph to paste beside it.

**claude.ai (web and mobile):** custom connectors there can only use OAuth or no authentication; they cannot
send the `Authorization` header. Taskhub does not offer OAuth yet, so a claude.ai chat cannot connect
directly. Use Claude Code or Claude Desktop (above) for chats that track work in Taskhub.
