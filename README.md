<p align="center"><img src="assets/icon.png" width="96" alt="Zotero for Orca"></p>

# Zotero for Orca

Browse your local Zotero library, read and annotate PDFs, translate or explain passages with your own AI model, **download & attach papers directly from remote SSH servers into your local Zotero (no Zotero Cloud)**, and explore an **experimental AI Paper Knowledge Graph** — all inside [Orca](https://github.com/stablyai/orca).

> Unofficial project. It is not affiliated with Zotero; Zotero is a trademark of its owner. The icon is an original illustration.

![Zotero for Orca Cover](assets/cover.jpg)

| Library & Tags | PDF Reader & Annotations |
| --- | --- |
| ![Library view](assets/screenshots/library.png) | ![PDF reader with annotations](assets/screenshots/reader.png) |

| Remote SSH Bridge & Server Download | Experimental Paper Knowledge Graph |
| --- | --- |
| ![Remote SSH settings](assets/screenshots/remote-ssh.png) | ![Experimental Knowledge Graph](assets/screenshots/graph.png) |

_All screenshots use a demo library with public papers such as [Attention Is All You Need](https://arxiv.org/abs/1706.03762) and a mock SSH host (`gpu-server-01`). No personal data, accounts, or real hosts are shown._

## Highlights

- **Download & import papers straight from remote SSH servers (No Zotero Cloud)**
  - Working on a Linux / GPU server in Orca? Let your remote agent (Claude Code, Codex, Gemini CLI, Antigravity) fetch arXiv / DOI PDFs directly on the server, create Zotero collections, write metadata & abstracts, and upload full PDF attachments (streaming chunked upload, no 100 MiB cap) straight into your desktop Zotero — zero manual file transfer, zero Zotero Cloud storage limits.
  - Also supports searching your library, reading PDF pages & highlights, and creating/editing/restoring annotations from both local and remote SSH chats via the `zotero-local` skill.
- **Auto-start headless Zotero & persistent SSH bridge on Orca launch**
  - Opt in once in **Settings → Zotero Headless** and **Settings → Remote SSH** (`Auto-connect on startup`): the plugin starts automatically when Orca launches, runs `zotero --headless` silently in the background, connects and keeps your SSH bridge alive (with status shown in Orca's status bar), and automatically recovers after sleep or network hiccups.
- **Library & PDF reader**
  - Collections tree, recently read, sortable columns, instant search, colored `#tag` groups, Markdown / BibTeX / RIS export.
  - Continuous PDF scrolling, fit width / fit page, spreads, outline, thumbnails, internal/external links, rotation, local read-aloud, and a configurable in-memory PDF cache.
  - Colored highlights, underlines, and area captures written straight to Zotero; 1–24 customizable palette colors; compact annotation cards; one-click recolor and trash restore.
- **AI translate & explain**
  - **Direct OpenAI-compatible API** translation (streaming, no Orca relay, fastest).
  - **Single persistent Orca reading chat**: explanations, area screenshot explanations, and paper context reuse one dedicated reading chat across papers and worker restarts instead of spawning new tabs.
- **Experimental Paper Knowledge Graph (one-click toggle)**
  - Disabled by default; enable anytime in **Settings → Labs → Paper Knowledge Graph (Experimental)**.
  - Instant offline graph built from Zotero `Related` links, shared tags, co-authors, and collections with one-click **By Folder / By Tag / By Year / AI Clusters** spatial clustering, clickable legend filter chips, interactive pan/zoom/node dragging, hover focus, and jump to item details or PDF.
  - One-click **Analyze with AI** (Direct API) or **Ask GPT / Chat** (hands off to your Orca GPT/Codex/Claude chat via `zotero.py graph-dump` & `graph-save`) to map directed research lineages (`extends`, `complements`, `contrasts`, `survey`, `cites`), theme clusters, and recommended missing foundational papers.
- **English & Chinese UI**, automatic light and dark themes.

## Requirements

- Zotero 10 (tested with 10.0.11) installed locally. In Zotero, open **Settings → Advanced** and enable **"Allow other applications on this computer to communicate with Zotero"** (default port `23119`).
- Orca `1.4.291` or newer.
- Node.js (`node` on `PATH`) for the detached local/SSH bridge worker.
- Optional: an OpenAI-compatible API endpoint and key for Direct API translation / graph analysis.

## Install

### Option 1 — Orca Community Plugins (Recommended)

Open Orca → **Settings → Plugins**, search for **Zotero for Orca** (`ybwelysia.zotero`) in **Orca Community Plugins**, and click **Install**, or open the listing page:

- `https://www.onorca.dev/plugins/YbwElysia/orca-zotero`

### Option 2 — CLI

```sh
orca plugin install ybwelysia.zotero --json
```

Approve the plugin access prompt, then open **Zotero** from the right sidebar or `+` → *Open Zotero library*.

## Server-to-Zotero Direct Download Workflow (Remote SSH, Opt-in)

Remote SSH access (`remoteBridge`) and remote library writes (`remoteWrite`) are **disabled by default**. Open **Settings → Remote SSH** to opt in:

1. Enable **Enable Remote SSH bridge** (and enable **Allow remote SSH library writes** if you want remote agents to create collections, add/edit papers, upload PDFs directly from the server, or save knowledge graphs; leave it off for read-only access).
2. Select an SSH host discovered from Orca (`orca host list` / `orca environment list`), adjust the `~/.ssh/config` alias if needed, and click **Connect & sync skill**.
3. Optionally check **Auto-connect on startup** so the bridge connects automatically whenever Orca starts and that SSH host is online.
4. Syncing writes `SKILL.md` and `zotero.py` to `~/.agents/skills/zotero-local/` and any existing `~/.claude`, `~/.codex`, `~/.gemini/config`, or `~/.gemini/antigravity` `skills/zotero-local/` directories (and locally also writes `~/.orca-zotero/bridge-entry.txt`). Click **Remove remote skill** or **Remove local skill** at any time to completely remove all installed skill directories and `bridge-entry.txt`.
5. Ask any agent on your remote server things like:
   - *"Download the PDF for arXiv:2603.14482 on this server, create a `world model` folder in my Zotero, and attach the PDF."*
   - *"Search my Zotero `Transformers` folder and summarize all my highlights."*
   - *"Build a deep paper knowledge graph for my `Event Camera` folder and save it back to Zotero for Orca."*

The bridge runs over a hardened OpenSSH stdio channel (`BatchMode=yes`, `ClearAllForwardings=yes`, `ForwardAgent=no`, `StrictHostKeyChecking=yes`) backed by a `0600` same-UID Unix socket (`~/.local/share/orca-zotero/read.sock`). No TCP port forwarding and no Zotero API tokens are ever sent to the remote host.

## Experimental Paper Knowledge Graph (Opt-in)

1. Open **Settings → Labs** and flip on **Paper Knowledge Graph (Experimental)**.
2. Click the **Knowledge Graph** button in the top bar to visualize the current collection or library immediately (zero AI cost).
3. Click **Analyze with AI** to generate research lineage edges, theme clusters, and missing-paper recommendations via your Direct API, or click **Ask GPT / Chat** to let GPT / Codex / Claude analyze via `zotero.py graph-dump` and write results straight back via `zotero.py graph-save`.
4. Toggle it off anytime in **Settings → Labs** to hide the button completely.

## Direct API Translation

Open **Settings → Chat & Models → Open chat settings…**, set **Translate** to *Direct API*, then enter:

| Field | Example |
| --- | --- |
| API base URL | `https://api.deepseek.com/v1` |
| API key | `sk-…` |
| Model name | `deepseek-chat` |

- The key is stored only on your device in `~/.orca-zotero/api.json` (`0600`) and never enters the panel frame.
- Only `https` endpoints are accepted (`http` allowed for `localhost` only); redirects are refused.

## Privacy & Security

- Talks to Zotero strictly through Zotero's Local API (`127.0.0.1:23119`) and never touches `zotero.sqlite`.
- Every Zotero write uses Zotero's own authorization prompt (remembered token stored locally in `~/.orca-zotero/auth.json`, mode `0600`).
- Remote SSH (`remoteBridge`, `remoteWrite`), headless auto-start, and Experimental Knowledge Graph all default to **off** (opt-in).
- Fine-grained toggles in **Settings → Plugin Permissions** control library writes, attachment uploads, model/chat sends, chat imports, and remote SSH read/write access independently.
- Strict panel CSP: no `eval`, no external network requests, no untrusted HTML injection.

## Project Layout

- `src/index.mjs` — plugin worker entrypoint (status bar keep-alive, opt-in startup headless/SSH bootstrap, panel RPC router):
  - `src/zotero/` — Zotero Local API client, metadata enrichment, tag listing, color palette, headless manager, chunked PDF staging/upload, and experimental Knowledge Graph engine (`graph.mjs`).
  - `src/ai/` — persistent single-window Orca reading chat, direct OpenAI-compatible streaming translation, and chat-to-library paper import.
  - `src/ssh/` — Orca-matched Remote SSH bridge lifecycle, detached stdio worker, local stdio bridge, and read-write query engine.
  - `src/config/` — plugin permissions and persisted panel view settings.
- `ui/` — panel frontend split by feature (`library/`, `reader/`, `graph/`, `settings/`, `shared/`, `styles/`).
- `skills/zotero-local/` — synced local & remote agent skill (`SKILL.md`, `zotero.py`).
- `tests/` — unit tests (`*.test.ts`) and browser regression tests (`continuous.html`, `pdf-layer.html`).

## Development

```sh
orca plugin validate .
orca plugin check .
orca plugin test .
```

## License

[MIT](LICENSE). The bundled PDF.js in `vendor/` is licensed under Apache-2.0; see `vendor/LICENSE`.
