<p align="center"><img src="assets/icon.png" width="96" alt="Zotero for Orca"></p>

# Zotero for Orca

Browse your local Zotero library, read and annotate PDFs, and translate or explain passages with your own AI model, all inside an [Orca](https://github.com/stablyai/orca) tab or sidebar panel.

> Unofficial project. It is not affiliated with Zotero; Zotero is a trademark of its owner. The icon is an original illustration.

![Library view](assets/screenshots/library.png)
![PDF reader with annotations](assets/screenshots/reader.png)
![Chat settings with direct API translation](assets/screenshots/settings.png)

_Screenshots use a demo library with public papers such as [Attention Is All You Need](https://arxiv.org/abs/1706.03762). No personal data, accounts or hosts are shown._

## Features

- **Library**: collections tree, recently read, sortable columns, search, tag pane with colored `#tag` groups, item details, Markdown / BibTeX / RIS export.
- **PDF reader**: continuous scrolling, fit width / fit page, spreads, outline, thumbnails, internal and external links, rotation, local read-aloud, and a configurable cache of recently opened PDFs.
- **Annotations**: highlights, underlines and image areas written straight to Zotero; custom color palette (1–24 colors); compact annotation cards (first click expands, second click edits); recolor from the card badge; restore deleted annotations from Zotero's trash.
- **AI translate and explain**
  - Translate with a **direct OpenAI-compatible API** (streaming, no Orca relay), or through an Orca chat or agent.
  - Explain through an Orca chat (local or Orca-paired remote SSH), optionally in a dedicated chat tab per paper that includes the abstract and nearby page text.
  - Translating or explaining from an annotation card overwrites that annotation's comment.
  - Select a screenshot region to ask a model about a figure — works on both local and remote SSH Orca chats.
- **Remote SSH bridge (no Zotero Cloud)**: connect any Orca-matched SSH host so remote agents get the exact same local Zotero experience (`collections`, `tags`, `recent`, `search`, `item`, `text`, `annotations`, `create-collection`, `add-item`, `update-item`, `attach-pdf`, `trash-item`, and annotation management) via an auto-synced `zotero-local` skill over OpenSSH stdio + user-private Unix socket.
- **Zotero headless mode**: optionally start and manage Zotero without opening its window.
- **English and Chinese UI**, light and dark themes.

## Requirements

- Zotero 10 (tested with 10.0.11) running locally. In Zotero, open Settings → Advanced and enable "Allow other applications on this computer to communicate with Zotero" (default port 23119).
- Orca 1.4.291 or newer.
- Optional: an OpenAI-compatible API endpoint and key for direct translation.

## Install

```sh
orca plugin install YbwElysia/orca-zotero@main --json
```

Review the access request, approve it, then open the **Zotero** panel from the right sidebar, or use the tab bar's `+` → *Open Zotero library*. The first run shows a short guided tour that you can skip.

## Direct API translation

Open the in-app Settings → Chat settings, set **Translate** to *Direct API*, then enter:

| Field | Example |
| --- | --- |
| API base URL | `https://api.deepseek.com/v1` |
| API key | `sk-…` |
| Model name | `deepseek-chat` |

The plugin sends the selected text to `<base URL>/chat/completions` with streaming enabled.

- The key is stored only on your device in `~/.orca-zotero/api.json` (file mode `0600`). It never reaches the plugin's page.
- The address must use `https` (plain `http` is allowed for `localhost` only), must not contain credentials or query strings, and redirects are not followed.
- Explanations still use an Orca chat, because they need the paper context.

## Remote SSH bridge (no Zotero Cloud)

Open **Settings → Remote SSH** (or menu **Settings → Remote SSH…**):

1. Pick any SSH host discovered from Orca (`orca host list` / `orca environment list`), optionally adjust the SSH host alias to match your `~/.ssh/config`, and click **Connect & sync skill**.
2. The plugin automatically syncs the `zotero-local` skill to `~/.agents/skills/zotero-local/` (and any existing `~/.claude`, `~/.codex`, or `~/.gemini` skills directories) on the remote host, then establishes a private OpenSSH stdio bridge (`BatchMode=yes`, `ClearAllForwardings=yes`, `ForwardAgent=no`, `StrictHostKeyChecking=yes`) backed by a `0600` same-UID Unix socket (`~/.local/share/orca-zotero/read.sock`).
3. Remote agents can search your library, read PDF text and annotations, create collections, add/update/trash items, upload PDF attachments directly from the remote host, and manage annotations—all written straight to your desktop Zotero with zero Zotero Cloud sync.
4. Click **Use for Chat & Explain** to route explanations and area screenshots to that remote Orca host, and optionally enable **Auto-connect on open** or install the same `zotero-local` skill locally for full local/remote parity.
5. No TCP port forwarding and no Zotero API tokens are ever sent to the remote host. You can disable remote access or restrict remote SSH to read-only at any time under **Settings → Permissions**.

## Privacy and security

- Reads and writes your library only through Zotero's Local API. It never touches `zotero.sqlite`.
- Every write to Zotero goes through Zotero's own authorization. A remembered token is kept in `~/.orca-zotero/auth.json` (`0600`).
- Text is sent to a model only when you press Translate or Explain, and the plugin permissions (Settings → Permissions) can disable library writes, attachment uploads, and sending to models or chats.
- The panel runs under a strict content security policy: no `eval`, no frames, no external requests.

## Development

```sh
orca plugin validate .
orca plugin check .
orca plugin test .
```

`tests/continuous.html` is a browser test that runs against mocked Zotero responses; serve the repository root over a local static server and open it to run it.

## License

[MIT](LICENSE). The bundled PDF.js in `vendor/` is licensed under Apache-2.0; see `vendor/LICENSE`.
