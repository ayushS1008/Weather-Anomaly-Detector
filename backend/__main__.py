"""Run the IMD live dashboard locally: ``python -m backend``."""

from __future__ import annotations

import os

from dotenv import load_dotenv

from .config import ROOT_DIR
from .web import create_app


def main() -> None:
    load_dotenv(ROOT_DIR / ".env", override=False)
    app = create_app(start_scheduler=True)
    host = os.getenv("IMD_HOST", "127.0.0.1")
    port = int(os.getenv("IMD_PORT", "8000"))
    app.run(host=host, port=port, debug=False, threaded=True, use_reloader=False)


if __name__ == "__main__":
    main()
