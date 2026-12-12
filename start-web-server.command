#!/bin/bash
cd "$(dirname "$0")"
IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "localhost")
PORT=8792

if lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  echo "=================================================="
  echo "  RecallDeck.app 已经在运行局域网同步服务！"
  echo "  直接打开 RecallDeck.app 点「同 Wi-Fi 同步 / 备份」"
  echo "  用手机扫描里面的二维码即可打开并共享记忆："
  echo "  http://$IP:$PORT"
  echo "=================================================="
  exit 0
fi

echo "=================================================="
echo "  RecallDeck 同 Wi-Fi 共享记忆服务已启动！"
echo "  Mac 访问:    http://localhost:$PORT"
echo "  iPhone 访问: http://$IP:$PORT (需连接同一 Wi-Fi)"
echo "=================================================="
python3 ./sync-server.py $PORT
