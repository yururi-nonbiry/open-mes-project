# 特定のバージョンのNginxをベースイメージとして使用します
FROM nginx:1.31.0-alpine

# ベースイメージ作成後に公開された修正版へOSパッケージを更新します(タグは固定したまま)
RUN apk upgrade --no-cache

# カスタム設定ファイルをコンテナ内にコピーします
COPY ./nginx.conf /etc/nginx/conf.d/default.conf