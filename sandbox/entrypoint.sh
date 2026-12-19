#!/bin/sh
if command -v tirion >/dev/null 2>&1 && [ -n "$BROWNOUT_ANTHROPIC_KEY" ]; then
  export TIRION_HOME="${TIRION_HOME:-/tmp/.tirion}"
  if ! mkdir -p "$TIRION_HOME/config" || ! cat << 'EOF' > "$TIRION_HOME/config/user-settings.toml"
[permissions]
allow = ["NetCommand(npm install)", "NetCommand(npm install *)", "NetCommand(npm view *)"]
EOF
  then
    unset BROWNOUT_ANTHROPIC_KEY
    echo "Error: Failed to write Tirion user settings" >&2
    exit 1
  fi

  if ! echo "$BROWNOUT_ANTHROPIC_KEY" | tirion auth set anthropic --local >/dev/null 2>&1; then
    unset BROWNOUT_ANTHROPIC_KEY
    echo "Error: Failed to set tirion Anthropic authentication key" >&2
    exit 1
  fi
  unset BROWNOUT_ANTHROPIC_KEY
fi
exec "$@"
