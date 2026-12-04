# Skilld

个人多设备 AI Agent Skills 同步控制中心。

- **服务端**：单个 Go 二进制（内嵌 SQLite + Web 面板），在服务器上用 **Docker** 部署。
- **桌面端**：轻量原生安装（用户级守护进程 + 浏览器面板），**不用容器**，也不是 Electron 一类重型桌面 App。
- **设备 Agent**：每台 Mac / Linux 上的 Node CLI 守护进程，扫描并同步各 Coding CLI 的 Skills。

```text
  Browser UI  ──►  skilld-server (Go + SQLite)
                         ▲
          ┌──────────────┼──────────────┐
          │              │              │
     Mac agent      Linux agent    (更多设备)
   (user daemon)   (user daemon)
```

---

## 仓库结构

```text
cmd/skilld-server/     控制面入口
internal/              Go 业务与存储
web/                   嵌入二进制的静态面板
migrations/            SQLite 迁移（embed）
agent/                 桌面设备 Agent CLI
shared/                Agent / 协议共享逻辑
deploy/docker/         服务器 Docker 入口与 env 示例
deploy/systemd/        服务器 systemd（裸机可选）
deploy/desktop/        桌面原生安装 / 卸载（无容器）
deploy/litestream/     可选 SQLite 容灾
extras/cloudflare/     可选 Workers + D1 后端
Dockerfile             服务器镜像
docker-compose.yml     服务器 Compose
```

---

## 路径 A：服务器 Docker 部署

适合 VPS / 常开服务器。只跑控制面；设备 Agent 仍装在各台电脑上。

```bash
cp deploy/docker/skilld.env.example .env
# 编辑 .env，填入 SKILLD_TOKEN（可留空，首次启动自动生成）

docker compose up -d --build
# 打开 http://127.0.0.1:3737
```

常用命令：

```bash
docker compose logs -f skilld
docker compose exec skilld cat /var/lib/skilld/token   # 自动生成的 token
docker compose down          # 停容器，保留数据卷
make docker-build            # 只构建镜像
```

数据在命名卷 `skilld-data` → 容器内 `/var/lib/skilld`（目录 `0700`，库与 token `0600`）。进程以 uid `3737` 运行。Token 不进日志，用上面的 `docker compose exec` 读取。对外暴露前在前面加 TLS 反代，见下文「数据安全」。

裸机 systemd + Litestream 仍可用，见 `deploy/systemd/` 与 `deploy/litestream/`。

---

## 路径 B：桌面轻量安装（无容器）

适合本机当控制面，或只装设备 Agent 连远程服务器。

- 安装的是 **原生 `skilld-server` 二进制** + **`skilld` Agent CLI**
- UI 用浏览器打开，**不是**桌面 GUI 壳
- **不使用 Docker / Podman**

```bash
# 本机既当服务器又当设备（默认）
./deploy/desktop/install.sh --mode all
# 或: make install-desktop

# 只装控制面 / 只装 Agent
./deploy/desktop/install.sh --mode server
./deploy/desktop/install.sh --mode agent
```

默认布局：

| 内容 | 路径 |
|------|------|
| 二进制 | `~/.local/bin/skilld-server`、`~/.local/bin/skilld` |
| 服务端数据 | `~/.skilld/server/` |
| Agent 配置 | `~/.skilld/config.json` |
| macOS 服务 | `~/Library/LaunchAgents/dev.skilld.*.plist` |
| Linux 服务 | `~/.config/systemd/user/skilld-*.service` |

首次打开 [http://127.0.0.1:3737](http://127.0.0.1:3737)，用 `~/.skilld/server/token` 登录。然后：

```bash
skilld init --server http://127.0.0.1:3737 --token "$(cat ~/.skilld/server/token)" --name "$(hostname -s)"
skilld service install
```

卸载：

```bash
./deploy/desktop/uninstall.sh           # 保留数据
./deploy/desktop/uninstall.sh --purge-data
# 或: make uninstall-desktop
```

从源码临时跑（开发用）：

```bash
make build
export SKILLD_TOKEN="sd_$(openssl rand -hex 24)"
./bin/skilld-server   # 数据默认 ./.data
```

---

## 连接其他 Mac / Linux 开发机

服务器（Docker 或桌面）起来之后，在每台设备上：

```bash
# 已执行过 desktop install --mode agent 时：
skilld init --server http://your-skilld-host:3737 --token "你的-SKILLD_TOKEN" --name "macbook-pro"
skilld service install

# 或直接从仓库：
node agent/bin/skilld.mjs init --server ... --token ...
node agent/bin/skilld.mjs service install
```

支持的 Skills 目录包括 Claude Code、Codex、CodeBuddy、Cursor、Gemini CLI、WorkBuddy、`.agents/skills` 等；漂移用三方内容指纹（3-Way Hash）处理。

---

## 开发与测试

```bash
make test-go          # Go + race
make build && npm test
npm run demo          # 注入双机模拟数据
```

编译需要 CGO（`github.com/mattn/go-sqlite3`）。交叉静态 Linux 包：`make build-linux-static`（需 `x86_64-linux-musl-gcc`）。

---

## 可选：Cloudflare Workers

见 [`extras/cloudflare/README.md`](extras/cloudflare/README.md)。主路径仍是 Go 二进制 + 上面两条部署路径。

---

## 数据安全

Skill 正文（含你写进 Skill 里的密钥、提示词）会完整进 SQLite，也会进设备上的本地备份。设计按「本机用户之外的人读不到这些文件」来保证，不把整库再加密一层（密钥如果就放在同一个目录里，加密挡不住已经能读该目录的人）。

**进程保证的事**

- 数据目录 `0700`，数据库、`-wal`、`-shm`、根 token 文件 `0600`。不依赖调用方的 umask；已有的过宽文件会在启动时收紧。
- 根 token 只以 SHA-256 进库。明文只在 `token` 文件或你传入的 `SKILLD_TOKEN` / `--token` 里，启动日志不打印它。
- 额外签发的 API token 同样只存哈希，明文只在创建响应里出现一次。
- 写连接打开 `PRAGMA secure_delete = ON`。删除行时主库页会被覆写。WAL 里的旧页要等 checkpoint 之后才消失；`wal_autocheckpoint = 0` 时，checkpoint 由 Litestream 或你自己做。
- 桌面 Agent 的 `~/.skilld`、`config.json`（含 token）、`state.json`、`backups/*.json`（含 Skill 正文）都是 `0700` / `0600`。淘汰备份时先覆写再删除，这挡的是同目录里留下可读文件，挡不住磁盘磨损均衡。
- 桌面控制面默认只听 `127.0.0.1`。

**需要你自己守住的边界**

- Docker / 裸机若监听 `0.0.0.0`，HTTP 上的 Skill 正文和 Bearer token 是明文。公网或不可信网络前面要有 TLS 反代。
- 浏览器把 token 放在 `localStorage`。这是本机浏览器配置，退出登录会清掉。
- Litestream 同步到 R2/S3 的是整库副本，里面有 Skill 正文和 token 哈希，没有根 token 明文。桶要私有，并打开服务端加密。
- 磁盘被整盘拷走时，文件权限没有用。需要的话用操作系统的全盘加密。
- Cloudflare Workers 那条可选路径把数据放在 D1，不在这套本地权限模型里。

## 运行时要点（服务端）

- 单进程：标准库 `net/http` + 拆分 `ReadDB` / `WriteDB`（WAL、写串行化）
- 热路径内存化 + 异步组提交；`SIGINT`/`SIGTERM` 时 Drain 队列再关库
- 前端与 SQL 迁移通过 [`embed.go`](embed.go) 打进同一个二进制；Docker 只是打包方式
