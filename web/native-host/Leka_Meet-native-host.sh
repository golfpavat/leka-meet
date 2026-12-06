#!/bin/sh
export PATH="$HOME/.local/bin:/home/golf/.local/share/lubuntu-setup/node/bin:$PATH"
exec "/home/golf/.local/share/lubuntu-setup/node/bin/node" "/home/golf/Documents/Github/Leka_Meet/web/native-host/Leka_Meet-native-host.js" "$@"
