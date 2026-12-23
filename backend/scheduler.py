"""Small dependency-free background collector for unattended refreshing."""

from __future__ import annotations

import logging
import threading

from .imd import IMDError
from .service import LiveService


log = logging.getLogger(__name__)


class CollectorScheduler:
    def __init__(self, service: LiveService, *, interval_seconds: int | None = None) -> None:
        self.service = service
        self.interval_seconds = max(60, int(interval_seconds or service.settings.collect_interval_seconds))
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self.service.scheduler_enabled = True
        self._thread = threading.Thread(target=self._run, name="imd-collector", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.service.refresh()
            except IMDError as exc:
                log.warning("IMD collection skipped: %s", exc)
            except Exception:  # Keep a background collector alive after an unexpected fault.
                log.exception("Unexpected failure during IMD collection")
            if self._stop_event.wait(self.interval_seconds):
                break

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2)
        self.service.scheduler_enabled = False
