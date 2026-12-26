#!/usr/bin/env python3
"""
Small MCP client for testing nexus_mcp.py over real stdio, the way Claude talks to it.

  python test_client.py list                       -> tool names
  python test_client.py view_sheet '{"drawing_id": 3, "page": 12}' [--out DIR]
  python test_client.py --batch calls.json [--out DIR]   (calls.json = [["tool", {args}], ...], one server session; ["sleep", {"s": 5}] pauses)

Images in results are saved as PNG files in --out (default: current folder) and their paths printed.
Settings for the server (NEXUS_API, NEXUS_DATA_DIR, NEXUS_AUTHOR) are passed through the environment.
"""
import base64
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


class Client:
    def __init__(self):
        self.p = subprocess.Popen([sys.executable, str(HERE / "nexus_mcp.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.n = 0
        r = self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}})
        self.info = r
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def send(self, m):
        self.p.stdin.write((json.dumps(m) + "\n").encode())
        self.p.stdin.flush()

    def rpc(self, method, params):
        self.n += 1
        self.send({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params})
        line = self.p.stdout.readline()
        if not line:
            raise SystemExit("server closed")
        r = json.loads(line)
        assert r.get("id") == self.n, r
        if "error" in r:
            raise RuntimeError(r["error"])
        return r["result"]

    def call(self, name, args):
        return self.rpc("tools/call", {"name": name, "arguments": args})

    def close(self):
        self.p.stdin.close()
        self.p.wait(10)


def show(res, out: Path, tag: str):
    for i, c in enumerate(res["content"]):
        if c["type"] == "image":
            out.mkdir(parents=True, exist_ok=True)
            f = out / f"{tag}-{i}.png"
            f.write_bytes(base64.b64decode(c["data"]))
            print(f"[image saved: {f}]")
        else:
            print(c["text"])
    if res.get("isError"):
        print("!! isError")


def main():
    a = sys.argv[1:]
    out = Path(".")
    if "--out" in a:
        i = a.index("--out")
        out = Path(a[i + 1])
        del a[i:i + 2]
    c = Client()
    try:
        if a[0] == "list":
            for t in c.rpc("tools/list", {})["tools"]:
                print(t["name"], "-", t["description"][:90])
        elif a[0] == "--batch":
            calls = json.loads(Path(a[1]).read_text(encoding="utf-8"))
            for k, (name, args) in enumerate(calls):
                if name == "sleep":  # ["sleep", {"s": 5}] pauses between calls (to watch the app)
                    time.sleep(float(args.get("s", 1)))
                    continue
                t = time.time()
                print(f"\n=== {name} {json.dumps(args)[:200]}")
                show(c.call(name, args), out, f"{k:02d}-{name}")
                print(f"--- {time.time() - t:.2f}s")
        else:
            show(c.call(a[0], json.loads(a[1]) if len(a) > 1 else {}), out, a[0])
    finally:
        c.close()


if __name__ == "__main__":
    main()
