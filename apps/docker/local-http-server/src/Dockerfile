FROM nginx:latest@sha256:fcc9c3ed2bead1478188a20f03ce67b022d01c2958cb5f3ddf99e92960a88c04
RUN rm -rf /usr/share/nginx/html/*
COPY nginx-static-app.conf /etc/nginx/nginx.conf
EXPOSE 80
