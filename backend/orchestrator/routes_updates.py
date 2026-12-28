"""Routes for pending toast notifications and app auto-updates."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from . import updates
from .api_access import require_bearer_for_non_loopback
from .config import load_settings
from .schemas import UpdateCurrentRequest

router = APIRouter()


def _update_http(exc: updates.UpdateError) -> HTTPException:
    status = 409 if exc.code in {"no-asset", "already-current", "bad-url", "bad-name", "too-large"} else 502
    return HTTPException(status_code=status, detail=exc.code)


@router.get("/api/toasts/pending")
def pending_toasts():
    from .toasts import drain

    return {"toasts": drain()}


@router.get("/api/updates/latest")
def updates_latest(current: str = "0.0.0", force: bool = False):
    try:
        return updates.check_latest(current, force=force)
    except updates.UpdateError as exc:
        raise _update_http(exc) from exc


@router.post("/api/updates/open")
def updates_open(payload: UpdateCurrentRequest, request: Request):
    require_bearer_for_non_loopback(request, load_settings())
    try:
        url = updates.open_release_page(payload.current)
    except updates.UpdateError as exc:
        raise _update_http(exc) from exc
    return {"ok": True, "url": url}


@router.post("/api/updates/install")
def updates_install(payload: UpdateCurrentRequest, request: Request):
    require_bearer_for_non_loopback(request, load_settings())
    try:
        return updates.install_latest(payload.current)
    except updates.UpdateError as exc:
        raise _update_http(exc) from exc


@router.get("/api/updates/progress")
def update_progress():
    return updates.download_progress()


@router.post("/api/updates/cancel")
def cancel_update():
    return updates.cancel_download()
