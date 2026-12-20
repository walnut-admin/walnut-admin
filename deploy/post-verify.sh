#!/usr/bin/env bash
#
# 部署后验证（post-verify）—— 由 CI 在服务器上调用（见 .github/workflows/deploy.yml）
#
# 为什么需要：`docker compose up -d --wait` 只能证明"容器起来了 + healthcheck 过了"，
# 不能证明"服务真的在正常工作"。本脚本在部署后持续观察一段时间：
#   1) 三个容器的状态与**重启次数**（restart: always 会把崩溃重启伪装成"一直 running"）
#   2) 运行中的镜像 tag 是否就是本次要部署的 tag
#   3) 后端日志：是否出现致命错误、是否出现启动成功标记
#   4) 前端与入口 nginx 日志：是否出现本应用的 5xx（外部 referer 与已知爬虫/扫描 UA 的噪声不计；
#      日志走 stdout，见 deploy/nginx/Dockerfile）
#   5) 端到端请求：经公网域名（--resolve 指回本机）访问前端与 API 静态路由，
#      并确认 /health/ 探针与 /internal/metrics 被入口 nginx 挡成 404（挡板生效）
#   6) 安全响应头：入口 nginx 有没有把 HSTS 等 4 个头发出来（见下方 check_security_headers）
# 轮询期内任一硬条件不满足 → 退出码 1，CI 步骤失败（部署不判成功）。
#
# 用法：post-verify.sh [轮询次数] [间隔秒]   默认 24 × 5s = 2 分钟
set -uo pipefail   # 故意不用 -e：要自己收集失败原因并打印上下文

ITER="${1:-24}"
INTERVAL="${2:-5}"
COMPOSE_DIR="${COMPOSE_DIR:-/home/ubuntu/walnut-admin/deploy}"

CONTAINER_BACKEND="${CONTAINER_BACKEND:-walnut-backend}"
CONTAINER_FRONTEND="${CONTAINER_FRONTEND:-walnut-frontend}"
CONTAINER_NGINX="${CONTAINER_NGINX:-walnut-nginx}"
# worker 是第二个部署单元（同一镜像、不同 CMD，见 docker-compose.yml 的 worker service）。
# 它的失败模式是**静默**的：cron 与密钥轮换停摆，而 api 照常 200 —— 所以必须进部署验证。
# 单机小部署可以不跑 worker，用 RUN_WORKER=0 显式关掉（默认开，宁可报错也不要不报）。
CONTAINER_WORKER="${CONTAINER_WORKER:-walnut-worker}"
RUN_WORKER="${RUN_WORKER:-1}"

CHECKED_CONTAINERS="$CONTAINER_BACKEND $CONTAINER_FRONTEND $CONTAINER_NGINX"
if [ "$RUN_WORKER" != "0" ]; then
  CHECKED_CONTAINERS="$CHECKED_CONTAINERS $CONTAINER_WORKER"
fi

FRONT_DOMAIN="${FRONT_DOMAIN:-www.walnut-admin.com}"
API_DOMAIN="${API_DOMAIN:-api.walnut-admin.com}"
API_PROBE_PATH="${API_PROBE_PATH:-/w/v1/static/images/demo.png}"
# 探针只服务编排层：入口 nginx 应把它挡成 404（deploy/nginx/conf.d/api.conf 的 /health/ location）
HEALTH_PROBE_PATH="${HEALTH_PROBE_PATH:-/health/ready}"
# 指标端点（R3-B0）同样只走编排内网：公网必须 404（/internal/ location 是挡板）
METRICS_PROBE_PATH="${METRICS_PROBE_PATH:-/internal/metrics}"

# 后端起不来时的典型特征。保守取值：宁可漏报也不误报，
# 漏报还有 healthcheck 与 --wait 兜底，误报会让部署白白失败。
FATAL_RE='Nest can.t resolve|MODULE_NOT_FOUND|Cannot find module|EADDRINUSE|UnhandledPromiseRejection|ECONNREFUSED|FATAL|SyntaxError|ReferenceError'
# 后端启动成功标记：apps/server/apps/api/src/main.ts 中 app.listen() 之后的 console.log
READY_RE='APP is running in'

BACKEND_READY=0
FRONT_CODE=""
API_CODE=""
HEALTH_CODE=""
METRICS_CODE=""
HEADERS_MISSING=""

say() { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }

die() {
  printf '\n❌ POST-VERIFY FAILED: %s\n' "$*"
  exit 1
}

# ---- 容器状态与重启次数 ----
#
# **不在这里 `die`**（2026-09-30 实测的假红）：部署过程中 `docker compose up -d` 会**重建**容器，
# 重建的那一瞬间按名字 `docker inspect` 是查不到的 ⇒ 原来第一次轮询撞上窗口就整轮判死，
# 报出来的是 `容器 walnut-backend 状态异常：missing`，而实际上后端**Up 且 healthy**（同一轮
# 抓到的现场：`walnut-backend|Up 2 minutes (healthy)`）。整脚本本来就是个"最多 24 次的观察循环"，
# 瞬时状态必须允许重试 ⇒ 这里只记录问题，由主循环决定是否超时失败。
CONTAINERS_BAD=''
check_containers() {
  local c state status restarts bad='' err
  for c in $CHECKED_CONTAINERS; do
    # **不要 `2>/dev/null`**（2026-09-30 实测的第三个坑）：原来把 docker 的报错丢掉、只留一个
    # 自己编的 `missing`，于是"inspector 失败"和"容器真不存在"看起来一模一样，排查被带偏两轮。
    # 现在保留 stderr 并把它写进失败原因里 —— 判据必须把**原因**带出来。
    # 字段名是**顶层** `.RestartCount`，不是 `.State.RestartCount`（2026-09-30 实测的**真根因**）：
    # 写错的那一版会让 `docker inspect` 报
    # `template parsing error: … at <.State.RestartCount>: map has no entry for key "RestartCount"`，
    # 而它原本被 `2>/dev/null` 吞掉，看起来就成了"容器 missing"，把排查带偏了整晚。
    # 教训：判据必须把底层报错**原样带出来**，否则一个字段名就能伪装成完全不同的故障。
    if state="$(docker inspect -f '{{.State.Status}} {{.RestartCount}}' "$c" 2>&1)"; then
      read -r status restarts <<< "$state"
      status="${status:-unknown}"
      restarts="${restarts:-0}"
      if [ "$status" != "running" ]; then
        bad="$bad $c=$status"
      elif [ "$restarts" -ne 0 ]; then
        bad="$bad $c=重启${restarts}次"
      fi
    else
      err="$(printf '%s' "$state" | tr '\n' ' ' | cut -c1-160)"
      bad="$bad $c=inspect失败(${err:-无输出})"
    fi
  done
  CONTAINERS_BAD="${bad# }"
}

# ---- 运行中的镜像 tag 是否与 .env 的 IMG_TAG 一致 ----
# 同样不 `die`：重建窗口镜像 tag 也可能一时对不上，交给主循环的窗口去等。
IMAGE_TAG_BAD=''
check_image_tags() {
  local expected c image bad=''
  expected="$(grep -m1 '^IMG_TAG=' .env 2>/dev/null | cut -d= -f2- | tr -d '"')"
  [ -n "$expected" ] || { IMAGE_TAG_BAD=''; return 0; }
  for c in $CHECKED_CONTAINERS; do
    image="$(docker inspect -f '{{.Config.Image}}' "$c" 2>/dev/null || true)"
    case "$image" in
      *":$expected") ;;
      *) bad="$bad $c=${image:-取不到}" ;;
    esac
  done
  IMAGE_TAG_BAD="${bad# }"
}

# ---- 后端日志：致命错误 / 启动标记 ----
#
# **已知良性噪声的单行豁免**（2026-09-30 实测：它把 v0.1.8 的部署判死过一次）。
#
# 空库首次启动时，`app_setting` 里还没有任何设置，`AppTechCacheAppSettingsService.getSetting`
# 会走 `JSON.parse(undefined)` ⇒ 抛 `SyntaxError: "undefined" is not valid JSON` ⇒ **被它自己的
# catch 接住并返回默认值**（源码里就有 try/catch）—— 也就是说：**这行是「已捕获」的日志噪声，
# 应用照常启动**。而 `FATAL_RE` 里的 `SyntaxError` 会把它判成致命错误。
#
# 为什么必须豁免而不是"让后端别打"：那是应用代码的日志策略，不该由部署脚本要求它改；
# 而且首次部署（空库）**必然**出现这行 ⇒ 不豁免就等于"首次部署永远失败"。
#
# 豁免条件写得**极窄**：要么是那条服务名 + 那句话，要么是**那句消息本身**所在的 stack 行
# （实测：这条日志是**多行**的 —— `SyntaxError: "undefined" is not valid JSON` 在单独一行上，
# 只豁免第一行不够，本地重放当场抓到）。真正的 SyntaxError（别的消息）仍然会命中 FATAL_RE。
BENIGN_RE='AppTechCacheAppSettingsService.*"undefined" is not valid JSON|SyntaxError: "undefined" is not valid JSON'

scan_backend_logs() {
  local logs health
  # 「后端是否就绪」优先看**容器健康状态**（compose 的 healthcheck 探的是 /health/ready，W2-B 起），
  # 而不是日志里的启动标记 —— 2026-09-30 实测出的坑：镜像没变时 compose **不会重建**后端，
  # 于是它的日志里已经积了几个小时的 cron 行，`--tail 300` 早就把启动标记挤出去 ⇒
  # `BACKEND_READY` 永远是 0 ⇒ post-verify 必然跑满 24 轮超时（部署假红）。
  # 健康状态与日志长度无关，且正是 `docker compose up --wait` 判过的同一件事。
  health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$CONTAINER_BACKEND" 2>/dev/null || true)"
  if [ "$health" = "healthy" ]; then
    BACKEND_READY=1
  fi

  # 日志仍然要看：**致命错误**的判据不能因为"没重建容器"而失效（那种情况下更要看老日志）。
  # 窗口从 300 行放宽到 3000 行，避免长时间运行的容器把错误挤出窗口。
  logs="$(docker logs --tail 3000 "$CONTAINER_BACKEND" 2>&1 || true)"
  logs="$(printf '%s\n' "$logs" | grep -Ev "$BENIGN_RE" || true)"
  if printf '%s\n' "$logs" | grep -Eq "$FATAL_RE"; then
    printf '%s\n' "$logs" | grep -E "$FATAL_RE" | tail -n 15
    die "后端日志出现致命错误"
  fi
  # 没有 healthcheck 定义时（health 为空）退回日志标记，且同样用放宽后的窗口。
  if [ "$BACKEND_READY" != "1" ] && printf '%s\n' "$logs" | grep -q "$READY_RE"; then
    BACKEND_READY=1
  fi
}

# ---- 前端 / 入口 nginx 日志：5xx ----
# 只统计「本应用产生的 5xx」：日志格式（deploy/nginx/nginx.conf 的 log_format main）为
#   $remote_addr ... "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent" "$http_x_forwarded_for"
# 两类**外部流量**的 5xx 不计入（它们不是本应用对真实用户是否可用的信号）：
#   1) quoted referer 是外部域名：外部扫描器直接探测 /ping 等路径时会经默认站点返回 500（referer 是
#      外部域名），2026-12-15 实测；所以只认 referer 为 `-` 或自家域名的行。
#   2) User-Agent 命中 BOT_UA_RE 的已知外部爬虫/扫描器（OAI-SearchBot、Googlebot、bingbot、masscan …）。
#      2026-12-19 v0.3.0 首次 Deploy 实测：OAI-SearchBot 的 `GET /robots.txt` 拿到一条 `500 572`
#      （referer `-`），旧判据把它算成应用故障 → 部署假红；当时 front `/`、API probe 都 200、安全头齐全，
#      同一批镜像重跑 Deploy 即通过。爬虫请求来自公网，不反映本应用健康，不能拿它判部署失败。
#
# fail-closed 的部分（仍然会让部署失败）：
#   - 真实浏览器 / 未识别 UA 的 5xx（含 `/robots.txt`）—— 不认识的 UA 一律按应用流量算；
#   - post-verify 自己的探测（curl）等真实应用流量的 5xx。
# 注意：User-Agent 是客户端可以任意伪造的头 —— 这层 UA 过滤只是**降噪**（不把已知爬虫/扫描器的 5xx
# 当成应用健康信号），**不是健康证明**；应用是否可用仍由 `/` 200、API probe 200、健康/指标挡板 404、
# 安全头齐全、容器/镜像/后端日志这些硬条件把关。
# BOT_UA_RE 只放**只在抓取 / 扫描时出现**的明确产品 token（匹配时 grep -Ei，大小写不敏感）：
#   - 不要放 `bot` / `spider` / `crawler` 这类宽泛子串（浏览器 UA / 扩展名可能撞上，误伤 = 漏报）；
#   - 不要放 Chrome / Safari / Firefox / curl / python / Go-http-client 等通用 token
#     （正常浏览器与 post-verify 自己的探测就是这些 UA）；
#   - 不要放聊天 App 的**内置 WebView** 也会带的 token：`WhatsApp`（`WhatsApp/2.x` 同时出现在其链接
#     预览抓取和内置浏览器的正常移动 UA 里）2026-12-20 独立 review 已剔除，并加了「WhatsApp 内置浏览器
#     /robots.txt 500 → 仍失败」回归用例。拿不准是否「只有爬虫才用」的 token 一律不要加 —— 漏掉一个
#     爬虫只会多一次误报，误伤真实浏览器就是漏报。
BOT_UA_RE='OAI-SearchBot|GPTBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|anthropic-ai|PerplexityBot|Perplexity-User|CCBot|Google-Extended|Applebot-Extended|Bytespider|Amazonbot|meta-externalagent|cohere-ai|Diffbot|ImagesiftBot|Omgilibot|YouBot|Googlebot|Google-InspectionTool|bingbot|BingPreview|YandexBot|DuckDuckBot|Baiduspider|Applebot|PetalBot|Sogou web spider|360Spider|YisouSpider|AhrefsBot|SemrushBot|MJ12bot|DotBot|BLEXBot|DataForSeoBot|facebookexternalhit|Twitterbot|Slackbot|Discordbot|TelegramBot|masscan|Nmap|sqlmap|Nikto|WPScan|Nuclei|zgrab|Censys|Shodan'

# 2026-12-20 0.3.1 首次 Deploy 实测：外部扫描器带通用 UA `Mozilla/5.0` 探测
# `/boaform/adminformLogout//boaform/admin/login.asp`，nginx 返回 500 → UA 名单认不出，又被算成应用 5xx。
# 这些请求路径不是本应用路由（同源 SecurityGuard 永久黑名单 + 常见路由器/框架扫描前缀）；按**请求行
# 路径**排除，与 UA 无关。只列明确的扫描/探测前缀（段边界），不排除 `/`、`/auth`、`/api/*`、`/robots.txt`
# 等应用/正常探测路径 —— 真实浏览器、未知 UA 在这些路径上的 5xx 仍 fail-closed。
SCAN_PATH_TOKENS='admin|phpmyadmin|wp-admin|wp-login|wp-content|wp-includes|\.env|\.git|config|backup|console|actuator|manager|webadmin|boaform|cgi-bin|vendor/phpunit|HNAP1|setup\.cgi|GponForm|druid|solr|nacos'

scan_http_logs() {
  local c logs matched noise filtered rc n nb
  # 5xx 行 + quoted referer 为 `-` 或自家域名（字段位置对应 log_format main）
  local app_5xx_re='" 5[0-9]{2} [^ ]+ "(-|https?://(www\.|api\.)?walnut-admin\.com(:[0-9]+)?(/[^"]*)?)"'
  # 「app 5xx 且 UA 字段（referer 后那一对引号里的 $http_user_agent）命中已知爬虫/扫描器」的行：
  # 在 app_5xx_re 后面再拼一个「UA 字段」的引号段 —— 只认 UA 字段里的 token，不认 URL/referer 里的字样
  # （免得请求路径里写个 `/Googlebot` 就能豁免真实 5xx）。
  local bot_5xx_re="${app_5xx_re} \"[^\"]*(${BOT_UA_RE})[^\"]*\""
  # 请求行 `"GET /boaform/... HTTP/1.0"` → `" 5xx`；路径第一段命中扫描前缀（带 / ? 空格 或引号边界）。
  local scanner_5xx_re="\"(GET|POST|HEAD|PUT|DELETE|PATCH|OPTIONS) /(${SCAN_PATH_TOKENS})([/? ]|\\\")[^\"]*\" 5[0-9]{2} "
  local noise_5xx_re="${bot_5xx_re}|${scanner_5xx_re}"
  for c in "$CONTAINER_FRONTEND" "$CONTAINER_NGINX"; do
    logs="$(docker logs --tail 300 "$c" 2>&1 || true)"
    matched="$(printf '%s\n' "$logs" | grep -E "$app_5xx_re" || true)"
    [ -n "$matched" ] || continue
    noise="$(printf '%s\n' "$matched" | grep -Ei "$noise_5xx_re" || true)"
    if [ -n "$noise" ]; then
      nb="$(printf '%s\n' "$noise" | grep -c . || true)"
      nb="${nb:-0}"
      say "容器 $c 有 $nb 条已知爬虫 UA / 扫描器路径的 5xx，已排除出本应用判据（不计入失败）："
      printf '%s\n' "$noise" | tail -n 3 | sed 's/^/   | /'
    fi
    filtered="$(printf '%s\n' "$matched" | grep -Eiv "$noise_5xx_re")"
    rc=$?
    # grep 退出 1 = 剩下的全是爬虫噪声（正常）；退出 >1 = grep 自己出错（正则写坏 / IO 错）。
    # 后者不能因为「过滤失败」就静默放行 —— 回退到未过滤的原始 5xx 集合（fail-closed）。
    if [ "$rc" -gt 1 ]; then
      say "警告：爬虫 UA / 扫描器路径过滤失败（grep exit $rc），按未过滤的 5xx 判据处理"
      filtered="$matched"
    fi
    n="$(printf '%s\n' "$filtered" | grep -c . || true)"
    n="${n:-0}"
    if [ "$n" -gt 0 ]; then
      printf '%s\n' "$filtered" | tail -n 5
      die "容器 $c 出现 $n 条 5xx 响应"
    fi
  done
}

# ---- 端到端：公网域名指回本机，绕过 CDN/公网 DNS ----
#
# `/health/ready` 经入口 nginx 必须 404：探针（raw Express 路由）只服务编排内网，
# nginx 的 `location ^~ /health/` 是挡板。若这里拿到 200，说明挡板被改坏/漏载 ——
# PG / Redis 可用性侦察面已对公网暴露（比探针不可用更严重）。
probe_urls() {
  FRONT_CODE="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$FRONT_DOMAIN:443:127.0.0.1" "https://$FRONT_DOMAIN/" -m 10 || true)"
  API_CODE="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$API_DOMAIN:443:127.0.0.1" "https://$API_DOMAIN$API_PROBE_PATH" -m 10 || true)"
  HEALTH_CODE="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$API_DOMAIN:443:127.0.0.1" "https://$API_DOMAIN$HEALTH_PROBE_PATH" -m 10 || true)"
  METRICS_CODE="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$API_DOMAIN:443:127.0.0.1" "https://$API_DOMAIN$METRICS_PROBE_PATH" -m 10 || true)"
}

# ---- 安全响应头：入口 nginx 有没有把它们发出来 ----
#
# 为什么在这里验：本机没有 Docker，`deploy/nginx/conf.d/*.conf` 的改动
# **没有任何本地手段能验证**（`pnpm walnut lint:workflows` 那个 actionlint 管不到 nginx）。
# 部署后这一次是唯一验得到的地方，所以它是**硬条件**而不是提示。
#
# 判据是「响应头里出现了这几个名字」，**不比对取值** —— 取值会随运维调整（如 HSTS max-age），
# 逐字比对会变成误报源。用 `-D -` 单独取一次头，不复用 probe_urls 的 `-w '%{http_code}'`。
#
# **两个域名都要查**：`frontend.conf` 与 `api.conf` 是两个并列的 server 块，nginx 的
# `add_header` 不跨 server 块继承 —— 只查前端域名会漏掉整个 api 域名（那个坑实测踩过）。
check_security_headers() {
  local domain hdrs name miss missing=''
  for domain in "$FRONT_DOMAIN" "$API_DOMAIN"; do
    hdrs="$(curl -sk -D - -o /dev/null --resolve "$domain:443:127.0.0.1" "https://$domain/" -m 10 || true)"
    miss=''
    for name in Strict-Transport-Security X-Content-Type-Options X-Frame-Options Referrer-Policy; do
      # 头名大小写不敏感；`|| true` 防空集时 grep 的退出码把脚本带偏
      printf '%s\n' "$hdrs" | grep -qi "^${name}:" || miss="$miss $name"
    done
    [ -z "$miss" ] || missing="$missing $domain:$miss"
  done
  HEADERS_MISSING="${missing# }"
}

# ------------------------------ main ------------------------------

cd "$COMPOSE_DIR" || die "找不到部署目录 $COMPOSE_DIR"

IMG_TAG="$(grep -m1 '^IMG_TAG=' .env 2>/dev/null | cut -d= -f2- | tr -d '"')"
say "post-verify 开始：IMG_TAG=${IMG_TAG:-未知}，最多 $ITER 次 × ${INTERVAL}s"
say "检查项：容器状态/重启次数、镜像 tag、后端日志、nginx 5xx、安全响应头、前端+API 端到端、/health 挡板"

i=0
while [ "$i" -lt "$ITER" ]; do
  i=$((i + 1))
  check_containers
  check_image_tags
  scan_backend_logs
  scan_http_logs
  probe_urls
  check_security_headers
  say "#$i 就绪=$BACKEND_READY 容器='${CONTAINERS_BAD}' tag='${IMAGE_TAG_BAD}' 前端=$FRONT_CODE API=$API_CODE 健康探针=$HEALTH_CODE 指标探针=$METRICS_CODE 缺失安全头='${HEADERS_MISSING}'"
  if [ "$BACKEND_READY" = "1" ] && [ -z "$CONTAINERS_BAD" ] && [ -z "$IMAGE_TAG_BAD" ] \
    && [ "$FRONT_CODE" = "200" ] && [ "$API_CODE" = "200" ] && [ "$HEALTH_CODE" = "404" ] \
    && [ "$METRICS_CODE" = "404" ] && [ -z "$HEADERS_MISSING" ]; then
    printf '\n✅ POST-VERIFY PASS（第 %s 次轮询：容器 running、镜像 tag 一致、后端已就绪，前端 200，API 200，健康探针 404，指标探针 404，安全头齐备）\n' "$i"
    exit 0
  fi
  if [ "$i" -lt "$ITER" ]; then
    sleep "$INTERVAL"
  fi
done

# 超时：把现场日志打出来再失败，省得再去服务器上翻
say '--- 诊断：后端日志尾部 ---'
docker logs --tail 40 "$CONTAINER_BACKEND" 2>&1 || true
say '--- 诊断：入口 nginx 日志尾部 ---'
docker logs --tail 20 "$CONTAINER_NGINX" 2>&1 || true

# **先把探测值归一化再比较**（2026-09-30 实测的坑）：`[ "$API_CODE" = "200" ]` 是逐字符比较，
# 而 curl 的 `-w '%{http_code}'` 经过命令替换/远端传输后可能带上 CR 或空白 ⇒ 值"看起来是 200"
# 却不等于 "200"，于是死在一句**自相矛盾**的 `超时：API 域名返回 200（期望 200）` 上，
# 把排查带偏了好几轮。这里先去掉所有空白字符，再逐项判，且每项的消息只说**自己这一项**。
FRONT_CODE="$(printf '%s' "${FRONT_CODE:-}" | tr -d '[:space:]')"
API_CODE="$(printf '%s' "${API_CODE:-}" | tr -d '[:space:]')"
HEALTH_CODE="$(printf '%s' "${HEALTH_CODE:-}" | tr -d '[:space:]')"
METRICS_CODE="$(printf '%s' "${METRICS_CODE:-}" | tr -d '[:space:]')"

say "最终各项：就绪=$BACKEND_READY 容器='${CONTAINERS_BAD}' tag='${IMAGE_TAG_BAD}' 前端='$FRONT_CODE' API='$API_CODE' 健康探针='$HEALTH_CODE' 指标探针='$METRICS_CODE' 缺失安全头='${HEADERS_MISSING}'"
[ -z "$CONTAINERS_BAD" ] || die "超时：容器状态不对 [$CONTAINERS_BAD]（部署在重建窗口内没等到 running？）"
[ -z "$IMAGE_TAG_BAD" ] || die "超时：运行中的镜像与 IMG_TAG 不一致 [$IMAGE_TAG_BAD]"
[ "$BACKEND_READY" = "1" ] || die "超时：后端既不是 healthy、日志里也没有启动标记（匹配 $READY_RE）"
[ "$FRONT_CODE" = "200" ] || die "超时：前端域名返回 '$FRONT_CODE'（期望 200）"
[ -z "$HEADERS_MISSING" ] || die "超时：入口 nginx 仍缺安全响应头 [$HEADERS_MISSING]（改的是 deploy/nginx/conf.d/frontend.conf？重载了吗？）"
[ "$API_CODE" = "200" ] || die "超时：API 域名返回 '$API_CODE'（期望 200）"
[ "$HEALTH_CODE" = "404" ] || die "超时：经入口 nginx 访问 $HEALTH_PROBE_PATH 返回 '$HEALTH_CODE'（期望 404，/health 挡板未生效）"
[ "$METRICS_CODE" = "404" ] || die "超时：经入口 nginx 访问 $METRICS_PROBE_PATH 返回 '$METRICS_CODE'（期望 404，/internal 挡板未生效）"
