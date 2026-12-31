# Putting Calder Run in the app stores

The Android and iOS projects are in `mobile`. Both contain the whole game, so solo play works without a connection. Store rules were checked on 2026-12-31. Check them again before you submit.

## Before you start

These are yours to decide or do.

- [ ] **App ID.** It is `io.github.ashanefernando.calderrun`. **It can never change after the first upload.** To use another, change it in `mobile/capacitor.config.json`, `mobile/android/app/build.gradle` (twice), the Java folder and package name, and the Xcode project (twice).
- [ ] **Name.** *Calder Run* is a working title. Do a trademark search first.
- [ ] **Phone results.** Finish the M7 tests on real phones. Reviewers do play the game.
- [ ] **Production server.** Run `npm run deploy:production` and add its relay key ([DEPLOY.md](DEPLOY.md), step 3). Store builds use `https://calder-run.calder-run.workers.dev`. If you use your own domain, change the address in `tools/build-app.mjs` **before** the first release, because installed apps keep the old one.
- [ ] **Private contact.** The privacy page only offers a public issue page. Add an email address that you read.
- [ ] **Reports.** Someone must read player reports and act on them (`npm run reports`). Both stores expect it for games with chat.
- [ ] **Accounts.** Apple Developer Program (yearly fee) and Google Play Console (one-time fee).

## Try the Android app now

1. On GitHub, open **Actions**, **Build the phone apps**, and the latest run.
2. Download **calder-run-android-test** and unzip it.
3. Copy `app-debug.apk` to the phone and open it. Android asks you to allow installs from that source.

Test builds use the staging server. Each is signed with a temporary key, so delete the old one before you install the next.

## Google Play

### 1. Make an upload key, once

Run this in a private folder outside the project. It asks for a password.

```
keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000
```

Back up the file and its password. Never commit them or paste them into a chat.

### 2. Give GitHub the key

Under **Settings, Secrets and variables, Actions, Secrets**, add:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The key file as text. In PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\upload.jks")) \| Set-Clipboard` |
| `ANDROID_KEYSTORE_PASSWORD` | The password |
| `ANDROID_KEY_ALIAS` | `upload` |
| `ANDROID_KEY_PASSWORD` | The same password |

### 3. Build and upload

1. Run **Build the phone apps** by hand with **Use the production server** ticked.
2. Download **calder-run-android-store**. It contains `app-release.aab`.
3. In Play Console, create the app as a **Game** and upload the file to **Closed testing**.

**Personal accounts created after 13 November 2023** need at least 12 testers who stay opted in for 14 days in a row before Google allows a public release. Find them early.

### 4. Forms

| Form | Answer |
|---|---|
| Privacy policy | `https://calder-run.calder-run.workers.dev/privacy.html` |
| Ads | No |
| App access | Everything is available without an account |
| Target audience | 13 and over. Do not include children, because of chat. |
| Data safety, collected | **Name** and **other in-app messages**, only when a player is reported. For app functionality and safety. Not used for tracking. |
| Data safety, encrypted in transit | Yes |
| Data safety, deletion | Players can ask through the contact on the privacy page |
| Voice | Goes directly between players and is never stored. Check Google's current wording on data that passes between users before you answer. |
| Content rating | Declare cartoon-style violence without blood, and that players can talk to each other |

## App Store

Needs a Mac with Xcode 27, or a cloud Mac. GitHub already proves on every push that the app compiles, but it does not sign or upload it.

1. On the Mac, run `npm ci`, `npm run build:app -- --production`, then `npm run sync:ios -w mobile`.
2. Open `mobile/ios/App/App.xcodeproj`. Under **Signing & Capabilities**, choose your team.
3. Under **General**, set the version to match `package.json`, and raise the build number for each upload.
4. In App Store Connect, create the app with the same app ID.
5. In Xcode, choose **Product, Archive**, then **Distribute App**. Test it with TestFlight before you submit.

| Form | Answer |
|---|---|
| Category | Games: Action, and Racing |
| Privacy policy | As above |
| Support address | Your contact page. It must work. |
| App privacy | **Name** and **Other User Content**, linked to the user, for app functionality, not tracking. This matches `PrivacyInfo.xcprivacy`. |
| Encryption | Only standard encryption. The app already declares this. |
| Age rating | Declare infrequent or mild cartoon violence, and user chat |

**Notes for the reviewer** (paste this in):

> No account is needed. Choose Play for the full solo game, which works offline. For multiplayer, choose Play with friends and create a room on one device, then enter its code on a second one. There is no matchmaking with strangers: rooms can only be joined with a code. Before chatting, players confirm they are 13 or over and accept the rules. Messages are filtered, and any player can be muted, blocked or reported from the menu. The microphone is requested only when voice chat is turned on.

## Listing

**Short description** (80 characters at most)

> Race, deliver and explore a harbour city. Play solo offline or with 7 friends.

**Full description**

> Port Calder never waits. Take the van up the hill, thread a sports coupe through the docks, and get the parcel there before the clock runs out.
>
> - Ten jobs: timed deliveries and street races, with rivals in the way
> - An open city with traffic, pedestrians, day and night
> - Three vehicles that drift, jump and take damage
> - Private rooms for up to 8 players, with text and voice chat
> - Play solo without a connection
> - Touch controls you can resize, plus gamepad support
> - No adverts, no purchases, no accounts

**Apple keywords** (100 characters at most): `driving,racing,courier,delivery,open world,city,cars,drift,multiplayer,friends,offline,arcade`

### Pictures

| Picture | Size | Status |
|---|---|---|
| Google Play icon | 512 x 512 | `mobile/store/google-play-icon.png` |
| Google Play banner | 1024 x 500 | `mobile/store/google-play-banner.png` |
| App icons and launch screens | All | In both projects. `node tools/build-icons.mjs` redraws them. |
| iPhone screenshots | 2868 x 1320 | To do, on a real device |
| iPad screenshots | 2752 x 2064 | To do, on a real device |
| Android phone screenshots | 1920 x 1080 | To do, on a real device |

From April 2027, Apple also requires iPhone Duo screenshots for apps built with the iOS 27.1 SDK or later.

## Known limits

- Invite links open the website, not the app. In the app, type the room code instead.
- An app only plays with others on the same version of the network protocol. If you change `PROTOCOL`, older apps cannot join rooms until they update.
- Phones pause an app in the background. If the host leaves the app, another player takes over the room.
