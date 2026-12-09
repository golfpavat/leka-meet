#!/bin/sh
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
exec bun "$(dirname "$0")/Leka_Meet-native-host.js" "$@"
