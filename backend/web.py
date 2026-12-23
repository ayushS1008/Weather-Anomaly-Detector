"""Flask application: serves the dashboard and the normalized live API."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from flask import Flask, jsonify, request, send_from_directory

from .config import IMDSettings
from .imd import IMDClient, IMDConfigError
from .scheduler import CollectorScheduler
from .service import LiveService
from .store import ReadingStore


def create_app(
    settings: IMDSettings | None = None,
    *,
    store: ReadingStore | None = None,
    client: IMDClient | Any | None = None,
    detector: Any | None = None,
    start_scheduler: bool = False,
    clock: Any | None = None,
) -> Flask:
    settings = settings or IMDSettings.from_env()
    static_dir = Path(settings.static_dir)
    app = Flask(__name__, static_folder=str(static_dir), static_url_path="")
    app.json.sort_keys = False

    reading_store = store or ReadingStore(settings.db_path)
    live_client = client
    if live_client is None and settings.configured:
        live_client = IMDClient(settings)
    service_kwargs: dict[str, Any] = {}
    if clock is not None:
        service_kwargs["clock"] = clock
    service = LiveService(settings, reading_store, live_client, detector, **service_kwargs)
    app.extensions["live_service"] = service

    if start_scheduler and settings.configured:
        scheduler = CollectorScheduler(service)
        scheduler.start()
        app.extensions["imd_scheduler"] = scheduler

    @app.after_request
    def api_cache_headers(response: Any) -> Any:
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
            response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/")
    def index() -> Any:
        return send_from_directory(static_dir, "index.html")

    @app.get("/api/status")
    def api_status() -> Any:
        return jsonify(service.status())

    @app.get("/api/live/dataset")
    def api_live_dataset() -> Any:
        return jsonify(service.snapshot())

    @app.post("/api/live/refresh")
    def api_live_refresh() -> Any:
        try:
            result = service.refresh()
        except IMDConfigError as exc:
            return (
                jsonify(
                    {
                        "ok": False,
                        "error": {
                            "code": exc.code,
                            "message": str(exc),
                            "missing": exc.missing,
                        },
                        "status": service.status(),
                    }
                ),
                503,
            )
        if result["refreshed"] == 0 and result["failed"] > 0:
            result["error"] = {
                "code": "imd_refresh_failed",
                "message": "IMD refresh failed for every configured station. Review the station errors and connection status.",
            }
            return jsonify(result), 502
        return jsonify(result), 200

    @app.errorhandler(404)
    def not_found(error: Any) -> Any:
        if request.path.startswith("/api/"):
            return jsonify({"ok": False, "error": {"code": "not_found", "message": "Resource not found."}}), 404
        return error

    return app
