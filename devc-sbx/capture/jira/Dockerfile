# The devc-sbx-jira capture pass (step 0): Atlassian's acli behind a logging mitmproxy.
# Built and run by capture.sh; not part of devc-sbx itself. Ubuntu, like the sandbox's base image.
FROM ubuntu:24.04

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*

# acli from Atlassian's apt repository (developer.atlassian.com/cloud/acli/guides/install-linux/):
# this step answers the plan's question 7 (does the apt route work on the sandbox's base?).
RUN mkdir -p -m 755 /etc/apt/keyrings \
 && curl -fsSL https://acli.atlassian.com/gpg/public-key.asc \
    | gpg --dearmor -o /etc/apt/keyrings/acli-archive-keyring.gpg \
 && chmod go+r /etc/apt/keyrings/acli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/acli-archive-keyring.gpg] https://acli.atlassian.com/linux/deb stable main" \
    > /etc/apt/sources.list.d/acli.list \
 && apt-get update && apt-get install -y --no-install-recommends acli \
 && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/mitm && /opt/mitm/bin/pip install --no-cache-dir 'mitmproxy>=11,<13'

# acli runs as vscode, as in the sandbox; the proxy and the real token stay with root.
RUN useradd -m -s /bin/bash vscode 2>/dev/null || true

COPY addon.py run.sh summarize.py /cap/
RUN chmod 755 /cap/run.sh
ENTRYPOINT ["/cap/run.sh"]
