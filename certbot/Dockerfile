FROM certbot/certbot:v5.12.1

# NginxコンテナをリロードするためにDocker CLIをインストールします
# (証明書更新後のpost-hookで 'docker kill -s HUP ...' を実行するため)
RUN apk upgrade --no-cache && apk add --no-cache docker-cli