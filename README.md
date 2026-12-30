# Calder Run

An open-world driving and courier game for desktop and mobile browsers, set in the fictional district of Port Calder. See [PLAN.md](PLAN.md) for the design and milestones, and [ASSETS.md](ASSETS.md) for asset licences.

**Status:** M3, multiplayer rooms for up to 8 players with text chat, on top of the M2 city and vehicles.

**Play it:** https://ashanefernando.github.io/neon-district/ (solo only until it is connected to a server, see [DEPLOY.md](DEPLOY.md))

## Run it

Needs Node.js 22.12, 24, or 26 and later.

```
npm install
npm run dev          # http://localhost:5173, with a local multiplayer server
npm run dev:phone    # also prints an address for phones on the same Wi-Fi
```

## Commands

| Command | Does |
|---|---|
| `npm run build` | Production build, and fails if the download passes 30 MB |
| `npm run preview` | Serves the production build and the server on port 4173 |
| `npm run deploy` | Builds and deploys to staging. See [DEPLOY.md](DEPLOY.md). |
| `npm test` | Unit, physics, network and server tests. Needs a build first. |
| `npm run test:e2e` | Browser tests, against the last build. Run `npx playwright install firefox webkit` once first; Chrome and Edge must be installed. |
| `npm run typecheck` | TypeScript checks |
| `npm run assets` | Rebuilds `client/public/assets` from the CC0 sources |

## Controls

| | Keyboard and mouse | Touch |
|---|---|---|
| Move | WASD or arrows | Left thumb |
| Look | Mouse | Right thumb |
| Sprint | Shift | Push the stick to its edge |
| Walk | C (toggle) | Push the stick gently |
| Jump | Space | Jump button |
| Enter or leave a car | F | Drive / Exit button |
| Accelerate, brake, steer | WASD or arrows | Left thumb |
| Handbrake | Space | Brake button |
| Chat, in a room | T or Enter | Chat button |
| Menu | Esc | Menu button |

## Multiplayer

Choose **Play with friends**, create a room, and send the invite link. To try it alone, open the link in a second window. One player's browser is the host. If the host leaves, another player takes over.

Add `?debug&lag=65&jitter=20&loss=3` to imitate a poor connection.

Add `?debug` to the address to expose the running game as `window.calder` in the console.
