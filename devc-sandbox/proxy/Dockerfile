# devc-sandbox-proxy: the credential-injecting GitHub proxy run beside each devc-sandbox.
#   docker build -t devc-sandbox-proxy:dev devc-sandbox/proxy
#   docker run --rm devc-sandbox-proxy:dev version

FROM golang:1.27-alpine AS build
ARG VERSION=dev
WORKDIR /src
COPY go.mod ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
      -o /out/devc-sandbox-proxy ./cmd/devc-sandbox-proxy

# git runs the check clones (fetch, index-pack, merge-base); ca-certificates for github.com.
FROM alpine:3.22
RUN apk add --no-cache git ca-certificates \
 && addgroup -S -g 10001 proxy \
 && adduser -S -D -H -u 10001 -G proxy -h /var/lib/devc-sandbox proxy \
 && mkdir -p /var/lib/devc-sandbox /run/devc-sandbox \
 && chown proxy:proxy /var/lib/devc-sandbox
COPY --from=build /out/devc-sandbox-proxy /usr/local/bin/devc-sandbox-proxy
USER proxy:proxy
WORKDIR /var/lib/devc-sandbox
EXPOSE 3128
ENTRYPOINT ["devc-sandbox-proxy"]
