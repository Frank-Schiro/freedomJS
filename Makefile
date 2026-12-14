-include .env

VENV := .venv
PYTHON := $(VENV)/bin/python
PIP := $(VENV)/bin/pip
PORT ?= 8126
SERVER_PID := /tmp/freedomjs-server.pid

.PHONY: install build clean test-cookies test-contact-congress contact-congress down

install:
	python3 -m venv $(VENV)
	$(PIP) install --upgrade pip
	$(PIP) install -r requirements.txt

build:
	@if [ ! -x "$(PYTHON)" ]; then \
		echo "Virtual environment not found. Run 'make install' first."; \
		exit 1; \
	fi
	$(PYTHON) build.py

clean:
	rm -rf dist $(VENV)

test-cookies:
	python3 examples/cookie-test-server.py

CHAMBER ?= senate
BROWSER ?= chrome

test-contact-congress:
	$(PYTHON) scripts/test_contact_congress.py --chamber $(CHAMBER) --browser $(BROWSER) $(ARGS)

contact-congress:
	@if [ -f $(SERVER_PID) ] && kill -0 $$(cat $(SERVER_PID)) 2>/dev/null; then \
		echo "Server already running (PID $$(cat $(SERVER_PID))) at http://localhost:$(PORT)/examples/contact-congress.html"; \
	else \
		nohup python3 -m http.server $(PORT) --bind 127.0.0.1 >/tmp/freedomjs-server.log 2>&1 & echo $$! > $(SERVER_PID); \
		sleep 0.3; \
		echo "Serving freedomJS at http://localhost:$(PORT)/examples/contact-congress.html (PID $$(cat $(SERVER_PID)) · run 'make down' to stop)"; \
	fi
	@xdg-open "http://localhost:$(PORT)/examples/contact-congress.html" >/dev/null 2>&1 || true

down:
	@if [ -f $(SERVER_PID) ]; then \
		kill $$(cat $(SERVER_PID)) 2>/dev/null && echo "Stopped server (PID $$(cat $(SERVER_PID)))" || echo "Server was not running"; \
		rm -f $(SERVER_PID); \
	else \
		echo "No running server found"; \
	fi
