#!/bin/sh
# Writes .env for the Lightsail stack with fresh random secrets.
#
#   sh make-env.sh yourname.duckdns.org
#
# Refuses to overwrite an existing .env: the database password in it is
# baked into the database volume the first time Postgres starts, and the
# pepper changes every visitor hash, so replacing it by accident breaks things.
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: sh make-env.sh <your domain, e.g. yourname.duckdns.org>" >&2
  exit 1
fi

cd "$(dirname "$0")"

if [ -e .env ]; then
  echo ".env already exists. Not overwriting it." >&2
  exit 1
fi

secret() { openssl rand -base64 48 | tr '+/' '-_' | tr -d '=\n'; }

umask 077
cat > .env <<EOF
DOMAIN=$1
POSTGRES_PASSWORD=$(secret)
JWT_ACCESS_SECRET=$(secret)
JWT_REFRESH_SECRET=$(secret)
IP_HASH_PEPPER=$(secret)
IMAGE_TAG=latest
EOF

echo "Wrote .env for https://$1 (readable only by you). Keep a copy somewhere safe."
