# The homemade server only. Used to show that the container has no way out.
FROM node@sha256:d649c27dae7ba0137b3cef5dd75baa422c08dc3d9e3fc0c23dfb172dc3cc6436
LABEL correctness.package=none:homemade-server@1.0.0
COPY homemade-server.mjs /app/server.mjs
ENTRYPOINT ["node", "/app/server.mjs"]
