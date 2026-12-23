#!/usr/bin/env python3
"""Read-only CLI & SSH stdio bridge for the user's local Zotero library. Stdlib only."""

import argparse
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
MAX_REPLY = 6 * 1024 * 1024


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
                    peer.settimeout(5)
                    if not same_uid(peer):
                        continue
                    try:
                        with peer.makefile("rb") as stream:
                            line = stream.readline(131073)
                        if not line.endswith(b"\n") or len(line) > 131072:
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
    sibling = Path(__file__).resolve().parents[2] / "bridge" / "local.mjs"
    if sibling.is_file():
        return sibling
    return None


def rpc(args):
    message = json.dumps(args, ensure_ascii=True).encode("ascii")
    if len(message) > 130000:
        raise ValueError("Request exceeds size limit")
    if os.name != "nt" and Path(ADDRESS).exists():
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(70)
            client.connect(ADDRESS)
            client.sendall(message + b"\n")
            with client.makefile("rb") as stream:
                response = json.loads(stream.readline(MAX_REPLY + 1))
    else:
        entry = local_bridge_entry()
        if entry is None:
            if os.name != "nt":
                raise OSError(
                    "Zotero SSH bridge is offline. Open Zotero for Orca on your desktop, go to Settings -> Remote SSH, and connect this host."
                )
            raise OSError("Local Zotero plugin bridge not found. Open Zotero for Orca once to register it.")
        response = json.loads(
            subprocess.check_output(["node", str(entry)], input=message, timeout=75)
        )
    if "error" in response:
        raise ValueError(response["error"])
    return response["data"]


def main():
    parser = argparse.ArgumentParser(
        description="Read-only access to your local Zotero library from local or remote SSH chats."
    )
    parser.add_argument("--lib", default="users/0", help="Library scope: users/0 or groups/<id>")
    commands = parser.add_subparsers(dest="op", required=True)
    commands.add_parser("status", help="Check connection, item count and group libraries")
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
    text = commands.add_parser("text", help="Read PDF text by 1-based physical page range")
    text.add_argument("key", help="PDF attachment key")
    text.add_argument("--page", type=int, help="First page (1-based)")
    text.add_argument("--count", type=int, help="Number of pages (1-12)")

    ns = parser.parse_args()
    args = {k: v for k, v in vars(ns).items() if v is not None and v is not False}
    print(json.dumps(rpc(args), ensure_ascii=False))


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--serve"]:
            serve()
        else:
            main()
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise SystemExit(
            f"{exc} — ensure Zotero is running locally and (on remote hosts) Remote SSH is connected in Zotero for Orca."
        )
