# Calder Run

An open-world driving and courier game for desktop and mobile browsers, set in the fictional district of Port Calder. See [PLAN.md](PLAN.md) for the design and milestones, and [ASSETS.md](ASSETS.md) for asset licences.

**Status:** M2, the city district with day and night, and three vehicles to drive.

**Play it:** https://ashanefernando.github.io/neon-district/ (rebuilt on every push to `main`)

## Run it

Needs Node.js 22.12, 24, or 26 and later.

```
npm install
npm run dev          # http://localhost:5173
npm run dev:phone    # also prints an address for phones on the same Wi-Fi
```

## Commands

| Command | Does |
|---|---|
| `npm run build` | Production build, and fails if the download passes 30 MB |
| `npm run preview` | Serves the production build on port 4173 |
| `npm test` | Unit and physics tests |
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
| Menu | Esc | Menu button |

Add `?debug` to the address to expose the running game as `window.calder` in the console.
