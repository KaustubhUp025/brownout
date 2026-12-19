#!/bin/sh
if command -v tirion >/dev/null 2>&1 && [ -n "$TIRION_GOOGLE_KEY" ]; then
  if ! echo "$TIRION_GOOGLE_KEY" | tirion auth set google --local >/dev/null 2>&1; then
    unset TIRION_GOOGLE_KEY
    echo "Error: Failed to set tirion Google authentication key" >&2
    exit 1
  fi
  unset TIRION_GOOGLE_KEY
fi
exec "$@"
