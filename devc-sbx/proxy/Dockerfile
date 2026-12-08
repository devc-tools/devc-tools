# devc-sbx-proxy: the credential-injecting GitHub proxy run beside each devc-sbx.
#   docker build -t devc-sbx-proxy:dev devc-sbx/proxy
#   docker run --rm devc-sbx-proxy:dev version

FROM golang:1.27-alpine AS build
ARG VERSION=dev
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
      -o /out/devc-sbx-proxy ./cmd/devc-sbx-proxy

# git runs the check clones (fetch, index-pack, merge-base); ca-certificates for github.com.
FROM alpine:3.22
RUN apk add --no-cache git ca-certificates \
 && addgroup -S -g 10001 proxy \
 && adduser -S -D -H -u 10001 -G proxy -h /var/lib/devc-sbx proxy \
 && mkdir -p /var/lib/devc-sbx /run/devc-sbx \
 && chown proxy:proxy /var/lib/devc-sbx
COPY --from=build /out/devc-sbx-proxy /usr/local/bin/devc-sbx-proxy
USER proxy:proxy
WORKDIR /var/lib/devc-sbx
EXPOSE 3128
ENTRYPOINT ["devc-sbx-proxy"]
