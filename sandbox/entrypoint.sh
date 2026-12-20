#!/bin/sh
if command -v tirion >/dev/null 2>&1 && [ -n "$BROWNOUT_ANTHROPIC_KEY" ]; then
  export TIRION_HOME="${TIRION_HOME:-/tmp/.tirion}"
  if ! mkdir -p "$TIRION_HOME/config" || ! cat << 'EOF' > "$TIRION_HOME/config/user-settings.toml"
[permissions]
allow = ["NetCommand(npm install)", "NetCommand(npm install *)", "NetCommand(npm ci)", "NetCommand(npm ci *)", "NetCommand(npm clean-install)", "NetCommand(npm clean-install *)", "NetCommand(npm view)", "NetCommand(npm view *)", "NetCommand(npm v)", "NetCommand(npm v *)", "NetCommand(npm info)", "NetCommand(npm info *)", "NetCommand(npm show)", "NetCommand(npm show *)", "NetCommand(npm update)", "NetCommand(npm update *)", "NetCommand(npm up)", "NetCommand(npm up *)"]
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
