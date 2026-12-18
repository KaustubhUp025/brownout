#!/bin/sh
if command -v tirion >/dev/null 2>&1 && [ -n "$TIRION_GOOGLE_KEY" ]; then
  echo "$TIRION_GOOGLE_KEY" | tirion auth set google --local >/dev/null 2>&1
  unset TIRION_GOOGLE_KEY
fi
exec "$@"
