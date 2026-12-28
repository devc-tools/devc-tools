# The devc-sbx-cloudflare capture pass: wrangler behind a logging mitmproxy.
# Built and run by capture.sh; not part of devc-sbx itself.
FROM node:lts-trixie-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl iptables python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/mitm && /opt/mitm/bin/pip install --no-cache-dir 'mitmproxy>=11,<13'

ARG WRANGLER_VERSION=latest
ARG CACHE_DAY=
RUN echo "wrangler@$WRANGLER_VERSION ($CACHE_DAY)" \
 && npm install -g "wrangler@$WRANGLER_VERSION" && wrangler --version

# wrangler runs as vscode, as in the sandbox; the proxy and the real token stay with root.
RUN useradd -m -s /bin/bash vscode

COPY addon.py run.py summarize.py /cap/
ENTRYPOINT ["python3", "-u", "/cap/run.py"]
