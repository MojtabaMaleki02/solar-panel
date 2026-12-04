#!/bin/bash
# Double-click to start Solar check. The first start installs what it needs (a minute or two).
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  echo "First start: setting up (only needed once)..."
  python3 -m venv .venv && .venv/bin/pip install -q --upgrade pip && .venv/bin/pip install -q -r requirements.txt || {
    echo "Setup failed. Make sure Python 3.10 or newer is installed."; read -r -p "Press Enter to close."; exit 1; }
fi
exec .venv/bin/python -m app
