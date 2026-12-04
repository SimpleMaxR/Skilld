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

数据在命名卷 `skilld-data` → 容器内 `/var/lib/skilld`。进程以 uid `3737` 运行，库与 token 文件权限 `0600`。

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

## 运行时要点（服务端）

- 单进程：标准库 `net/http` + 拆分 `ReadDB` / `WriteDB`（WAL、写串行化）
- 热路径内存化 + 异步组提交；`SIGINT`/`SIGTERM` 时 Drain 队列再关库
- 前端与 SQL 迁移通过 [`embed.go`](embed.go) 打进同一个二进制；Docker 只是打包方式
