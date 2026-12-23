#!/usr/bin/env python3
"""Read-write CLI & SSH stdio bridge for the user's local Zotero library. Stdlib only."""

import argparse
import base64
import json
import os
from pathlib import Path
import select
import socket
import stat
import struct
import subprocess
import sys

sys.dont_write_bytecode = True
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path.home() / ".local/share/orca-zotero"
ADDRESS = str(ROOT / "read.sock")
MAX_REQUEST = 1024 * 1024
MAX_REPLY = 6 * 1024 * 1024
PDF_CHUNK = 256 * 1024


def same_uid(peer):
    if hasattr(socket, "SO_PEERCRED"):
        _, uid, _ = struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        return uid == os.getuid()
    if hasattr(peer, "getpeereid"):
        uid, _ = peer.getpeereid()
        return uid == os.getuid()
    return False


def serve():
    """Run on the remote SSH host over the plugin's dedicated SSH stdio channel."""
    import fcntl

    os.umask(0o077)
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = ROOT.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError("Unsafe relay directory")
    with (ROOT / "session.lock").open("a") as lock, socket.socket(socket.AF_UNIX) as server:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        Path(ADDRESS).unlink(missing_ok=True)
        server.bind(ADDRESS)
        os.chmod(ADDRESS, 0o600)
        server.listen(8)
        print('{"ready":1}', flush=True)
        try:
            while True:
                readable, _, _ = select.select([server, sys.stdin.buffer], [], [])
                if sys.stdin.buffer in readable:
                    return  # SSH channel closed or unexpected input
                peer, _ = server.accept()
                with peer:
                    peer.settimeout(15)
                    if not same_uid(peer):
                        continue
                    try:
                        with peer.makefile("rb") as stream:
                            line = stream.readline(MAX_REQUEST + 1)
                        if not line.endswith(b"\n") or len(line) > MAX_REQUEST:
                            continue
                        query = json.loads(line)
                    except (ValueError, OSError, RecursionError):
                        continue
                    print(json.dumps(query, ensure_ascii=True), flush=True)
                    reply = sys.stdin.buffer.readline(MAX_REPLY + 1)
                    if not reply.endswith(b"\n") or len(reply) > MAX_REPLY:
                        return
                    try:
                        peer.sendall(reply)
                    except OSError:
                        pass
        finally:
            Path(ADDRESS).unlink(missing_ok=True)


def local_bridge_entry():
    pointer = Path.home() / ".orca-zotero" / "bridge-entry.txt"
    if pointer.is_file():
        candidate = Path(pointer.read_text(encoding="utf-8").strip())
        if candidate.is_file():
            return candidate
    sibling = Path(__file__).resolve().parents[2] / "src" / "ssh" / "local.mjs"
    if sibling.is_file():
        return sibling
    return None


def _encode_request(args):
    message = json.dumps(args, ensure_ascii=True).encode("ascii")
    if len(message) > MAX_REQUEST - 16:
        raise ValueError("Request exceeds size limit")
    return message


def _decode_response(raw):
    response = json.loads(raw)
    if "error" in response:
        raise ValueError(response["error"])
    return response["data"]


def _remote_rpc(message, timeout=120):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(timeout)
        client.connect(ADDRESS)
        client.sendall(message + b"\n")
        with client.makefile("rb") as stream:
            return _decode_response(stream.readline(MAX_REPLY + 1))


def _resolve_local_entry():
    entry = local_bridge_entry()
    if entry is None:
        if os.name != "nt":
            raise OSError(
                "Zotero SSH bridge is offline. Open Zotero for Orca on your desktop, go to Settings -> Remote SSH, and connect this host."
            )
        raise OSError("Local Zotero plugin bridge not found. Open Zotero for Orca once to register it.")
    return entry


def rpc(args):
    message = _encode_request(args)
    if os.name != "nt" and Path(ADDRESS).exists():
        return _remote_rpc(message)
    entry = _resolve_local_entry()
    return _decode_response(
        subprocess.check_output(["node", str(entry)], input=message, timeout=115)
    )


class BridgeSession:
    """Keep a single local Node bridge alive across multi-step operations (such as chunked PDF staging)."""

    def __init__(self):
        self._remote = os.name != "nt" and Path(ADDRESS).exists()
        self._proc = None

    def __enter__(self):
        if not self._remote:
            entry = _resolve_local_entry()
            self._proc = subprocess.Popen(
                ["node", str(entry)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
            )
        return self.call

    def call(self, args, timeout=120):
        message = _encode_request(args)
        if self._remote:
            return _remote_rpc(message, timeout=timeout)
        if self._proc is None or self._proc.stdin is None or self._proc.stdout is None:
            raise OSError("Local Zotero bridge session is closed")
        self._proc.stdin.write(message + b"\n")
        self._proc.stdin.flush()
        reply = self._proc.stdout.readline(MAX_REPLY + 1)
        if not reply:
            raise OSError("Local Zotero bridge exited unexpectedly")
        return _decode_response(reply)

    def __exit__(self, exc_type, exc, tb):
        if self._proc is not None:
            try:
                if self._proc.stdin:
                    self._proc.stdin.close()
                self._proc.wait(timeout=5)
            except Exception:
                self._proc.kill()
            self._proc = None


def upload_pdf(lib, item_key, pdf_path):
    path = Path(pdf_path).expanduser().resolve()
    if not path.is_file():
        raise ValueError(f"PDF file not found: {path}")
    size = path.stat().st_size
    if size <= 0:
        raise ValueError("PDF file is empty")
    with path.open("rb") as fh:
        head = fh.read(1024)
        if b"%PDF-" not in head:
            raise ValueError("File is not a valid PDF")
        fh.seek(0)
        offset = 0
        stage_id = None
        staged = None
        with BridgeSession() as send:
            try:
                while offset < size:
                    chunk = fh.read(PDF_CHUNK)
                    if not chunk:
                        break
                    req = {
                        "op": "stagePdf",
                        "lib": lib,
                        "offset": offset,
                        "data": base64.b64encode(chunk).decode("ascii"),
                    }
                    if stage_id:
                        req["id"] = stage_id
                    else:
                        req["size"] = size
                    res = send(req)
                    if not stage_id and "id" in res:
                        stage_id = res["id"]
                    if "hash" in res:
                        staged = res
                    offset += len(chunk)
                if not staged or "hash" not in staged:
                    raise ValueError("PDF staging did not complete")
                attach_timeout = max(120, int(size // (512 * 1024)) + 60)
                return send(
                    {"op": "attachPdf", "lib": lib, "key": item_key, "pdf": staged},
                    timeout=attach_timeout,
                )
            except Exception:
                if stage_id and not staged:
                    try:
                        send({"op": "stagePdf", "lib": lib, "id": stage_id, "offset": offset, "cancel": True})
                    except Exception:
                        pass
                raise


def main():
    parser = argparse.ArgumentParser(
        description="Read and write your local Zotero library from local or remote SSH chats."
    )
    parser.add_argument("--lib", default="users/0", help="Library scope: users/0 or groups/<id>")
    commands = parser.add_subparsers(dest="cmd", required=True)

    # Read commands
    commands.add_parser("status", help="Check connection, writable status, item count and group libraries")
    commands.add_parser("collections", help="List collection tree")
    tags = commands.add_parser("tags", help="List tags in the library or a collection")
    tags.add_argument("--collection", help="8-character collection key")
    tags.add_argument("--descendants", action="store_true", help="Include subcollections")
    recent = commands.add_parser("recent", help="List recently read items")
    recent.add_argument("--start", type=int)
    search = commands.add_parser("search", help="Search items by text, collection or tag")
    search.add_argument("query", nargs="?", default="")
    search.add_argument("--tag")
    search.add_argument("--collection")
    search.add_argument("--descendants", action="store_true")
    search.add_argument("--sort", choices=["dateModified", "dateAdded", "title", "creator", "date", "year"])
    search.add_argument("--direction", choices=["asc", "desc"])
    search.add_argument("--start", type=int)
    commands.add_parser("item", help="Get item metadata, abstract and PDF attachment keys").add_argument("key")
    marks = commands.add_parser("annotations", help="List PDF highlights, underlines and comments")
    marks.add_argument("key", help="PDF attachment key")
    marks.add_argument("--start", type=int)
    marks.add_argument("--include-trashed", action="store_true", dest="includeTrashed")
    text = commands.add_parser("text", help="Read PDF text by 1-based physical page range")
    text.add_argument("key", help="PDF attachment key")
    text.add_argument("--page", type=int, help="First page (1-based)")
    text.add_argument("--count", type=int, help="Number of pages (1-12)")

    # Write commands
    mkcol = commands.add_parser("create-collection", help="Create a new collection folder")
    mkcol.add_argument("name", help="Collection name")
    mkcol.add_argument("--parent", help="Optional parent collection key")

    add = commands.add_parser("add-item", help="Create a new paper/article item")
    add.add_argument("--title", required=True)
    add.add_argument("--author", action="append", dest="authors", help="Author name (repeatable)")
    add.add_argument("--publication")
    add.add_argument("--date")
    add.add_argument("--doi")
    add.add_argument("--arxiv")
    add.add_argument("--url")
    add.add_argument("--abstract")
    add.add_argument("--collection", help="8-character collection key")
    add.add_argument("--tag", action="append", dest="tags", help="Tag (repeatable)")
    add.add_argument("--pdf", help="Optional local PDF file to attach after creating")

    upd = commands.add_parser("update-item", help="Update an existing item's metadata, tags or collections")
    upd.add_argument("key", help="8-character item key")
    upd.add_argument("--title")
    upd.add_argument("--abstract")
    upd.add_argument("--doi")
    upd.add_argument("--date")
    upd.add_argument("--publication")
    upd.add_argument("--url")
    upd.add_argument("--tag", action="append", dest="tags", help="Replace all tags (repeatable)")
    upd.add_argument("--add-tag", action="append", dest="addTags", help="Add tag (repeatable)")
    upd.add_argument("--remove-tag", action="append", dest="removeTags", help="Remove tag (repeatable)")
    upd.add_argument("--collection", action="append", dest="collections", help="Replace collections (repeatable)")
    upd.add_argument("--add-collection", action="append", dest="addCollections", help="Add to collection (repeatable)")
    upd.add_argument("--remove-collection", action="append", dest="removeCollections", help="Remove from collection (repeatable)")

    commands.add_parser("trash-item", help="Move an item to Zotero Trash (restorable)").add_argument("key")
    commands.add_parser("restore-item", help="Restore an item from Zotero Trash").add_argument("key")

    att = commands.add_parser("attach-pdf", help="Upload and attach a PDF file to an existing item")
    att.add_argument("key", help="8-character parent item key")
    att.add_argument("pdf", help="Path to PDF file")

    add_ann = commands.add_parser("add-annotation", help="Create a PDF annotation")
    add_ann.add_argument("file", help="8-character PDF attachment key")
    add_ann.add_argument("--type", default="highlight", choices=["highlight", "underline", "image", "note"])
    add_ann.add_argument("--page", type=int, required=True, help="1-based page number")
    add_ann.add_argument("--rects", required=True, help="JSON array of [x1,y1,x2,y2] rects in PDF points")
    add_ann.add_argument("--color", default="#ffd400")
    add_ann.add_argument("--text")
    add_ann.add_argument("--comment")
    add_ann.add_argument("--label")
    add_ann.add_argument("--tag", action="append", dest="tags")

    upd_ann = commands.add_parser("update-annotation", help="Update a PDF annotation's comment, color or tags")
    upd_ann.add_argument("file", help="8-character PDF attachment key")
    upd_ann.add_argument("key", help="8-character annotation key")
    upd_ann.add_argument("--comment")
    upd_ann.add_argument("--color")
    upd_ann.add_argument("--text")
    upd_ann.add_argument("--mark-type", dest="markType", choices=["highlight", "underline"])
    upd_ann.add_argument("--tag", action="append", dest="tags")

    tr_ann = commands.add_parser("trash-annotation", help="Move an annotation to Zotero Trash")
    tr_ann.add_argument("file", help="8-character PDF attachment key")
    tr_ann.add_argument("key", help="8-character annotation key")

    rs_ann = commands.add_parser("restore-annotation", help="Restore a trashed annotation")
    rs_ann.add_argument("file", help="8-character PDF attachment key")
    rs_ann.add_argument("key", help="8-character annotation key")

    ns = parser.parse_args()
    cmd_map = {
        "create-collection": "createCollection",
        "add-item": "addItem",
        "update-item": "updateItem",
        "trash-item": "trashItem",
        "restore-item": "restoreItem",
        "add-annotation": "addAnnotation",
        "update-annotation": "updateAnnotation",
        "trash-annotation": "trashAnnotation",
        "restore-annotation": "restoreAnnotation",
    }

    if ns.cmd == "attach-pdf":
        print(json.dumps(upload_pdf(ns.lib, ns.key, ns.pdf), ensure_ascii=False))
        return

    pdf_to_attach = getattr(ns, "pdf", None)
    args = {
        k: v
        for k, v in vars(ns).items()
        if k not in ("cmd", "pdf") and v is not None and v is not False
    }
    args["op"] = cmd_map.get(ns.cmd, ns.cmd)
    if args["op"] == "addAnnotation":
        args["rects"] = json.loads(args["rects"])

    result = rpc(args)
    if ns.cmd == "add-item" and pdf_to_attach:
        attached = upload_pdf(ns.lib, result["key"], pdf_to_attach)
        result["attachmentKey"] = attached.get("attachmentKey")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--serve"]:
            serve()
        else:
            main()
    except (OSError, ValueError, json.JSONDecodeError, subprocess.SubprocessError) as exc:
        raise SystemExit(
            f"{exc} — ensure Zotero is running locally and (on remote hosts) Remote SSH is connected in Zotero for Orca."
        )
