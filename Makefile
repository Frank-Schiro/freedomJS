VENV := .venv
PYTHON := $(VENV)/bin/python
PIP := $(VENV)/bin/pip

.PHONY: install build clean test-cookies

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
