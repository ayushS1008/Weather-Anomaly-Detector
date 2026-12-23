"""IMD-backed live monitoring service for Weather Anomaly Detector."""

from .web import create_app

__all__ = ["create_app"]
