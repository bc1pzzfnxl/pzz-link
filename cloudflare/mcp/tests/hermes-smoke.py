#!/usr/bin/env python3
"""Hermes-compatible smoke test for the Workers MCP module.

Uses the same Python MCP SDK (mcp 2.x + httpx2) that Hermes uses:
1. probes `server/discover` first like Hermes protocol=auto and falls back to
   `initialize` when the server rejects it;
2. lists tools and calls `pzz_link_status` + `list_bookmarks`.

Usage:
    MCP_URL=http://127.0.0.1:18090/mcp-private MCP_TOKEN=... \
        python cloudflare/mcp/tests/hermes-smoke.py
    MCP_URL=http://127.0.0.1:18090/mcp python cloudflare/mcp/tests/hermes-smoke.py

Run it with the Hermes environment interpreter (the one with `mcp` 2.x):
    ~/.hermes/installs/<id>/environments/<id>/venv/bin/python
"""

import asyncio
import json
import os
import sys

try:
    import httpx2 as httpx
except ImportError:  # older Hermes installs ship plain httpx
    import httpx  # type: ignore[no-redef]

from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

EXPECTED_PUBLIC = {
    "pzz_link_status",
    "list_bookmarks",
    "get_bookmark",
    "search_bookmarks",
    "list_tags",
    "get_tag",
    "collection_stats",
    "find_duplicates",
    "export_bookmarks",
}


async def main() -> int:
    url = os.environ.get("MCP_URL", "http://127.0.0.1:18090/mcp")
    token = os.environ.get("MCP_TOKEN", "").strip()
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    expected_count = 9 if url.rstrip("/").endswith("/mcp") else 18

    async with httpx.AsyncClient(headers=headers, timeout=httpx.Timeout(30.0)) as client:
        async with streamable_http_client(url, http_client=client) as (read_stream, write_stream):
            async with ClientSession(read_stream, write_stream) as session:
                fallback = False
                try:
                    await session.discover()
                except Exception as exc:  # noqa: BLE001 - mirror Hermes auto fallback
                    fallback = True
                    print(f"server/discover rejected as expected: {type(exc).__name__}")
                if fallback:
                    init = await session.initialize()
                    print(f"initialize negotiated protocol {init.protocol_version}")
                tools = await session.list_tools()
                names = [tool.name for tool in tools.tools]
                if len(names) != expected_count:
                    print(f"expected {expected_count} tools, got {len(names)}: {names}")
                    return 1
                if expected_count == 9 and set(names) != EXPECTED_PUBLIC:
                    print(f"unexpected public tool set: {names}")
                    return 1
                result = await session.call_tool("pzz_link_status", {})
                payload = result.structured_content or json.loads(result.content[0].text)
                listed = await session.call_tool("list_bookmarks", {"limit": 1})
                listed_payload = listed.structured_content or json.loads(listed.content[0].text)
                print(
                    json.dumps(
                        {
                            "ok": True,
                            "url": url,
                            "tools": len(names),
                            "write_enabled": payload["data"]["write_enabled"],
                            "role": payload["data"]["role"],
                            "items": payload["data"]["items"],
                            "listed_total": listed_payload["data"]["total"],
                        },
                        indent=2,
                    )
                )
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
