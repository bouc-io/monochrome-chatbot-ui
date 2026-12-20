#!/bin/sh
set -e

# Render the runtime configuration the browser reads as window.ENV. dist/runtime/ is
# the only writable path (an emptyDir in the cluster); index.html already loads it.
envsubst < /app/env.template.js > /app/dist/runtime/env.js

# Start the application
exec serve -s dist -l 3000
