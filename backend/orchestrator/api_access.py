"""Keep desktop control endpoints private when the public API binds to LAN."""

import hmac
import re

from fastapi import HTTPException, Request
from starlette.responses import JSONResponse

from .config import AppSettings


DESKTOP_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
DEV_ORIGIN_PATTERN = r"https?://(localhost|127\.0\.0\.1):1420"


class DesktopAccessMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"} or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return

        client = scope.get("client")
        headers = dict(scope.get("headers", []))
        origin = headers.get(b"origin", b"").decode("latin-1")
        local = bool(client and client[0] in {"127.0.0.1", "::1", "::ffff:127.0.0.1"})
        trusted_origin = not origin or origin in DESKTOP_ORIGINS or re.fullmatch(DEV_ORIGIN_PATTERN, origin)
        if local and trusted_origin:
            await self.app(scope, receive, send)
            return

        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
        else:
            response = JSONResponse({"detail": "Desktop endpoints require a local, trusted client."}, status_code=403)
            await response(scope, receive, send)


def require_bearer_for_non_loopback(request: Request, settings: AppSettings) -> None:
    """When bound on 0.0.0.0, LAN clients must present the configured Bearer token.

    Loopback UI (Tauri -> 127.0.0.1) stays unauthenticated so the tray/badge keep working.
    """
    client = (request.client.host if request.client else "") or ""
    if client in {"127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"}:
        return
    token = settings.api_bearer_token.strip()
    auth = request.headers.get("authorization", "")
    if not token or not hmac.compare_digest(auth, f"Bearer {token}"):
        raise HTTPException(status_code=401, detail="Invalid or missing Bearer token.")
