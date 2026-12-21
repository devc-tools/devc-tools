# The devc-sbx-gcloud capture pass (step 0): the Google Cloud CLI behind a logging mitmproxy.
# Built and run by capture.sh; not part of devc-sbx itself. Debian, a base the sandbox supports.
FROM debian:stable-slim

ARG GCLOUD_VERSION=

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*

# google-cloud-cli from Google's apt repository, the route devc-sbx-gcloud's install step takes.
# GCLOUD_VERSION empty: the latest (the summary records which).
RUN mkdir -p -m 755 /etc/apt/keyrings \
 && curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg \
    | gpg --dearmor -o /etc/apt/keyrings/cloud.google.gpg \
 && chmod go+r /etc/apt/keyrings/cloud.google.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" \
    > /etc/apt/sources.list.d/google-cloud-sdk.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
    "google-cloud-cli${GCLOUD_VERSION:+=$GCLOUD_VERSION-0}" \
 && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/mitm && /opt/mitm/bin/pip install --no-cache-dir 'mitmproxy>=11,<13'

# gcloud runs as vscode, as in the sandbox; the proxy and the login stay with root.
RUN useradd -m -s /bin/bash vscode 2>/dev/null || true

COPY addon.py run.sh summarize.py /cap/
RUN chmod 755 /cap/run.sh
ENTRYPOINT ["/cap/run.sh"]
