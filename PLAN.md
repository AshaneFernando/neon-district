# Calder Run: build plan

Status: **M7 built, awaiting tests on real phones and a Mac** (browser-only scope approved 2026-12-29).
Date: 2026-12-29

*Calder Run* is a working title for an open-world action-driving game set in **Port Calder**, a fictional harbour district. You play a courier who takes timed deliveries and street races for cash. A quick web search found no existing game with either name. That is not a trademark clearance, so do one before launch.

---

## 1. Scope and decisions

This is a **browser-only game** for desktop and mobile browsers, installable as a PWA. There are no app store builds. The code stays structured so a Capacitor wrapper could be added later (section 3.6).

**Test targets:** Chrome, Edge, Firefox and Safari on desktop; Chrome on Android; Safari on iOS.

| Topic | Decision |
|---|---|
| Host cheating | Accepted limit for private, join-by-code rooms |
| Host leaves the room | Host migration is included (section 4.6) |
| Chat and voice consent | One combined screen, shown before chat or voice is first enabled: age confirmation plus chat terms. Chat and voice stay off for under-13s. |
| Safety | Mute, block, report and a text chat filter are included |
| Multiplayer cash | Starts at 0 per room session; solo cash is saved locally, because without accounts any saved balance could be edited |
| Phone hosting | Measured in M3 |

---

## 2. What cannot be done exactly as written

| Requirement | Problem | Proposal |
|---|---|---|
| "Never trust the client" | The host is also a player's browser. Every other client can be validated, but **a modified host can cheat**. | Accept for private, code-only rooms. The simulation has no DOM or rendering dependency, so it could move to a dedicated server later. |
| Prove 30 fps on a 3-year-old phone | I have no physical phone. Desktop throttling does not reproduce a mobile GPU or its heat limits. | I build an in-game benchmark that exports results. You run it on real devices in M7. |
| Verify voice quality | Automated tests can prove audio flows, mutes and attenuates, not that it sounds good or has no echo | I automate the first part. You do a two-device listening test in M5. |
| All assets from three CC0 libraries | The M1 audit found pistol, punch, sword, hit, death, driving and sitting clips, but **no kick, rifle or car-door clips**. | Fill those gaps with original keyframed animation and Web Audio synthesis, listed in ASSETS.md as original work. |
| Fullscreen on iPhone | iPhone Safari does not offer page fullscreen for games | Adding the game to the home screen runs it without browser bars. |
| Landscape lock in mobile browsers | iPhone Safari does not support orientation lock for web pages | Lock where supported (Android, in fullscreen); a "rotate your device" screen elsewhere. |

---

## 3. Architecture

### 3.1 Repository

```
/client    Vite + Three.js app: rendering, input, UI, audio, WebRTC
/server    Cloudflare Worker + Room Durable Object, D1 migrations
/shared    Message types, binary codecs, simulation rules, tuning constants
/tools     Asset pipeline, city generator, benchmark scripts
/e2e       Playwright tests, including multi-browser rooms
```

npm workspaces. Combat validation, lag compensation and damage live in `/shared` as pure functions, so tests run them without a browser.

### 3.2 Dependencies

Exact versions are pinned in the lockfile.

| Area | Choice |
|---|---|
| Language and build | TypeScript 7.1, Vite 8.4 |
| Rendering | Three.js 0.187, `WebGLRenderer` (`postprocessing` does not support 0.188 yet) |
| Physics | `@dimforge/rapier3d-compat` 0.21 |
| Post-processing | `postprocessing` 6.39 (bloom, SMAA, tone mapping), `n8ao` 2.1 (SSAO) |
| Shadows | Three.js `CSM` add-on |
| Raycasts against static city | `three-mesh-bvh` 0.10 |
| Tests | Vitest 5.1, Playwright 1.66 |
| Deploy | Wrangler 4.177 |
| UI | Plain TypeScript and CSS over the canvas; no UI framework |

### 3.3 Simulation loop

- Fixed 60 Hz step, separate from render rate, with render interpolation.
- Solo play runs the same host code with no peers, so there is one gameplay path, not two.
- Browsers throttle timers in hidden tabs. A small Web Worker drives the host clock so switching tabs does not freeze the room. Mobile suspends the whole app, which host migration covers.

### 3.4 City

- 1,024 m x 1,024 m, split into 8 x 8 chunks of 128 m.
- An authored road plan defines streets, zones and landmarks. Buildings and props are placed in code from a fixed seed, so every player gets an identical city and the layout adds nothing to the download.
- Buildings and vehicles are original models. The CC0 car and building kits are toy-shaped and clash with the realistic surface textures.
- The same file produces the traffic lane graph, pedestrian paths, minimap, spawns, safe zones and pickups.
- Four areas: container docks, market streets, mid-rise centre, hillside housing.
- Chunk visuals stream by distance, at most one per frame. Every solid exists from the start, so nobody can fall through a late chunk, including players far from the host.

### 3.5 Look

Stylised low-poly with PBR materials, HDRI skies and strong time-of-day colour. This suits the CC0 libraries, keeps downloads small and avoids mixing realistic and cartoon assets. The day/night cycle blends between sky captures and drives sun, fog, street lamps and headlights.

### 3.6 PWA, and keeping Capacitor possible

- Web manifest, icons, fullscreen display and landscape orientation, from M1. A service worker for installability and cached assets arrives in M3, because it needs HTTPS to test on phones.
- The service worker caches content-hashed files only. A new release never mixes with old files.
- Browser-specific features (fullscreen, orientation, storage, vibration) sit behind one `platform` module, and the API base URL is configurable. Those are the only places a native wrapper would need to change.

---

## 4. Multiplayer

### 4.1 Topology

```
            Worker + Room Durable Object
      (room codes, signaling, TURN credentials)
             | WebSocket to each player
   +---------+---------+
 Host ===== Client A ===== Client B
   \\=======================//
   === one peer connection per pair: voice + data channels
   Game data flows only between each client and the host
```

- Full mesh: up to 7 peer connections per player, 28 per room. Voice goes direct between players.
- Game data uses only host links. The other links' data channels stay idle, ready for host migration.
- Two channels per link: `state` (unordered, no retransmits) for inputs and snapshots, `events` (reliable, ordered) for chat, kills, inventory and joins.

### 4.2 Worker and Durable Object

| Endpoint | Purpose |
|---|---|
| `POST /api/rooms` | Create a room and return a 6-character code (ambiguous characters removed) |
| `GET /api/rooms/:code/ws` | Join and signal over WebSocket |
| `POST /api/rooms/:code/turn` | Issue TURN credentials to a joined player with a valid session token |
| `POST /api/reports` | Store a player report in D1 |

- One SQLite-backed Durable Object per room, using the WebSocket Hibernation API. Per-player state goes in socket attachments (16 KiB limit), so it survives hibernation.
- An alarm deletes empty rooms.
- The Durable Object only accepts signaling from joined peers, caps message size and rate, and enforces 8 players.
- Room creation, joins, TURN and reports are rate limited.

### 4.3 TURN

The Worker calls Cloudflare's `generate-ice-servers` endpoint with a secret key. Clients receive only a short-lived username and password: 2-hour lifetime, refreshed before expiry. There is no kick feature yet, so nothing is revoked early.

### 4.4 Sync

| Item | Value |
|---|---|
| Client input | 30 Hz, each packet repeating the last 8 ticks, so three packets in a row can be lost |
| Host snapshots | 20 Hz, quantised binary, changes only, nearby entities prioritised |
| Remote entities | Rendered about 100 ms in the past, interpolated |
| Own character | Predicted locally, replayed from the last acknowledged input |
| Own vehicle | Predicted in local Rapier; each snapshot fixes a quarter of the error, and errors over 5 m snap |

Rough worst case: 72 entities x 18 bytes x 20 Hz x 7 clients is about **1.5 Mbps host upload** before delta compression and interest filtering. The M3 target is under 1 Mbps. **Measured in M3: 0.42 Mbps with 8 people driving**, before AI traffic.

### 4.4.1 M3 results

| Check | Result |
|---|---|
| 8 real browsers in one room, then the host leaves | Passes |
| 150 ms round trip and 3% loss | Passes; own-car corrections stayed around 1 cm |
| Host page frozen for 12 seconds | Replaced, then rejoins as a client |
| Hosting 7 simulated drivers on the development laptop | 35 to 60 fps on Medium over three runs, 1.3 to 3.2 ms of simulation per frame |
| Hosting on a phone | **Not measured.** Needs a real phone: Menu, then Test hosting |
| Safari | **Not tested.** The WebKit test build for Windows has no WebRTC |

### 4.5 Combat validation on the host

A client sends "I fired weapon W at time T, aiming in direction D". It never sends a hit or a damage value. The host then:

1. Checks the shooter is alive, armed, not passive, not in a safe zone and not spawn-protected.
2. Checks fire rate, reload state and ammo against its own records.
3. Checks that the shot origin matches the host's position for that player.
4. Clamps T to at most 250 ms ago, and rewinds other players and vehicles to that time.
5. Casts the ray against the static city and rewound hitboxes, for line of sight and range.
6. Applies spread, falloff, armour and damage, then broadcasts the result.

Melee uses the same path with a short swept volume. The client shows muzzle flash and recoil at once, but hit markers and damage appear only when the host confirms.

Trade-off: with lag compensation, a player can occasionally be hit just after reaching cover. The 250 ms cap limits this.

**As built in M4:** the client sends only buttons, view direction and the host tick it was looking at. There is no "I fired" message, so rate of fire, ammunition and shot origin cannot be forged. Safe zones are 14 m around each spawn point.

| Check | Result |
|---|---|
| Sending input ten times too fast | No extra shots |
| Empty gun, or a weapon not owned | Nothing fires |
| Claiming to see an old position | Rewind stops at 250 ms, so the shot misses |
| Sending damage, knockouts, scores or a player state | Ignored |
| Aiming at a running player where they are shown, 150 ms and 3% loss | More than 60% of automatic fire hits |
| Shooting through walls, beyond range, into safe zones, at passive or protected players | No damage |
| Host leaves in the middle of a fight | Health, armour, ammunition, cash and the fighting setting carry over |

Crashing a car can hurt its driver but never knocks them out. This stops ramming from getting around passive mode and safe zones. A player hosting the room could still cheat, which was accepted for private rooms.

### 4.6 Host migration (D5)

The host sends a compact recovery state to all peers every 2 seconds: scores, cash, health, inventory, missions and time of day. If the host disappears, the Durable Object names the connected player with the best reported link as the new host. Expected effect: a pause of a few seconds, with traffic and pedestrians respawned. The old host can rejoin as a client.

---

## 5. Gameplay

**Vehicles:** compact hatchback, sports coupe, delivery van. Custom ray-cast suspension on Rapier rigid bodies, with arcade grip, drift, handbrake and air control. Damage reduces performance, then disables the vehicle.

**AI:** traffic follows the lane graph with junction rules, braking and stuck recovery. Pedestrians walk paths, avoid cars and flee danger. Armed rival couriers provide combat against AI. The host simulates AI only near players, about 24 vehicles and 40 pedestrians at most, scaled down when a phone hosts.

**As built in M6:** a desktop host runs up to 20 cars and 40 pedestrians, Low graphics 15 and 26, and a phone 12 and 20. The host can halve this or turn it off in the menu. On the test laptop (Intel Arc graphics, Medium) the built-in hosting check gives 60 fps, 1.3 ms of simulation per frame and 0.59 Mbps upload with 8 simulated players.

**Missions:** a data-driven system with at least 6 deliveries and 4 races. Deliveries vary by time limit, fragile cargo and rival interference. Races use checkpoints and support multiple players.

**Combat starting values** (tuned in playtests):

| Weapon | Damage | Rate | Range | Magazine |
|---|---|---|---|---|
| Punch / kick | 8 / 14 | 2.5 / 1.2 per s | 1.5 / 1.8 m | n/a |
| Bat | 25 | 1.1 per s | 2.2 m | n/a |
| Pistol | 18 | 4 per s | 60 m | 12 |
| Rifle | 14 | 9 per s | 120 m | 30 |

Health is 100, regenerating slowly after 6 seconds without damage, up to 50. Armour adds up to 100. Respawn takes 5 seconds, then 3 seconds of protection that ends early if you attack. Passive mode has a switching delay so it cannot be used to escape a fight.

**Violence style:** no blood. Impacts show dust and stars. Knocked-out characters ragdoll, then fade.

---

## 6. Voice

- Every connection has a place for voice from the start, carrying nothing. The microphone is attached when a player turns voice on, and permission is requested only then. Voice starts off in every new room. Denial leaves everything else working.
- Opus at about 32 kbps with echo cancellation, noise suppression and auto gain. Mesh upload is about 7 x 40 kbps = **280 kbps** (measured in M5: 35 to 42 kbps per listener while talking, nothing otherwise).
- **Proximity:** each remote stream runs through a gain node and a `PannerNode` at the speaker's position. Full volume within 4 m, silent beyond 40 m. Senders also stop transmitting to players out of range, saving data and preventing eavesdropping by a modified client.
- **Room channel:** same stream, no panner. The sender signals the active channel.
- **Mute** is local, and asks the other side to stop sending. **Block** also hides text chat and stops your audio being sent to that player.
- Audio unlocks on first gesture. Device changes swap the track without reconnecting. Dropped links use ICE restart.
- **Reports** store room ID, player IDs, reason and time. No audio is recorded.

Known risk: browser echo cancellation can be weaker when voice is played through Web Audio, especially on phone speakers. Push-to-talk is the default, and a setting turns off direction and keeps only volume, for devices that echo.

---

## 7. Performance and download

| | Low | Medium | High |
|---|---|---|---|
| Target | 3-year-old phone, 30 fps | Mid-range desktop, 60 fps | Strong desktop, 60 fps |
| Render scale | 0.6-0.75, dynamic, up to 1 on fast devices | 1.0, dynamic | Up to 1.5 |
| Shadows | 1 map, near only | 3 cascades | 4 cascades |
| Post-processing | Tone mapping | + bloom, SMAA | + SSAO |
| View distance | 250 m | 500 m | 900 m |
| Draw calls | under 150 | under 400 | under 800 |
| Triangles | under 200k | under 700k | under 1.5M |

**Measured in M6, with traffic and people:** High stays under 800 draw calls and 1.5M triangles, and an automated test checks this. Low was over its budget in busy streets then, at 115 to 192 draw calls and 227k to 279k triangles.

**Measured in M7:** Low now needs 75 to 141 draw calls and 62k to 105k triangles in the same streets, and an automated test checks its budget. Distant cars and trees use simpler shapes, small models are single meshes, and only nearby things cast shadows. On the development laptop (Intel Arc graphics) the built-in speed test gives 60 fps, the screen's limit, on Low at phone size and on Medium and High at 1920x1080.

| Real device | Speed test | Hosting test |
|---|---|---|
| Android phone, about 3 years old | **Not measured** | **Not measured** |
| iPhone, Safari | **Not measured** | **Not measured** |
| Mac, Safari | **Not measured** | **Not measured** |

**Browsers:** automated tests drive Chrome, Edge and Firefox on Windows, Chrome with the screen of an Android phone, and Safari's engine at desktop and iPhone size. They do not replace the real devices above.

Preset choice uses device hints and a short GPU test on first launch, then adjusts if frame time drifts. Players can override it.

**Initial download budget, 30 MB:** code 1.5, Rapier 1, characters and animation 5, vehicles 3, first chunks 9, sky 2, audio 4, UI 1. That is 26.5 MB, leaving 3.5 MB spare. `npm run build` fails if the total passes 30 MB.

**Pipeline:** source models go through glTF-Transform for deduplication, LODs, meshopt geometry and KTX2 textures. KTX2 encoding uses an npm package, so no extra software is needed. I use meshopt rather than Draco because it also compresses animation and decodes faster.

---

## 8. Deployment

- One Worker serves the client as static assets and the API, so no CORS is needed.
- Static assets are limited to 25 MiB per file. Every current file is far smaller, so R2 is not used yet. It will be added with the first file that needs it.
- `staging` and `production` have separate Durable Objects, D1 databases and TURN keys.
- `npm run deploy` targets staging. Production needs `npm run deploy:production`, so it cannot happen by accident.

**Running cost at small scale**

| Service | Cost basis |
|---|---|
| Workers, Durable Objects | Free plan covers early testing: 100,000 requests a day, and 20 incoming WebSocket messages count as 1 request |
| R2 | 10 GB stored free, no egress charge |
| TURN | $0.05 per GB sent to clients. Voice and game traffic for a full 8-player room is about 3.7 Mbps, or 1.7 GB an hour, so roughly **$0.08 per room-hour** if one side of every link is relayed and up to double if both are. Rooms that connect directly cost nothing. |

---

## 9. Milestones

Each one ends with a runnable build, passing tests, a commit and a manual test list. I stop for your feedback after each.

| | Delivers | Done when |
|---|---|---|
| **M1** | Monorepo, rendering, character controller, camera, test scene, asset audit, quality presets, PWA manifest, basic touch input for phone testing | Walk, run and jump on slopes and stairs; asset gaps listed |
| **M2** | City, chunk streaming, 3 vehicles, enter/exit, day/night | Drive across the whole city with no visible gaps or falls |
| **M3** | Worker, rooms, WebRTC, TURN, prediction, text chat with consent screen and filter, host migration, service worker, phone-hosting benchmark, staging deploy | 8 automated browsers share a room; playable at 150 ms latency and 3% loss; room survives host exit; phone-hosting numbers recorded |
| **M4** | All combat, pickups, passive mode, safe zones, kill feed, scoreboard | Forged hits, rapid fire, ammo and range cheats are rejected in tests |
| **M5** | Both voice channels, controls, mute, block, report | Audio flow tests pass; your two-device check passes |
| **M6** | Missions, traffic, pedestrians, rivals, full HUD, minimap, sound, gamepad, settings | All 10 missions can be completed solo and in a room |
| **M7** | Full touch controls, aim assist, safe areas, PWA polish, performance pass | Frame-rate targets met on real test devices; all six target browsers checked |

### Testing

- **Unit:** codecs, damage, fire rate, ammo, rewind, line of sight, safe zones, cash, mission state.
- **Hostile client:** malformed, replayed, oversized and forged messages against the host and Worker.
- **Worker:** room lifecycle, hibernation, rate limits, TURN issuing, reports.
- **End to end:** several browser contexts in one room, with simulated latency and loss.

---

## 10. Safety features

| Feature | Where |
|---|---|
| Combined age and chat-terms screen | M3 |
| Text chat filter | M3 |
| Block and report, for text chat | M3 |
| Mute, block and report, for voice | M5 |
| Short privacy page covering voice, chat and reports | M5 |

Reports go to D1 with a review script. **Someone must actually read them.** Rooms are join-by-code only, with no random matchmaking.

---

## 11. Risks

| Risk | Likelihood | Impact | Response |
|---|---|---|---|
| Phone cannot host 8 players plus AI at 30 fps | High | High | Prefer desktop hosts, reduce AI on mobile hosts, measure in M3 rather than waiting for M7 |
| iOS memory limits crash the page | Medium | High | Compressed textures, strict chunk unloading, a memory budget from M2 |
| Vehicle prediction feels jittery | Medium | High | Prototype early in M3; fall back to client-smoothed vehicles with host checks |
| Voice echo or routing problems on iOS | Medium | Medium | Push-to-talk default, volume-only fallback, real-device test in M5 |
| Restrictive networks block WebRTC | Medium | Medium | TURN over TLS on port 443; clear connection error messages |
| Kenney's site refuses scripted downloads | Certain | Low | Use Kenney's official GitHub kits; download other packs by hand if needed |
| Mixed CC0 packs look inconsistent | Medium | Medium | Shared palette and materials applied in the pipeline |
| Safari behaves differently from the automated WebKit build | Medium | Medium | Real Safari checks at each milestone |
| Resemblance to existing games | Low | High | Original names, map, characters, UI and mission text; no imitation of Rockstar branding or layout |

---

## 12. Needed from the project owner

| Before | Item |
|---|---|
| M3 | Cloudflare account, `wrangler login`, and a TURN key |
| M3 | A phone, for the hosting benchmark |
| M5 | Two devices with microphones |
| M7 | At least one iPhone and one Android phone, ideally about 3 years old, and a Mac for desktop Safari |

---

## Sources

Checked 2026-12-29.

- Cloudflare: [TURN](https://developers.cloudflare.com/realtime/turn/), [TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/), [Durable Object WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), [Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- Quaternius: [Animation Library](https://quaternius.com/packs/universalanimationlibrary.html), [Animation Library 2](https://quaternius.com/packs/universalanimationlibrary2.html)
