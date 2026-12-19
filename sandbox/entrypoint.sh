#!/bin/sh
if command -v tirion >/dev/null 2>&1 && [ -n "$TIRION_GOOGLE_KEY" ]; then
  export TIRION_HOME="${TIRION_HOME:-/tmp/.tirion}"
  if ! mkdir -p "$TIRION_HOME/config" || ! cat << 'EOF' > "$TIRION_HOME/config/user-settings.toml"
[permissions]
allow = ["NetCommand(npm install)", "NetCommand(npm install *)", "NetCommand(npm view *)"]
EOF
  then
    unset TIRION_GOOGLE_KEY
    echo "Error: Failed to write Tirion user settings" >&2
    exit 1
  fi

  if ! echo "$TIRION_GOOGLE_KEY" | tirion auth set google --local >/dev/null 2>&1; then
    unset TIRION_GOOGLE_KEY
    echo "Error: Failed to set tirion Google authentication key" >&2
    exit 1
  fi
  unset TIRION_GOOGLE_KEY
fi
exec "$@"
