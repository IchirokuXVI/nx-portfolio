FROM nginx:latest@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7
RUN rm -rf /usr/share/nginx/html/*
COPY nginx-static-app.conf /etc/nginx/nginx.conf
EXPOSE 80
