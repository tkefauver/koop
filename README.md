# Koop

Koop is a local-first notes app modelled on Google Keep. Notes live on each device, in IndexedDB. Devices on the same local network sync with each other **peer-to-peer**: no cloud, no account.

One React + TypeScript codebase runs everywhere:

| Target | Shell | Notes |
| --- | --- | --- |
| Web / PWA | browser | Installable, works offline (service worker on https/localhost) |
| Windows, macOS, Linux | Electron (`apps/desktop`) | Embeds a LAN relay, discovers others via mDNS, native notifications, tray |
| iOS, Android | Capacitor (`apps/mobile`) | mDNS discovery (ZeroConf/NSD), OS-scheduled reminder notifications |

```
koop/
├─ apps/web        React app + CRDT data layer + sync engine (shared by every platform)
├─ apps/desktop    Electron shell (main.mjs, preload.cjs, electron-builder config)
├─ apps/mobile     Capacitor shell (capacitor.config.json)
├─ packages/relay  Node LAN relay: WebRTC signaling, fallback relay, mDNS, static hosting
├─ packages/plugin-api  The API plugins are written against
└─ plugins/        Optional features, each turned on or off in Settings
```

## Quick start

```bash
npm install
npm run dev            # web app with hot reload at http://localhost:5173
npm test               # unit + sync tests (includes an end-to-end relay test)
npm run build          # production build → apps/web/dist
npm run relay          # serve the build + run a relay on :47474 for the LAN
npm run docs           # plugin guides + API reference → dist/docs
```

Open `http://<your-ip>:47474` on any phone, tablet or laptop on the same Wi-Fi. Then use **Devices & sync → Add a device** (the QR code or link) to pair it.

### Desktop

```bash
node node_modules/electron/install.js   # once: npm ≥ 11 skips Electron's download script
npm run desktop                         # build web + launch Electron
npm run desktop:dist                    # installers: NSIS/portable (Win), dmg/zip (mac), AppImage/deb (Linux)
```

The desktop app runs a relay on port 47474 (or the next free one). It keeps running in the tray, so your other devices can always reach it.

### Mobile

```bash
npm run build
cd apps/mobile
npx cap add android      # and/or: npx cap add ios   (macOS + Xcode)
npm run prepare:android  # or prepare:ios. Run again after changing the web app, icons or native config
npx cap open android     # build/run from Android Studio / Xcode
```

`prepare:android` / `prepare:ios` do what the release workflow does: sync the web build and plugins, regenerate the launcher icons from `apps/mobile/assets/`, and apply `scripts/configure-native.mjs`. That script registers `koop://` links, adds the Android 17+ local-network permission and request, reports dark mode to the page, and adds the iOS local-network keys. The native projects are generated and git-ignored, so re-run it rather than editing them by hand.

**iOS:** `prepare:ios` adds these entries to `ios/App/App/Info.plist` so the app can reach and discover LAN relays (shown here for reference):

```xml
<key>NSLocalNetworkUsageDescription</key><string>Koop syncs your notes with your devices on this network.</string>
<key>NSBonjourServices</key><array><string>_koop._tcp</string></array>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
```

**Android:** the config already sets the `http` scheme with cleartext and mixed content allowed, so `ws://` LAN connections work. The plugins add their own permissions (multicast, notifications).

## Plugins

Koop itself is a Google Keep replacement. Features beyond that are plugins, which can be turned on or off per device and have their own settings.

* [Using plugins](docs/user-guide.md), with a guide for each included plugin
* [Writing a plugin](docs/writing-plugins.md)

The API is defined in [`packages/plugin-api`](packages/plugin-api/src/index.ts). The host that runs plugins is in `apps/web/src/plugins`. Core code never refers to a particular plugin, and it keeps the whole note format whichever plugins are on.

## How sync works

* **Data model:** every note, checklist item, label and attachment is an *entity*: a map of fields. Each field is a last-writer-wins register stamped with a **hybrid logical clock** (`apps/web/src/core/hlc.ts`, `db.ts`). Merging is per field, commutative and idempotent. Two devices that edit different fields of the same note, or different checklist items, both keep their changes. Deletes are tombstones.
* **Storage** (`core/idb.ts`, `state/storage.ts`): IndexedDB, so space is limited by free disk rather than localStorage's ~5–10 MB. Each entity is one record in the `ents` store, written in a debounced batch, so an edit only rewrites the record that changed. Koop asks the browser to keep its data permanently (`navigator.storage.persist()`). Settings shows the space used and available. Small settings (theme, sync config, the device id) stay in localStorage. Where IndexedDB is unavailable, Koop falls back to localStorage.
* **Media** (`core/blobs.ts`): images and audio are saved as `Blob`s in a `blobs` store, keyed by a hash of their content. The attachment record holds only a small reference (`{$blob, head, size}`), so notes load fast and memory use doesn't grow with photos. Media is read from disk only when shown. Copies of a note share the same blob, and blobs that no note references are deleted. Images are downscaled (max 1400 px, JPEG) before they are stored.
* **Upgrading from 0.1.x:** on first launch, entities in localStorage are moved into IndexedDB with their timestamps unchanged, and media becomes blobs. The localStorage keys are removed only after the write succeeds.
* **Protocol** (`sync/engine.ts`): on connect, peers swap `hello` and a `digest` (entity id → newest timestamp). Each side then pushes what the other lacks and asks for what it lacks. After that, every change is gossiped to all peers. So device A ↔ desktop B ↔ phone C converge even if A and C never connect directly.
* **Transports:**
  * `BroadcastChannel`: other tabs on the same device.
  * **Relay** (`packages/relay`): a tiny WebSocket server grouped into rooms by *sync space*. It forwards opaque messages and is used for WebRTC signaling.
  * **WebRTC data channels:** once two peers have signaled through the relay, traffic goes directly device-to-device (LAN host candidates, no STUN/TURN or internet). If the channel drops, traffic falls back to the relay. Large messages are chunked.
* **Media sync:** devices exchange blob references in the normal entity sync, then fetch the bytes they lack with `bget` / `blob` messages. Each blob is checked against its hash. Devices on 0.1.x (no `blobs` capability in `hello`) receive full data URLs as before, so mixed versions still sync.
* **Discovery:** relays advertise `_koop._tcp` over mDNS. The desktop app and the mobile apps (ZeroConf plugin) find and connect to every relay on the network. A plain browser can't do mDNS, so it uses the relay that served the page or one you add by hand (`192.168.1.20:47474`).
* **Pairing:** each install starts in its own random *sync space*. The QR code moves another device into your space. Existing notes on both sides are merged, not replaced. The QR code has two forms: `koop://pair#pair=<space>&r=<relays>` opens the Koop app, and `http://<relay>/#pair=<space>&r=<relays>` opens Koop in a browser on a device without the app. Both carry every LAN address of the relay. Real Wi-Fi/Ethernet addresses come first, Docker/VM/VPN addresses last.

### Firewall

Other devices connect to the relay on **TCP port 47474**, and find it over mDNS on **UDP port 5353**. If a phone times out or never sees the computer, the computer's firewall is the usual cause. To test, open `http://<computer-ip>:47474/koop/info` in the phone's browser. It should show a line starting `{"koop":true`. (Devices & sync shows the address to use.)

* **Linux (ufw):** allow it from your LAN only, and change the subnet to match yours:
  ```sh
  sudo ufw allow from 192.168.1.0/24 to any port 47474 proto tcp
  sudo ufw allow from 192.168.1.0/24 to any port 5353 proto udp   # automatic discovery
  ```
  firewalld: `sudo firewall-cmd --permanent --add-port=47474/tcp --add-service=mdns && sudo firewall-cmd --reload`
* **Windows:** allow Koop on *Private* networks when Windows asks. If the prompt was dismissed, go to Windows Security → Firewall & network protection → Allow an app through firewall → Koop → Private. Your Wi-Fi must be set to a *Private* network profile.
* **macOS:** System Settings → Network → Firewall → Options → set Koop to allow incoming connections.
* **The network itself:** devices must be on the same network. Guest Wi-Fi and "client/AP isolation" on some routers block device-to-device traffic, and a phone on mobile data can't reach your LAN.

## Feature checklist (vs. Google Keep)

* Notes with title and **rich text** (H1/H2, bold, italic, underline, clear formatting), auto-linked URLs, link preview cards
* **Checklists**: add with Enter, split/merge lines, paste multi-line text, **indent** (Tab or drag sideways; checking a parent checks its children), drag to reorder, checked items collapse into "N checked items", "Uncheck all", "Delete checked", show/hide checkboxes (text ↔ list)
* Take-a-note composer (text, list, drawing, image); notes are saved as you type, and empty notes are discarded
* **Pin**, **archive**, **trash** (auto-deleted after 7 days, restore, delete forever, empty trash), undo toasts
* **12 colours** and 9 background patterns; light, dark and system themes
* **Labels**: create, rename, delete, filter view, assign from note or in bulk, new notes inherit the current label
* **Reminders**: presets (later today, tomorrow, next week), custom date and time, repeat (daily, weekly, monthly, yearly), a Reminders view (upcoming and sent), notifications (Web Notifications, Electron native, Capacitor local notifications)
* **Images** (upload, paste, drag and drop, lightbox), **drawings** (pen, marker, highlighter, eraser, colours, sizes, undo/redo, PNG export), **audio recordings**
* **Checklist suggestions** while typing, from the other items in the same note
* **Search** with Types / Labels / Colors filter tiles
* Masonry **grid / list** views, **drag and drop** reordering (mouse, or hold and move on touch)
* **Multi-select** (hold a note on touch) with bulk pin, colour, reminder, archive, label, copy and delete
* Make a copy, copy to clipboard, download as Markdown, editor undo/redo, "Edited" time
* Keep's **keyboard shortcuts** (`c` `l` `/` `j` `k` `J` `K` `e` `#` `f` `x` `Ctrl+A` `Ctrl+G` `Ctrl+Shift+8` `?` …)
* Settings: new items at the bottom, move checked items to the bottom, link previews, theme, reminder default times
* Data: JSON backup export/import, and **import from Google Keep**: pick the Takeout `.zip` (gear menu → *Import from Google Keep*, or Settings → Data). Only the Keep folder is unpacked, so a full Takeout archive works too. The import brings in notes, checklists, colours, pinned/archived/trashed state, timestamps, labels (including `Labels.txt`), images and audio. Re-importing the same export skips notes that are already there. Loose files from an extracted export also work. (Takeout doesn't export reminders or collaborators.)

### Not implemented / different by design

* **Collaborators** (sharing a note with other people's accounts): there are no accounts. Koop shares *all* notes across *your* paired devices instead.
* **Location reminders** need geofencing services; only time-based reminders exist.
* **"Grab image text" (OCR)** and server-fetched rich link previews (both need cloud services). Link previews show the domain and URL only.
* Version history.

## Releases

**Update notifications:** installed apps check the latest GitHub release shortly after launch and every 6 hours, and offer **Download** when it's newer (the APK on Android, the release page elsewhere). The web app compares itself with the `version.json` deployed next to it and offers **Reload** after a new deploy. "Later" hides that version; Settings → "Notify me when a new version is available" turns checks off.

Push a version tag and GitHub Actions builds everything (`.github/workflows/release.yml`):

```sh
git tag v0.1.0 && git push origin v0.1.0
```

| Platform | Output |
| --- | --- |
| Web | Deployed to GitHub Pages, plus `Koop-<v>-web.zip` |
| Windows | `Koop-<v>-win-x64-setup.exe` installer, `Koop-<v>-win-x64-portable.exe` |
| macOS | `.dmg` and `.zip` for Apple silicon (arm64) and Intel (x64) |
| Linux | `.AppImage` and `.deb` |
| Android | `Koop-<v>-android.apk` (signed with the Koop release key, for sideloading) |
| iOS | `Koop-<v>-ios-simulator.zip` (simulator build only) |

Code signing:
- macOS builds are unsigned. Right-click → Open the first time, or run `xattr -cr /Applications/Koop.app`.
- Windows shows a SmartScreen warning ("More info → Run anyway").
- The Android APK is signed with a permanent Koop key, so each release installs over the previous one. The workflow reads it from the `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_ALIAS` secrets. Local builds use it too: `npm run build:android -w @koop/mobile` signs with `~/.koop-signing/koop-release.jks` (override with `KOOP_SIGNING_DIR`) and falls back to the debug key, with a warning, when it isn't there. Keep a backup of the keystore and its password: if both are lost, installed apps can only be updated by uninstalling. Installing needs "Install unknown apps" allowed; for Google Play you'd build a signed release bundle instead.
- iOS needs an Apple Developer account to sign for real devices, TestFlight or the App Store. Build locally with `npm run add:ios -w @koop/mobile` then open the project in Xcode.

The GitHub Pages build is served over HTTPS, so browsers block it from reaching `ws://` relays on your LAN. It syncs between tabs on the same device; for LAN sync open the copy a relay serves (`http://<ip>:47474`) or use a desktop/mobile app.

Brand assets live in `brand/` (SVG sources for the egg mark and the W1 wordmark).

## Security notes

* **End-to-end encryption:** the sync space code is a shared secret that never leaves your devices. From it each device derives a room name (a SHA-256 hash, the only thing a relay sees) and a 256-bit AES-GCM key (HKDF-SHA-256). Every message between devices is encrypted with that key, over the relay and over WebRTC alike, so neither the relay nor anyone on the network can read notes or learn the code. Messages that fail to decrypt are dropped, and a link that keeps sending them is closed. Encryption uses the audited `@noble/ciphers` and `@noble/hashes` libraries, because browsers only offer WebCrypto on https/localhost pages.
* Anyone who has your pairing link or code can join your sync space, so treat it like a password. **Devices & sync → ⋮ → Block** refuses a device on all your devices; **Leave and start a new sync space** rotates the code.
* Sync protocol 2 (Koop 0.1.10+) is encrypted and isn't compatible with older versions: update every device.
* Note HTML is sanitised with DOMPurify whenever it is shown or edited, so synced or imported content can't run code.

## Development

* `apps/web/src/core`: CRDT DB, hybrid clock, typed note model and operations (no DOM, unit-tested)
* `apps/web/src/sync`: engine, framing, tab/relay/WebRTC transports, manager (config, discovery, pairing)
* `apps/web/src/components`: UI (React 19, no UI framework; icons from `@mdi/js`)
* The devtools console exposes `__koop.db`, `__koop.sync` and `__koop.snapshots` for debugging.
