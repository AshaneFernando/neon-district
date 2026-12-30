# Deploying Calder Run

One Cloudflare Worker serves both the game and its server. You need a free Cloudflare account.

There are two copies: **staging** for testing and **production** for players. They share nothing.

## 1. First deploy

Run these from the project folder.

```
npm install
npx wrangler login
npm run deploy
```

- `wrangler login` opens your browser and asks you to approve access.
- The first deploy may ask you to choose a `workers.dev` name for your account.
- It creates the staging database. Later deploys find it by name.
- A new `workers.dev` name shows a security error for the first few minutes, until its certificate is ready.
- The address of the game is printed at the end, such as `https://calder-run-staging.<your-name>.workers.dev`.

Rooms work now for most home networks. Step 2 is what makes them work on strict networks.

## 2. Relay (TURN) key

Some mobile, school and office networks block direct connections. A relay fixes that.

1. In the Cloudflare dashboard, open **Realtime**, then **TURN Server**, and create a key named `calder-staging`.
2. Store both values. Each command asks for the value, so it never appears in your command history:

```
npx wrangler secret put TURN_KEY_ID --env staging
npx wrangler secret put TURN_KEY_API_TOKEN --env staging
```

Never put these values in a file, a commit or a chat. Players only ever receive a login that expires after 2 hours.

Relayed traffic costs $0.05 per GB after any free allowance. Set a billing alert under **Notifications**.

To test relay keys on your own computer, copy `.dev.vars.example` to `.dev.vars` and fill it in. Git ignores that file.

## 3. Production

```
npm run deploy:production
npx wrangler secret put TURN_KEY_ID --env production
npx wrangler secret put TURN_KEY_API_TOKEN --env production
```

Use a separate TURN key, so either one can be replaced without affecting the other.

## 4. Your own domain

1. In the dashboard, choose **Add a domain** and follow the steps to move its name servers to Cloudflare. This can take a few hours.
2. In `wrangler.jsonc`, inside `env.production`, add:

```jsonc
"routes": [{ "pattern": "play.example.com", "custom_domain": true }]
```

3. Run `npm run deploy:production`. Cloudflare creates the DNS record and certificate.

## 5. Optional: multiplayer on the GitHub Pages copy

GitHub Pages can only serve files, so that copy is solo only unless it is told where the server is.

1. Add its address to `ALLOWED_ORIGINS` in `wrangler.jsonc`. Staging already allows this repository's Pages address.
2. On GitHub, open **Settings, Secrets and variables, Actions, Variables** and add `API_BASE` with your staging address, without a slash at the end.
3. Run the **Publish to GitHub Pages** workflow again.

The Pages source must be set to **GitHub Actions** under **Settings, Pages**. Otherwise GitHub replaces the game with the README after every push.

## 6. Player reports

`npm run reports` lists reports from production that nobody has reviewed. **Someone needs to read them.** To mark number 12 as done:

```
npx wrangler d1 execute DB --env production --remote --command "UPDATE reports SET reviewed_at = datetime('now') WHERE id = 12"
```

Voice is never recorded, so a report with the reason `voice` has no evidence of what was said.

Reports contain names and chat messages, and the privacy page promises they are deleted once dealt with, so run this regularly:

```
npx wrangler d1 execute DB --env production --remote --command "DELETE FROM reports WHERE reviewed_at < datetime('now', '-90 days')"
```

## Problems

| What you see | What to do |
|---|---|
| "Multiplayer is not switched on for this copy" | This copy has no server. Use the `workers.dev` address or do step 5. |
| "could not connect directly" | Add the relay key (step 2). |
| A bad release | `npx wrangler rollback --env production` |
| Live error messages | `npx wrangler tail --env staging` |
