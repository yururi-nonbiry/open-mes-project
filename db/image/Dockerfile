# 公式イメージ同梱の gosu は古い Go 標準ライブラリでビルドされており、Trivy で多数検出されるため、
# 新しい Go で gosu を再ビルドして差し替える。
FROM golang:1.27.5-bookworm AS gosu-build
RUN CGO_ENABLED=0 go install -trimpath -ldflags="-s -w" github.com/tianon/gosu@1.20

FROM postgres:15.20-bookworm
COPY --from=gosu-build /go/bin/gosu /usr/local/bin/gosu
