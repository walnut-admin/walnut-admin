#!/usr/bin/env bash
#
# post-verify.sh 的行为测试 —— 用假的 docker / curl 覆盖各条失败分支，不需要真 Docker。
#
# 运行：bash deploy/post-verify.test.sh
# 退出码：0 全部通过；1 有用例失败
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/post-verify.sh"

pass=0
fail=0

# 假 docker：只实现 post-verify.sh 用到的 `inspect` 与 `logs`
make_fakes() {
  local bin="$1"
  cat > "$bin/docker" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  inspect)
    fmt="$3"
    container="${!#}"
    case "$fmt" in
      *RestartCount*) printf '%s %s\n' "${FAKE_STATUS:-running}" "${FAKE_RESTART:-0}" ;;
      *Config.Image*)
        name="${container#walnut-}"
        printf '%s\n' "${FAKE_IMAGE:-ccr.ccs.tencentyun.com/tron1997/"$name":${FAKE_TAG:-v9.9.9}}"
        ;;
    esac
    ;;
  logs)
    container="${!#}"
    case "$container" in
      *backend*) printf '%s\n' "${FAKE_BACKEND_LOGS:-APP is running in production mode on http://0.0.0.0:3000}" ;;
      *frontend*) printf '%s\n' "${FAKE_FRONTEND_LOGS:-1.2.3.4 - - [t] \"GET / HTTP/1.1\" 200 123}" ;;
      *nginx*) printf '%s\n' "${FAKE_NGINX_LOGS:-1.2.3.4 - - [t] \"GET / HTTP/1.1\" 200 123}" ;;
    esac
    ;;
esac
FAKE

  # 假 curl：`-D -` 时吐响应头（post-verify 的 check_security_headers 用），否则吐状态码。
  # 默认头**故意小写** —— 真 curl 打印的是服务器原样发出的大小写，而判据必须大小写不敏感。
  # 两个域名的头可分别覆盖（`FAKE_HEADERS` 前端 / `FAKE_HEADERS_API` 入口 API），
  # 因为它们是两个并列的 server 块，只覆盖一个正是要防的漏检。
  # `${VAR-default}` 而非 `${VAR:-default}`：**设了但为空**就是「一个头都没有」。
  cat > "$bin/curl" <<'FAKE'
#!/usr/bin/env bash
DEFAULT_HDRS='strict-transport-security: max-age=31536000
x-content-type-options: nosniff
x-frame-options: SAMEORIGIN
referrer-policy: strict-origin-when-cross-origin'
url=""; dump_headers=0
while [ $# -gt 0 ]; do
  case "$1" in
    -D)
      [ "${2:-}" = "-" ] && dump_headers=1
      shift 2 || shift
      continue
      ;;
    https://*) url="$1" ;;
  esac
  shift
done
case "$url" in
  *api.walnut-admin.com*) hdrs="${FAKE_HEADERS_API-$DEFAULT_HDRS}" ;;
  *) hdrs="${FAKE_HEADERS-$DEFAULT_HDRS}" ;;
esac
if [ "$dump_headers" = "1" ]; then
  printf '%s\n' "HTTP/2 200" "$hdrs"
else
  case "$url" in
    *api.walnut-admin.com*/health/*) printf '%s' "${FAKE_HEALTH_CODE:-404}" ;;
    *api.walnut-admin.com*/internal/*) printf '%s' "${FAKE_METRICS_CODE:-404}" ;;
    *api.walnut-admin.com*) printf '%s' "${FAKE_API_CODE:-200}" ;;
    *) printf '%s' "${FAKE_FRONT_CODE:-200}" ;;
  esac
fi
FAKE
  chmod +x "$bin/docker" "$bin/curl"
}

run_case() {
  local name="$1" expected="$2"
  shift 2
  local dir code
  dir="$(mktemp -d)"
  mkdir -p "$dir/deploy" "$dir/bin"
  printf 'IMG_TAG=v9.9.9\n' > "$dir/deploy/.env"
  make_fakes "$dir/bin"

  (
    cd "$dir" || exit 99
    # 场景变量必须以 `env` 方式注入：前缀赋值是解析期语法，不能由 "$@" 展开而来
    PATH="$dir/bin:$PATH" COMPOSE_DIR="$dir/deploy" ITER=2 INTERVAL=1 FAKE_TAG=v9.9.9 \
      env "$@" bash "$SCRIPT" 2 1
  ) > "$dir/log" 2>&1
  code=$?

  if [ "$code" -eq "$expected" ]; then
    printf '✅ %-34s exit=%s\n' "$name" "$code"
    pass=$((pass + 1))
  else
    printf '❌ %-34s exit=%s（期望 %s）\n' "$name" "$code" "$expected"
    sed 's/^/   | /' "$dir/log" | tail -n 12
    fail=$((fail + 1))
  fi
  rm -rf "$dir"
}

FATAL_LOG="Error: Nest can't resolve dependencies of the AppModule"

# 2026-12-19 v0.3.0 首次 Deploy 的真实误报现场（OAI-SearchBot 的 /robots.txt 500；referer 是 `-`，
# 所以旧的「只按 referer 过滤」判据挡不住它，见 deploy/README.md「5xx 判据与外部爬虫噪声」）。
OAI_ROBOTS_500='74.7.230.0 - - [19/Dec/2026:20:13:30 +0000] "GET /robots.txt HTTP/1.1" 500 572 "-" "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; robots.txt; +https://openai.com/searchbot" "-"'
# 真实浏览器的 5xx（UA 里没有爬虫 token，不能因为 UA 里有 Chrome/Safari 就被误豁免）
BROWSER_ROBOTS_500='203.0.113.9 - - [t] "GET /robots.txt HTTP/1.1" 500 572 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" "-"'
# WhatsApp 内置 WebView 的正常移动 UA（带 `WhatsApp/2.26.8.73` 后缀，不是爬虫）。BOT_UA_RE 不能含裸
# `WhatsApp`，否则真实移动浏览器 /robots.txt 的 5xx 会被误豁免（2026-12-20 独立 review P2）。
WHATSAPP_WEBVIEW_500='203.0.113.10 - - [t] "GET /robots.txt HTTP/1.1" 500 572 "-" "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/145.0.0.0 Mobile Safari/537.36 WhatsApp/2.26.8.73" "-"'
# 2026-12-20 0.3.1 首次 Deploy 的真实误报现场：外部扫描器用通用 UA 探测 /boaform/… 导致 nginx 500。
# 这是扫描路径噪声（不是本应用路由），不能因为 UA 是通用 `Mozilla/5.0` 就把它算成应用故障。
BOAFORM_SCANNER_500='186.188.120.53 - - [20/Dec/2026:05:04:42 +0000] "GET /boaform/adminformLogout//boaform/admin/login.asp HTTP/1.0" 500 170 "-" "Mozilla/5.0" "-"'
WP_SCANNER_500='203.0.113.11 - - [t] "GET /wp-admin/install.php HTTP/1.1" 500 572 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36" "-"'

echo "== post-verify.sh 行为测试 =="
run_case '全部正常 → PASS'                 0
run_case '容器未运行 → 失败'               1 FAKE_STATUS=exited
run_case '容器重启过 → 失败'               1 FAKE_RESTART=3
run_case '镜像 tag 不匹配 → 失败'          1 FAKE_IMAGE='ccr.ccs.tencentyun.com/tron1997/backend:v0.0.1'
run_case '后端致命错误 → 立即失败'         1 FAKE_BACKEND_LOGS="$FATAL_LOG"
run_case '前端 5xx → 失败'                 1 FAKE_FRONTEND_LOGS='1.2.3.4 - - [t] "GET / HTTP/1.1" 502 123 "-" "curl/8.0" "-"'
run_case '入口 nginx 5xx → 失败'           1 FAKE_NGINX_LOGS='1.2.3.4 - - [t] "GET / HTTP/1.1" 500 123 "-" "curl/8.0" "-"'
run_case '自家域名 referer 5xx → 失败'     1 FAKE_NGINX_LOGS='1.2.3.4 - - [t] "GET /api HTTP/1.1" 500 123 "https://www.walnut-admin.com/" "Mozilla/5.0" "-"'
run_case '外部 referer /ping 500 → PASS'   0 FAKE_NGINX_LOGS='62.169.151.109 - - [t] "GET /ping HTTP/1.1" 500 572 "http://v1.msplock.vip:8810/ping" "curl/8.0" "-"'
run_case 'OAI-SearchBot 的 /robots.txt 500 → PASS' 0 FAKE_NGINX_LOGS="$OAI_ROBOTS_500"
run_case 'Googlebot 的 5xx → PASS'         0 FAKE_FRONTEND_LOGS='66.249.66.1 - - [t] "GET /sitemap.xml HTTP/1.1" 500 572 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" "-"'
run_case 'bingbot 的 5xx → PASS'           0 FAKE_NGINX_LOGS='40.77.167.1 - - [t] "GET /robots.txt HTTP/1.1" 503 572 "-" "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)" "-"'
run_case 'masscan 扫描器的 5xx → PASS'     0 FAKE_NGINX_LOGS='198.51.100.7 - - [t] "GET / HTTP/1.1" 500 572 "-" "masscan/1.3 (https://github.com/robertdavidgraham/masscan)" "-"'
run_case '爬虫正常 200 → PASS'             0 FAKE_NGINX_LOGS='74.7.230.0 - - [t] "GET /robots.txt HTTP/1.1" 200 30 "-" "Mozilla/5.0 (compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot)" "-"'
run_case '真实浏览器 /robots.txt 500 → 失败' 1 FAKE_NGINX_LOGS="$BROWSER_ROBOTS_500"
run_case 'WhatsApp 内置浏览器 /robots.txt 500 → 失败' 1 FAKE_NGINX_LOGS="$WHATSAPP_WEBVIEW_500"
run_case '扫描器路径 /boaform 500（通用 UA）→ PASS' 0 FAKE_NGINX_LOGS="$BOAFORM_SCANNER_500"
run_case '扫描器路径 /wp-admin 500（通用 UA）→ PASS' 0 FAKE_NGINX_LOGS="$WP_SCANNER_500"
run_case '扫描器路径 5xx 与浏览器 /robots.txt 5xx 共存 → 失败' 1 FAKE_NGINX_LOGS="$BOAFORM_SCANNER_500
$BROWSER_ROBOTS_500"
run_case '应用路径 /auth 5xx（通用 UA）→ 仍失败' 1 FAKE_NGINX_LOGS='203.0.113.12 - - [t] "GET /auth HTTP/1.1" 500 572 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36" "-"'
run_case '/admin 不属扫描器路径白名单 → 仍失败' 1 FAKE_NGINX_LOGS='203.0.113.13 - - [t] "GET /admin HTTP/1.1" 500 572 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36" "-"'
run_case '爬虫 5xx 与浏览器 5xx 共存 → 失败' 1 FAKE_NGINX_LOGS="$OAI_ROBOTS_500
$BROWSER_ROBOTS_500"
run_case '路径含 Googlebot 不豁免浏览器 5xx → 失败' 1 FAKE_NGINX_LOGS='203.0.113.9 - - [t] "GET /Googlebot HTTP/1.1" 500 572 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" "-"'
run_case '前端非 200 → 超时失败'           1 FAKE_FRONT_CODE=503
run_case 'API 非 200 → 超时失败'           1 FAKE_API_CODE=502
run_case '健康探针经 nginx 未被挡（200）→ 失败' 1 FAKE_HEALTH_CODE=200
run_case '指标探针经 nginx 未被挡（200）→ 失败' 1 FAKE_METRICS_CODE=200
run_case '后端无启动标记 → 超时失败'       1 FAKE_BACKEND_LOGS='booting, please wait...'
run_case '安全头全缺 → 超时失败'           1 FAKE_HEADERS=
run_case '只缺 Referrer-Policy → 失败'     1 FAKE_HEADERS='strict-transport-security: max-age=1
x-content-type-options: nosniff
x-frame-options: SAMEORIGIN'
run_case '仅 API 域名缺头 → 失败'          1 FAKE_HEADERS_API=
run_case '安全头取值不同 → 仍 PASS'        0 FAKE_HEADERS='Strict-Transport-Security: max-age=60
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer'

echo
printf '通过 %d，失败 %d\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
