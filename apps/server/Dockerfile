# ---------- runtime（薄镜像，按变化频率分层）----------
# 所有重活都在 CI runner 上完成，本文件只做 COPY：
#   pnpm install → SWC 构建（nest build api -c infra/nest/prod.json）
#   → pnpm deploy --legacy --filter=@walnut/server --prod build/image/server
# 产物 build/image/server 经 release.yml 的 Stage 步骤裁剪 / 拆层后就是本镜像的构建上下文
# （见 docker-bake.hcl）：
#   deps/00 … deps/15/       ← 第三方生产依赖（node_modules/.pnpm 按名字哈希分桶）+ deps/top
#   app-overlay/             ← 运行期应用文件：workspace 包（@walnut/contract、@walnut/utils）、
#                              package.json、dist、apps/api/migrations（*.ts）、
#                              auth-admission-coverage.json、空 logs/
#
# 为什么按这个顺序拆层：腾讯云 CCR 是跨境推送，最大的 node_modules 层约 38MB 压缩后
# 上传耗时波动极大（实测同一份制品 2 分钟 ~ 1 小时）。把跨版本不变的第三方依赖拆成
# 独立层之后，日常发版只推送 app-overlay 这一个约 2MB 的小层；依赖层在 registry 里
# 命中同一 digest 即跳过。依赖再按名字哈希分成 16 个桶：`docker push` 超时重试时已完成
# 的分层 blob 留在 registry，下一次 attempt 只续传没完成的那几桶，而不是把整个 38MB 层
# 每次从头重传。staging 步骤把上下文文件的 mtime 归零 —— Docker COPY 层 digest 含 mtime，
# 不归零会让「内容没变」的层每次构建都换 digest，等于没拆。
#
# 运行期只需要上面的文件：除 apps/api/migrations/*.ts 外的源码树（apps/libs/db/infra）不进镜像。
# migrations 是运行期必需的：data-source.cli.ts 以 /app 为 cwd 指向 ./apps/api/migrations/*.ts，
# 部署链的 migration:run 直接加载它们（Node 24 原生类型剥离执行 .ts）—— 别从 app-overlay 里裁掉。
# auth-admission-source-digest 在无源码树时会读取 dist 根下的构建产物
# （见 libs/config/src/utils/auth-admission-source-digest.ts）。
# 明文 env（env-local / env-encrypted）也不在上下文里：staging 白名单已剔除，本文件只做
# 显式 COPY，不会把它们带进镜像。
#
# 本地复现（见 deploy/README.md「本地构建镜像」）：
#   pnpm exec turbo run build --filter=@walnut/server...
#   pnpm deploy --legacy --filter=@walnut/server --prod build/image/server
#   按 deploy/README.md 的 Stage 步骤裁剪 / 拆出 deps、app-overlay 并归零 mtime
#   REGISTRY=... NS=... TAG=local pnpm images:build
FROM node:24.24.0-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# 1) 第三方依赖层（按名字哈希分桶，跨版本稳定；与 release.yml 的 bucket_count=16 对应）
COPY deps/00/ /app/
COPY deps/01/ /app/
COPY deps/02/ /app/
COPY deps/03/ /app/
COPY deps/04/ /app/
COPY deps/05/ /app/
COPY deps/06/ /app/
COPY deps/07/ /app/
COPY deps/08/ /app/
COPY deps/09/ /app/
COPY deps/10/ /app/
COPY deps/11/ /app/
COPY deps/12/ /app/
COPY deps/13/ /app/
COPY deps/14/ /app/
COPY deps/15/ /app/
COPY deps/top/ /app/

# 2) 应用层：workspace 包 + package.json + dist + apps/api/migrations（含空 logs/ 目录）。
#    每版都会 bump version，体积小（约 2MB 压缩），单独一层；整棵源目录 mtime 归零后
#    COPY 层 digest 可复现。migrations 必须留在这一层，见文件头「运行期只需要上面的文件」。
COPY app-overlay/ /app/

EXPOSE 3000

# 只有**一个**入口：api。worker 不需要第二个 stage / target，镜像保持单层单 CMD ——
# 依据（batch-3 R1 实测）：同一次 `nest build api` 已经把
# dist/apps/worker/src/main.js 一起产出了（infra/nest/prod.json:52 的 filenames 含 apps/worker/src；
# SWC 的落点 = 相对 apps/server 的路径镜像，与 tsconfig 的 include 无关），
# api 用到的 i18n / views 资产也由 api 与 worker 两个 project 的 assets 拷进**同一份** dist。
# 所以 compose 里的 worker service 只是覆盖 command（deploy/docker-compose.yml），与 api 共用本镜像；
# worker 没有 HTTP 监听，EXPOSE 3000 对它无意义但不影响。
#
# prod 构建输出入口：dist/apps/api/src/main.js（源码在 apps/api/src/，见 infra/nest/prod.json）
# worker 入口：dist/apps/worker/src/main.js（compose 的 worker service 用 command 覆盖本行）
CMD ["node", "dist/apps/api/src/main.js"]
