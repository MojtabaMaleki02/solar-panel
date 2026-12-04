# Start and stop the platform in the background.
#   make up       start it (sets itself up the first time) and print the address
#   make down     stop it
#   make status   is it running?
#   make logs     follow its log (Ctrl+C to stop following)
#   make test     run the tests
# Settings such as SOLAR_LANGFLOW_URL / SOLAR_LANGFLOW_API_KEY can go in a .env file (not in git).

PY  := .venv/bin/python
RUN := .run
PID := $(RUN)/app.pid
LOG := $(RUN)/app.log

.PHONY: up down status logs test

$(PY):
	python3 -m venv .venv
	.venv/bin/pip install -q -r requirements.txt

up: $(PY)
	@mkdir -p $(RUN)
	@if [ -f $(PID) ] && kill -0 $$(cat $(PID)) 2>/dev/null; then \
		echo "Already running: $$(grep -o 'http://[^ ]*' $(LOG) | head -1)"; exit 0; fi; \
	set -a; [ -f .env ] && . ./.env; set +a; \
	PYTHONUNBUFFERED=1 nohup $(PY) -m app --no-browser > $(LOG) 2>&1 & echo $$! > $(PID); \
	for i in $$(seq 1 30); do \
		url=$$(grep -o 'http://[^ ]*' $(LOG) | head -1); \
		if [ -n "$$url" ] && curl -sf "$${url}healthz" > /dev/null; then echo "Running at $$url"; exit 0; fi; \
		kill -0 $$(cat $(PID)) 2>/dev/null || break; sleep 1; done; \
	echo "It did not start. Last lines of $(LOG):"; tail -20 $(LOG); rm -f $(PID); exit 1

down:
	@if [ -f $(PID) ] && kill -0 $$(cat $(PID)) 2>/dev/null; then \
		pid=$$(cat $(PID)); kill $$pid; while kill -0 $$pid 2>/dev/null; do sleep 0.2; done; rm -f $(PID); echo "Stopped."; \
	else rm -f $(PID); echo "Not running."; fi

status:
	@if [ -f $(PID) ] && kill -0 $$(cat $(PID)) 2>/dev/null; then \
		echo "Running at $$(grep -o 'http://[^ ]*' $(LOG) | head -1)"; else echo "Not running."; fi

logs:
	@tail -f $(LOG)

test: $(PY)
	.venv/bin/pip install -q -r requirements-dev.txt
	.venv/bin/pytest -q
