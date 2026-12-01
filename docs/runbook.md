# Runbook: running and checking the offline bundle

## Build the bundle (on a development machine)

```powershell
npm install
npm run check
npm run bundle
```

`npm run bundle` refuses to build into a folder that holds other files (it empties its output
folder first), and refuses to ship settings that are not the safe ones. `dist/bundle` is the whole
product: `server.mjs` (the server and every library in one file), `web/`
(the screens), `config/`, start scripts, `README.txt`, `VERSION`, `NODE_VERSION` and `SHA256SUMS`.
There is no `node_modules` and nothing to install. Copy the folder to the target machine (USB stick,
file share, zip).

## Run it (on the target machine)

Needs Node.js 22 or newer. Windows: double-click `start.cmd` (a failed start stays on screen).
Otherwise `sh start.sh` (a copy can lose the executable bit, so run it through `sh`). Open
`http://127.0.0.1:3100/`. Press Ctrl+C in the terminal to stop. `start-demo.cmd` / `start-demo.sh`
starts the same server with the broken sample's recorded link results.

If the port is taken, change `server.port` in `config/app.json`.

## Check the copy

`SHA256SUMS` lists the hash of every file. It catches accidental corruption of a copy; it does not
prove who made the bundle (the list is not signed and sits beside the files), so take the bundle
from a source you trust. In PowerShell:

```powershell
Get-FileHash -Algorithm SHA256 server.mjs
```

and compare with the `server.mjs` line. Do the same for `web\app.js` if you want to be thorough.

## Prove it works with the network off (AC-10, by hand)

1. Copy the bundle to the target machine and disconnect it (unplug the cable, turn Wi-Fi off, or
   enable airplane mode).
2. Start it with `start.cmd`. The terminal prints one line with `"event":"started"`,
   `"linkCheckMode":"off"` and `"storageMode":"memory"`.
3. Open `http://127.0.0.1:3100/`, press "Load broken sample", then Analyze.
4. You should see NO-GO within a second or two, with the blockers ranked and a plain-English summary.
   The progress bar shows "Link checks: skipped (link checking is off)" and "Advisory: skipped".
5. Press Fix on a blocker, then Mark as OK (with a note) on the rest until the banner says GO.
6. Press Export report; the downloaded page opens with no network and shows the verdict, your notes
   and the applied changes.
7. Open `http://127.0.0.1:3100/raw`: the footer line of the main page and the raw page's health block
   both say link checking is off and storage is memory.

If anything needs the network, something is wrong: stop and tell the project owner.

## Settings that change what leaves the machine

- `linkCheck.mode`: `off` (shipped) makes no request. `recorded` reads a file of results. `live`
  contacts the sites named in the email (URLs only, no email content) and refuses to start unless
  `acknowledgeEgress` is also `true`. Never set `live` on a machine that must stay offline.
- `storage.mode`: `memory` (shipped) writes nothing to disk. `file` needs `storage.dataDir`, keeps
  analyses for `storage.ttlSeconds`, and empties the folder's analyses on every start.
- `config/models.json`: only `stub` is accepted. A hosted model, or a local one on a public address,
  is rejected when the server starts.

## If something goes wrong

- "Could not start: this needs Node.js 22 or newer": install a newer Node.js.
- "Could not start: Cannot read config/app.json": start it from the bundle folder (the start scripts
  do this for you).
- The page says the live connection was interrupted: the server stopped; start it again.
- An analysis disappears after an hour (the default time-to-live) or after a restart: this is by
  design; run the check again.
