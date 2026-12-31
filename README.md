# Calder Run

An open-world driving and courier game for desktop and mobile browsers, set in the fictional district of Port Calder. See [PLAN.md](PLAN.md) for the design and milestones, and [ASSETS.md](ASSETS.md) for asset licences.

**Status:** M8, the Android and iOS apps, is in progress. M7, phones and speed: full touch controls, installing and playing offline, cheaper drawing and a built-in speed test, on top of 10 missions, a living city, voice chat, combat and rooms for up to 8 players. Speed on real phones is still to be measured.

**Play it:** https://ashanefernando.github.io/neon-district/ (solo only until it is connected to a server, see [DEPLOY.md](DEPLOY.md))

## Run it

Needs Node.js 24, or 26 and later.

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
| `npm run build:app` | Builds the game for the phone apps, using the staging server. Add `-- --production` for a store release. |
| `npm run app:android`, `npm run app:ios` | The same, then updates the Android Studio or Xcode project in `mobile`. The iOS one needs a Mac. |
| `npm test` | Unit, physics, network and server tests. Needs `npm run build` first. |
| `npm run test:e2e` | Browser tests, against the last `npm run build` and `npm run build:app`. Run `npx playwright install firefox webkit` once first; Chrome and Edge must be installed. |
| `npm run typecheck` | TypeScript checks |
| `npm run assets` | Rebuilds `client/public/assets` from the CC0 sources |

## Controls

| | Keyboard and mouse | Touch | Gamepad (Xbox names) |
|---|---|---|---|
| Move | WASD or arrows | Left thumb | Left stick |
| Look | Mouse | Right thumb | Right stick |
| Sprint | Shift | Push the stick to its edge | Click the left stick |
| Walk | C (toggle) | Push the stick gently | Push the stick gently |
| Jump | Space | Jump button | A |
| Start, join or retry a job | E | Start button | D-pad up |
| Enter or leave a car | F | Drive / Exit button | Y |
| Accelerate, brake, steer | WASD or arrows | Go and Brake pedals, left thumb steers | Right trigger, left trigger, left stick |
| Handbrake | Space | Drift button | A |
| Attack or fire | Left click | Fire button (drag to keep aiming) | Right trigger |
| Aim | Hold right click | Aim button (toggle) | Left trigger |
| Kick | V | Kick button | B |
| Reload | R | Reload button | X |
| Weapons | Tap Q, point and click. Or hold Q and point, 1 to 4, or scroll | Tap Weapon, or slide from it towards one and let go | Hold LB and point, or RB |
| Scores, in a room | Hold Tab | Scores button | Hold Back |
| Passive mode | P, or the menu | Menu | Menu |
| Chat, in a room | T or Enter | Chat button | None |
| Talk, with voice on | Hold B. With an open microphone, B mutes and unmutes | Hold Talk, or tap Mute | Hold D-pad down |
| Who hears you | N, or the menu | Menu | Menu |
| Menu | Esc | Menu button | Start. In menus: D-pad or stick, A, B |

**Touch settings**, in the menu on phones and tablets: button size, a left-handed layout, vibration, aim help, saving battery at 30 frames per second, and pedals. With pedals off, one thumb steers and accelerates.

## Phones

- **Install:** choose **Install** on the first screen or in the menu, in Chrome and Edge. On an iPhone or iPad, use Safari's Share button, then *Add to Home Screen*.
- **Offline:** the whole game is saved after the first visit, unless the browser is set to save data. Solo play then works without a connection.
- **Speed:** Menu, then **Test speed**, shows six hard places in 36 seconds and gives a result to copy. **Test speed for 5 minutes** also shows whether the phone slows down as it warms up. Neither works in a room.

**Apps:** GitHub builds the Android and iOS apps from every push that changes them. [STORE.md](STORE.md) covers testing, signing and the store listings.

## Jobs

Yellow diamonds on the map are deliveries, blue ones are races. Go to one and press **E**. The menu lists all ten, with your best result, and **Show the way** draws a route to any of them.

- **Deliveries** pay more the faster you are. *Glass Act* loses money with every bump, *Top of the Hill* needs the van, and rivals wait along *Contested Goods*.
- **Races** are against three drivers. In a room, friends have 12 seconds to join at the start line, and take the rivals' places.
- After a failure, press **E** within 20 seconds to try again from the start.

Traffic and pedestrians can be reduced or turned off in the menu. In a room, the host's setting counts for everyone.

## Multiplayer

Choose **Play with friends**, create a room, and send the invite link. To try it alone, open the link in a second window. One player's browser is the host. If the host leaves, another player takes over.

**Voice:** in a room, open the menu and choose **Turn voice on**. The browser asks for the microphone then, never before. *People nearby* fades with distance and reaches 40 m. *Everyone in the room* reaches all players. You can mute, block, report or change the volume of each player in the menu. If the microphone is refused you can still listen. To test two windows on one computer, use headphones. Phones need the https address, because browsers block microphones on plain local addresses.

[Privacy page](client/public/privacy.html): keep it accurate if you change what is stored.

Add `?debug&lag=65&jitter=20&loss=3` to imitate a poor connection.

Add `?debug` to the address to expose the running game as `window.calder` in the console.
