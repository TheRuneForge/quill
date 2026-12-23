"""En lokal proxy som bara släpper ut HTTPS till publika adresser.

Webbläsaren frågar proxyn för varje anslutning, även efter omdirigeringar, så en
sida kan inte leda skraparen in i det lokala nätet. Proxyn ansluter till den
adress den har kontrollerat, så ett DNS-svar kan inte bytas mellan kontroll och
anslutning.
"""
from __future__ import annotations

import asyncio
import functools
import ipaddress
import socket
import threading

import requests


async def public_address(host: str) -> str | None:
    """En av värdens adresser, om alla dess adresser är publika."""
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        addresses = [info[4][0] for info in infos]
        if addresses and all(ipaddress.ip_address(a.split("%")[0]).is_global for a in addresses):
            return addresses[0]
    except (OSError, ValueError):
        # Okänt värdnamn eller oläslig adress räknas som inte publik.
        return None
    return None


async def _pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    except OSError:
        # Någon av sidorna lade på; anslutningen stängs nedan.
        return
    finally:
        writer.close()


async def _handle(client: asyncio.StreamReader, reply: asyncio.StreamWriter) -> None:
    try:
        request = await asyncio.wait_for(client.readuntil(b"\r\n\r\n"), 30)
        method, target = request.split(b"\r\n", 1)[0].decode("latin-1").split(" ")[:2]
        host, _, port = target.rpartition(":")
        address = await public_address(host.strip("[]")) if method == "CONNECT" and port == "443" else None
        if address is None:
            reply.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            reply.close()
            return
        upstream, sender = await asyncio.wait_for(asyncio.open_connection(address, 443), 30)
        reply.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
    except (TimeoutError, OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        reply.close()
        return
    await asyncio.gather(_pipe(client, sender), _pipe(upstream, reply))


async def start_proxy() -> tuple[asyncio.Server, str]:
    server = await asyncio.start_server(_handle, "127.0.0.1", 0)
    return server, f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"


@functools.cache
def proxy_in_background() -> str:
    """En proxy i en egen tråd, för skript som inte själva kör asyncio."""
    loop = asyncio.new_event_loop()
    threading.Thread(target=loop.run_forever, daemon=True).start()
    return asyncio.run_coroutine_threadsafe(start_proxy(), loop).result(10)[1]


@functools.cache
def public_session() -> requests.Session:
    """requests genom proxyn: omdirigeringar kan inte nå det lokala nätet eller gå över HTTP."""
    session = requests.Session()
    proxy = proxy_in_background()
    session.proxies = {"https": proxy, "http": proxy}
    session.trust_env = False
    return session
