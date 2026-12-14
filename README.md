# Clearstream

Clearstream is a local Stremio Desktop add-on for finding and ranking movie and episode streams. It combines results from 24 selectable torrent providers, two indexes and optional direct video sources. It merges duplicate listings and uses available peer counts, seed reports and file sizes to sort the results.

## Install

Use the **same computer** for Clearstream and Stremio Desktop. The server listens on `127.0.0.1`, so a phone or TV cannot reach it through the address below.

### 1. Install the prerequisites

- [Node.js 24](https://nodejs.org/en/download) to run the server
- [Stremio Desktop](https://www.stremio.com/downloads) to browse and play streams

Open a new terminal and run `node --version`. This project was tested with Node.js 24. It uses built-in Node.js modules, so you can skip `npm install`.

### 2. Download the project

On this repository's GitHub page, click **Code → Download ZIP**. Extract the ZIP and open the folder containing `server.mjs` and `sources.json`.

On Windows, open that folder in File Explorer, type `powershell` in the address bar and press **Enter**. On macOS or Linux, open a terminal in the extracted folder.

### 3. Start the server

```sh
node server.mjs
```

Wait for `Clearstream http://127.0.0.1:7010` to appear. Open the [setup page](http://127.0.0.1:7010/) in your browser. Choose **Sintel** to try a sample search. A full search can take up to 15 seconds, and results depend on the services that respond.

**Keep the terminal open while using Clearstream.** After restarting your computer, run the same command again. Stremio remembers the add-on.

### 4. Add Clearstream to Stremio

1. Start Stremio Desktop.
2. On the [setup page](http://127.0.0.1:7010/), keep the defaults or choose your sources and ranking.
3. Click **Open in Stremio** and confirm **Install**.
4. If the browser does not open Stremio, click **Copy URL**, open **Addons → Add addon** in Stremio, paste the URL and confirm installation.

The default manifest URL is

```text
http://127.0.0.1:7010/manifest.json
```

Open *Big Buck Bunny* in Stremio and look for **Clearstream** in the stream list. The project includes sample entries for this movie. To stop the server, press **Ctrl+C** in its terminal.

## Change the ranking or sources

The setup page generates a URL containing your selections. To apply a change, copy the new URL into Stremio and confirm the update. Editing the page alone leaves your installed selection unchanged.

| Setup option | What appears first |
| --- | --- |
| Torrents | Connected torrents, then releases ranked by reported seeds and size |
| Direct video first | Direct links ahead of torrent options |
| Highest resolution first | Higher-resolution releases |
| No torrents | Only non-torrent options from configured sources |

The default URL enables all 24 provider labels. Nine have direct searches. The others rely on Torrentio and Knaben. A provider can have indexed releases even when its own site is unavailable. A title can return up to 150 cards after merging duplicates. An exact file match replaces the automatic file choice for the same public torrent.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `node` is not recognized | Install Node.js 24 and reopen the terminal. |
| Cannot find `server.mjs` | Extract the ZIP and open the terminal in the folder that contains the file. |
| `EADDRINUSE` on port 7010 | Check the [manifest](http://127.0.0.1:7010/manifest.json) for Clearstream. If another app uses the port, choose a different port below. |
| No Clearstream cards | Check that the server is running and the installed URL matches the setup page. Try the movie ID `tt1254207` on the setup page and review the provider results. |
| Missing providers | Search results vary by title and service availability. A full preview shows errors, cached matches and counts before merging. Reopen the title after a refresh. |
| High seed count but playback stalls | Seed counts are reports from the provider. A connected peer count comes from an existing Stremio session. Try another release or a direct video. |

To use port 7011 on Windows, start the server in PowerShell with

```powershell
$env:PORT = "7011"
node server.mjs
```

On macOS or Linux, run `PORT=7011 node server.mjs`. Open [the new setup page](http://127.0.0.1:7011/) and install the URL it generates.

## Configuration and privacy

Edit [sources.json](sources.json) and restart Clearstream to apply changes. Keep a backup of custom settings before updating. This file is tracked by Git, so review local changes before publishing them.

| Setting | Default behavior |
| --- | --- |
| `indexedSources` | Enables all named torrent providers on the default URL. |
| `archiveSearch` | Searches Internet Archive for items with Creative Commons or public domain metadata. Configured entries and sites remain separate. |
| `localPeerStatus` | Reads existing session statistics from Stremio on port 11470 for ranking. Opening a title does not start new torrent downloads. |
| `indexDNS` | Falls back to DNS over HTTPS for the Torrentio hostname if the system lookup fails, returns a nonpublic IPv4 address or takes over 1.1 seconds. |
| `trackerDNS` | Resolves a fixed list of public tracker hostnames over HTTPS to help Stremio find peers. |

Set an option to `false` to turn it off. The DNS lookups use Google Public DNS with Cloudflare as a fallback. Only the hostname and record type are sent to the DNS service. These settings leave your system DNS configuration unchanged.

Searches can send titles or IMDb IDs to Cinemeta, selected sources and indexes. Playing a torrent can expose your network address and the torrent hash to trackers and peers. The server permits cross-origin reads. Keep it local and keep credentials and private links out of the configuration. Use only material you are authorized to access.

### Add a website

Add an object to the `websites` array. This template illustrates a search page and a trusted file host.

```json
{
  "name": "Example",
  "url": "https://example.org/search?q={query}",
  "hosts": ["files.example.org"]
}
```

Replace the example addresses with trusted HTTPS sites. Supported placeholders include `{imdb}`, `{name}`, `{year}`, `{query}`, `{code}`, `{season}`, `{episode}` and `{episodeName}`. Use `id` to limit a site to one movie or episode. Use `"kind": "link"` for an individual file URL. The adapter reads static HTML links to videos, magnets and torrent files. It cannot complete sign-ins or load JavaScript-only pages. The `providers` array accepts additional trusted Stremio manifest URLs.

## Search behavior

Each search has a 15-second budget for the named providers and indexes. Temporary errors can trigger one retry. Clearstream respects rate limits. Stremio can receive an early result after four seconds when both indexes have finished and torrent matches are available. The setup page waits for the full search.

Complete searches stay fresh for three minutes in memory. Index failures shorten the interval to 15 seconds and empty searches to 10 seconds. On the next request, Clearstream can return previous results while refreshing in the background. A failed index can reuse its last good matches for up to 15 minutes. Restarting the server clears the cache.

## Tests

Run the offline tests from the project folder.

```sh
node --test *.test.mjs
```

With the server running, open a second terminal in the same folder to check live sources. These commands fetch metadata without playing media.

```sh
node check-sources.mjs tt1254207 tt1727587
node smoke.mjs
```

## Update or remove

To update a ZIP installation, stop the server, extract the new version into a fresh folder, review any custom settings and start the new copy. If the manifest URL stays the same, reopen the title in Stremio. To uninstall, remove Clearstream from Stremio's installed add-ons and stop the local server.
