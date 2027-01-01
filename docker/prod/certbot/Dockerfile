FROM certbot/certbot:latest@sha256:413b8d8eecba42541b89c2e0fa9bcc858ac110447371a7f4fd79b789283344dc

# Install docker-cli to allow interaction with Docker daemon after issuing certificates
RUN apk add --no-cache docker-cli

COPY entrypoint.sh /entrypoint.sh
COPY deploy-hook.sh /deploy-hook.sh
RUN chmod +x /entrypoint.sh /deploy-hook.sh

ENTRYPOINT ["/entrypoint.sh"]
