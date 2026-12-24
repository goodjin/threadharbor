# 多主机：中心转发 + 节点自装 + 整列侧栏

核对时间：2026-12-11。面向实现者和以后改这块的人。本文只定方案，不含产品代码。

事实来源：

- 本仓现状，路径相对于 `threadharbor/`。
- 官方源码 `reference/deepseek-harness/`，0.2.0-rc.2（commit `639ed015`，2026-09-29）。下文「官方」都指这一份。
- 官方文档镜像 `docs/official/`（容器根目录，不在本仓内）。
- 调研报告 `f7ec1a9d`（只读，2026-12-11）。本文又对过一行的，以本文行号为准。
- 外观 `docs/design/assets/multi-host-sidebar-mock.html`。列顺序以该文件结构为准：品牌行、新建会话、主机行、就地展开的主机列表、工作区、底部设置。

标「推断」的句子没有跑过对应程序。标「已确认」的是用户点过的决定，实现时不要改口。

---

## 1. 目标与范围

### 1.1 要做成什么样

每台机器自己装插件、自己跑 DSH。浏览器一次只看一台机器的整页界面。要看另一台，整页换到中心域名下的对应路径，由中心转到那台机器。

左侧整列换成我们从官方侧栏复制出来再改的一列。品牌行和「新建会话」留着。主机行在「新建会话」下面，点开后就地展开，把下面的工作区往下推。每行只有显示名和在线点。当前这一页那一行高亮，并带「本机」。切到哪台，「本机」跟到哪台。

中心不装 DSH。一台机器上跑 nginx 和单独一个 Node 进程：登记节点、分配隧道端口、按路径转发。节点主动用 SSH 把本机 DSH 端口映到中心分配的端口上。

### 1.2 已确认、实现时不得改

1. 每台主机自己安装插件。删掉远程自动安装和部署。
2. 一次只展示一台主机。左侧整列替换官方 `@deepseek-ai/dsh-client-ui-sidebar`：复制源码再改。
3. 主机行只有显示名和在线点，不分组。当前页那台高亮，并带「本机」。两者在同一行，切到哪台跟到哪台。
4. 保留官方品牌行和「新建会话」。主机行在「新建会话」下方、工作区上方。列表就地展开，不做浮层。
5. 切换是整页导航，经中心同源转发。第一次可以从任意一台的本机地址打开；第一次切换之后，浏览器停在中心那个地址上。
6. 星形。每个节点只与中心建 SSH 隧道。节点主动反向隧道，本机 DSH 端口映到中心的本地端口。端口由中心按节点 id 分配并回传。
7. 中心不装 DSH。nginx 做 TLS 和域名入口。后面一个 Node 进程同时做登记和转发，复用现有改写逻辑。单进程、systemd、一份配置文件。
8. 共享令牌。节点启动时上报 id、显示名、SSH 事实、本机 DSH 端口、当前启动令牌。之后每 30 秒心跳。90 秒没有心跳算离线。启动令牌只放中心内存。
9. 中心有只读状态页：节点、在线、分配端口、最近心跳。清单全动态，没有增删接口。清退靠停机或忽略名单。
10. 连接页按节点生成可复制的 `ssh -R` 长命令（自动重连和心跳），由会话执行。文档给系统服务写法。页上列出还缺什么，并探测隧道端口通不通。
11. 删掉四项：远端自动安装部署、Tailscale 发现、主机间网状互推、跨机合并会话树。手机配对和手机中转这一轮不动。
12. 不迁移旧的本机登记簿。中心从空表开始。删旧数据之前先告诉用户。
13. 验收用本机 macOS 加一台远端 Linux：一台当中心，一台当节点。
14. 切换凭据：浏览器到中心公网入口不能免登录换票。节点在浏览器已登录当前台后向中心申请一次性切换凭据，中心核销后才用启动令牌换 cookie，另发一张路径限定的标记 cookie（第 5.8 节）。
15. 登记与心跳走中心 HTTPS（共享令牌），页面、接口、WebSocket 只走 SSH 隧道；端口先由中心回传再用（第 3.3、5.2、5.6 节）。
16. 节点侧旧网关删除，改写函数搬到中心进程；`host-store` 设置槽保留作配置渠道，共享令牌只放组合配置、不进设置文档（第 6、11.2 节）。

### 1.3 明确不做

- 不改手机配对的界面和配对语义，不改 `dsh-mobile-relay` 那个独立仓库。
- 不把旧登记簿里的主机、SSH 记录、令牌迁到中心。
- 不做远程安装、远程起进程、Tailscale 发现、主机之间互相推名单、把多台的会话树合成一棵。
- 不在中心安装 DSH，不在中心跑官方 web 组合。
- 不做节点管理后台（没有「添加节点」「删除节点」按钮）。
- 不把启动令牌写进浏览器地址、状态页、日志或磁盘。
- 本轮不写产品代码。用户确认本文之后再拆实现任务。

---

## 2. 术语

| 词 | 含义 |
| --- | --- |
| 节点 | 一台自己装了 DSH 和本插件的机器。DSH 只听本机回环，不直接对公网。 |
| 中心 | 放 nginx 和中心服务的那台机器。上面没有 DSH。 |
| 中心服务 | 中心上那一个 Node 进程。负责登记、分配端口、换票、按路径转发、状态页。 |
| 同源转发 | 浏览器始终访问中心的域名。页面、`/api`、WebSocket 都在该域名下，只是路径里带节点 id。中心再转到该节点的隧道端口。 |
| 连接页 | 节点上插件设置里的一页。生成 `ssh -R` 命令、列出缺的配置、探测隧道通不通。 |
| 启动令牌 | 节点上 DSH 进程自己生成的进门令牌。进程内不变，重启就换。官方实现见 `reference/deepseek-harness/packages/client/connection/src/browser-auth.ts:52-58,223-226`。 |
| 共享令牌 | 操作者发给每个节点和中心的同一串秘密。只用于节点呼叫中心的登记接口。不是启动令牌。 |
| 切换凭据 | 节点在「浏览器已经登录这台 DSH」之后，向中心申请的一次性短码。浏览器凭它第一次进入中心上的另一台。 |

启动令牌和共享令牌不能混用，也不能互相代替。

---

## 3. 拓扑与数据流

```
浏览器
  │  HTTPS，Host = 中心域名
  ▼
nginx（公网 443，只反代本机）
  │  原样转发 Host、Upgrade、Connection
  ▼
中心服务 127.0.0.1:7090
  │  HTTP，目标 127.0.0.1:<该节点分配端口>
  ▼
ssh -R 在中心上留下的端口
  │  反向隧道（节点主动拨出）
  ▼
节点 DSH 127.0.0.1:<本机端口>（默认 3080）
```

节点之间没有连接。节点到中心有两条线：一条是登记和心跳用的 HTTPS（走 nginx），一条是 SSH 反向隧道（走 SSH 端口）。数据面的页面和 `/api` 只走隧道。

「每个节点只与中心建 SSH 隧道」指节点之间不建隧道，也不再互相访问。登记用的 HTTPS 是节点到中心的控制面，因为端口要先分配再回传，隧道还没建立时走不成隧道。这是第 6、8 条决定合在一起的顺序，不是另加一条产品能力。

### 3.1 正常看一台

前提：隧道已通，中心内存里有该节点的启动令牌，浏览器已经拿过这台的 cookie。

1. 浏览器打开 `https://<中心域名>/h/<节点 id>/`。
2. nginx 把请求转到中心服务，`Host` 仍是中心域名。
3. 中心服务看到路径前缀 `/h/<节点 id>/`，剥掉前缀，把其余路径转到 `127.0.0.1:<分配端口>`。
4. 转发时带上浏览器原来的 `Cookie` 和 `Host`。节点按这个 `Host` 认 cookie（见第 5.7 节）。
5. 回来的 HTML、CSS、JS、`Location` 里，绝对路径被加上 `/h/<节点 id>`，这样页面里的 `/api/...` 仍打回中心、仍进同一节点。
6. WebSocket 同样：`/h/<节点 id>/api/remote.mux` 升级后，字节流转到节点的 `/api/remote.mux`。

### 3.2 从一台切到另一台

1. 浏览器正停在节点 A 的页面上（要么是 A 的本机地址，要么已经是 `/h/A/`）。
2. 用户在主机列表点节点 B。B 离线则只提示，不导航。
3. 页面调用**当前这个节点**的同源接口 `POST /api/threadharbor.central.switch`，body 是 `{ "nodeId": "B" }`。该接口先过 DSH 自己的准入。
4. 节点 A 的宿主插件用共享令牌向中心申请一次性切换凭据（60 秒、用一次）。
5. 浏览器导航到 `https://<中心域名>/h/B/?switch=<凭据>`。
6. 中心核销凭据，用内存里的 B 的启动令牌，向 B 的隧道端口发 `GET /?token=...`，`Host` 用浏览器即将使用的中心域名。
7. 节点返回 `303` 和 `Set-Cookie`。中心自己不跟随这次跳转，把 `Set-Cookie` 交给浏览器，再 `303` 到不带查询串的 `/h/B/`。
8. 浏览器随后的文档、`/api`、WebSocket 都在 `/h/B/` 下。地址栏停在中心域名。
9. 「本机」标记和高亮现在在 B 那一行。A 不再带「本机」。

第一次可以不经过中心：用户照旧打开某一台的本机地址（DSH 自己印出的带启动令牌的地址）。那一页的侧栏已经能列出别的节点。第一次一点另一台，就进入上面的第 3 步，之后不再回到各台自己的地址。

### 3.3 上报和心跳

1. 节点进程起来后，读本机配置，取出当前启动令牌（`connection.authenticatedUrl` 的查询参数，不把整个网址交给浏览器）。
2. `POST https://<中心>/central/v1/register`，带共享令牌。body 含 id、显示名、SSH 事实、本机 DSH 端口、启动令牌。
3. 中心分配或复用端口，把端口写在应答里。应答不回显启动令牌。
4. 节点每 30 秒 `POST /central/v1/heartbeat`。body 里如果启动令牌变了（进程重启过），带上新的。
5. 中心以最后一次心跳为准。超过 90 秒没有心跳，状态改为离线。端口号保留，不因为离线而收回。
6. 中心每次心跳之后，对本机 `127.0.0.1:<分配端口>` 做一次 TCP 连接试探，记下隧道通或不通。这和「进程有没有心跳」是两件事。

### 3.4 隧道怎么建立

1. 登记应答里的 `listenPort` 是中心上的端口。
2. 连接页用这个端口填好第 8 节的命令。用户在节点上执行，或交给会话执行。
3. `ssh -R 127.0.0.1:<中心端口>:127.0.0.1:<本机 DSH 端口>` 由节点拨向中心。绑定地址写 `127.0.0.1`，避免中心的 SSH 默认把转发口露到所有网卡。
4. 中心的 sshd 必须允许 `GatewayPorts no` 下的回环转发（OpenSSH 默认允许客户端指定 `127.0.0.1`）。中心服务只连这个回环端口。
5. 断线后由命令里的循环或 systemd 的 `Restart=always` 重拨。端口在中心重启之前不变，所以重拨不用先改命令。中心进程若重启，内存清空，节点下一次心跳会拿到可能不同的端口，连接页要重新生成命令。

---

## 4. 组件边界

四个运行时部件。手机中转不在其中。

### 4.1 节点宿主插件

放在现有 `packages/dsh-host-federation` 里，新增一个组合行，替换被删的三行（见第 11 节）。不要另起一个会装到中心上的插件。

职责：

- 读配置里的中心地址、共享令牌、节点 id、本机 DSH 端口。
- 启动后登记，之后每 30 秒心跳。失败只记日志并按间隔重试，不拖垮 DSH。
- 从 `connection` 取当前启动令牌。令牌不进设置文档、不进浏览器。
- 提供浏览器同源的只读代理：节点列表、隧道探测结果、切换凭据。代理时带上共享令牌，浏览器看不到这串令牌。
- 继续提供现在的手机配对网址接口（从将被删除的互推插件里挪过来，行为不变）。

注入 `webServer`、`connection`，以及现有设置槽。不注入 SSH 执行器：隧道命令不由这个进程代跑。

### 4.2 节点浏览器插件

仍是本仓 `src/` 打出来的 `lib/client.js`。职责：

- 注册我们自己的 `sidebar` 槽（第 7 节），在外壳里画出主机行。
- 主机列表只向**本节点**的同源接口要，不直接请求中心域名。
- 点另一台时走第 3.2 节。点离线的只出提示。
- 设置里放连接页（第 8 节）。
- 不再注册旧的跨机会话树、底部主机切换器、SSH 部署面板。

### 4.3 中心服务

新目录 `packages/dsh-central/`，普通 Node 进程，不是 DSH 插件，不加入 `cordis.patch.yml`。

进程内四块，都在同一监听端口上：

| 块 | 状态放哪 | 做什么 |
| --- | --- | --- |
| 注册表 | 只在内存 | 节点 id → 显示名、SSH 事实、DSH 端口、分配端口、启动令牌、最近心跳、隧道是否通 |
| 端口分配 | 同上 | 按第 5.6 节分配，应答里回传 |
| 转发 | 无额外状态；cookie 标记见下 | `/h/<id>/...` 的 HTTP 与 WebSocket |
| 状态页 | 读注册表 | 只读 HTML，给操作者看 |

启动令牌、切换凭据、cookie 重换标记的签名材料，进程退出即没。配置文件里只有共享令牌和端口范围，没有节点清单。

监听 `127.0.0.1`，不监听 `0.0.0.0`。公网只经过 nginx。

### 4.4 nginx

只做四件事：TLS、把 `Host` / `Upgrade` / `Connection` 原样交给中心服务、不缓存转发响应、把读超时放到能撑住 WebSocket。

不在 nginx 里做节点路由，不在 nginx 里改路径。节点 id 只由中心服务解释。

---

## 5. 中心服务接口

监听 `127.0.0.1:7090`（配置可改）。下面的路径经 nginx 以 `https://<中心域名>` 对外。除状态页的本机直连方式外，时间都用毫秒时间戳。

### 5.1 共通

登记、心跳、申请切换凭据、状态页这些控制接口：

- 头 `Authorization: Bearer <令牌>`。`register`/`heartbeat` 只认 `central.yml` 里 `nodeTokens[body.nodeId]` 的节点令牌（支持 1–2 个令牌数组做轮换）；`switch` 认节点令牌（且必须属于 `body.fromNodeId`）或观察者 `sharedToken`；`nodes` 两者都认，`status`/状态页只认 `sharedToken`。缺失、未知或不匹配统一 `401`，正文 `{"error":"unauthorized"}`，比较用固定时间比较；认证在读取 body 之前。
- `Content-Type: application/json`。
- 成功与失败都带 `Cache-Control: no-store`。
- 不在日志里打印 `Authorization`、启动令牌、切换凭据、cookie。

节点 id 必须匹配 `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`，最长 63。比现有 `isValidHostId`（`packages/dsh-host-federation/src/identity.ts:45-51`）更严：路径段不能有大写和斜杠。不符合的登记直接 `400`。

### 5.2 登记

`POST /central/v1/register`

请求字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `nodeId` | 是 | 上面的字符集 |
| `title` | 是 | 显示名，1～64 个 Unicode 码位，不含控制字符 |
| `dshPort` | 是 | 节点本机 DSH 端口，1～65535 |
| `launchToken` | 是 | 当前启动令牌，非空字符串。中心只收不回显 |
| `machineId` | 否 | 域分隔 SHA-256 机器指纹（1–128 可打印字符，旧节点可省略；用于同机去重） |
| `ssh.target` | 是 | 节点拨过去的主机名或 IP，给连接页填命令用 |
| `ssh.port` | 否 | SSH 端口，默认 22 |
| `ssh.user` | 是 | SSH 用户 |
| `ssh.identityFile` | 否 | 节点上的私钥路径。中心只保存并显示，不读取 |
| `ssh.proxyJump` | 否 | `ssh -J` 的参数，原样放进命令 |

应答 `200`：

| 字段 | 说明 |
| --- | --- |
| `nodeId` | 原样 |
| `listenPort` | 中心回环上的端口。连接页用它填 `-R` |
| `heartbeatIntervalSec` | 固定 `30` |
| `offlineAfterSec` | 固定 `90` |
| `ignored` | 恒为 `false`。被忽略的 id 不走这个成功应答 |

同一 `nodeId` 再登记：更新显示名、SSH 事实、DSH 端口和启动令牌，**端口号不变**（只要还在这轮进程的内存里）。应答仍是 `200`。

错误：

| 状态 | `error` | 何时 |
| --- | --- | --- |
| 400 | `bad-request` | 字段缺失或 id/端口不合法 |
| 401 | `unauthorized` | 令牌不对 |
| 403 | `ignored` | id 在忽略名单 |
| 409 | `port-exhausted` | 端口范围内没有空位 |
| 413 | `too-large` | 正文超过 8 KiB |

忽略名单上的 id：内存里若有旧记录，连同端口和令牌一起丢掉，再回 `403`。

### 5.3 心跳

`POST /central/v1/heartbeat`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `nodeId` | 是 | |
| `launchToken` | 否 | 进程重启、令牌变了才带。带了就覆盖内存里的旧值 |

未登记过的 id 回 `404 {"error":"unknown-node"}`，节点应改走登记。

应答 `200`：`nodeId`、`listenPort`、`tunnelUp`（布尔，这次心跳附带的探测结果）、`offlineAfterSec`。

中心在写完心跳时间之后探测 `127.0.0.1:listenPort`：TCP 连上再立刻关掉，算通；超时 500 毫秒或被拒绝，算不通。探测失败不改变在线状态。在线只看心跳时间。

### 5.4 给插件看的节点列表

`GET /central/v1/nodes`

浏览器不调用这个地址。节点宿主插件用共享令牌调用，再通过第 5.9 节的同源接口给页面。

应答 `200`，`nodes` 数组。每个元素只有：

| 字段 | 说明 |
| --- | --- |
| `nodeId` | |
| `title` | |
| `online` | `now - lastHeartbeatAt <= 90s` |
| `tunnelUp` | 最近一次探测 |
| `lastHeartbeatAt` | 从未心跳则为 `null`（刚登记完、下一次心跳前） |
| `machineId` | 可选；节点上报的机器指纹，旧节点无此字段（不参与去重） |

不含端口、SSH、启动令牌。排序按 `nodeId` 字节序，保证各节点看到的顺序一致。

被忽略的、以及从未登记成功的，不出现。

### 5.5 状态页和健康检查

`GET /central/v1/health`：不需要令牌。应答 `200 {"ok":true}`。给 systemd 和 nginx 探活用。不带节点信息。

`GET /central/v1/status`：要共享令牌。应答 JSON，给排障和测试。每个节点：

| 字段 | 说明 |
| --- | --- |
| `nodeId` `title` `online` `tunnelUp` `lastHeartbeatAt` | 同列表 |
| `listenPort` | 分配到的端口 |
| `dshPort` | 节点自报的本机端口 |
| `sshTarget` `sshPort` `sshUser` | 命令模板用，不含私钥路径也行；路径可以有，因为状态页本身要令牌 |
| `launchTokenPresent` | 只有布尔，没有令牌正文 |
| `registeredAt` | 本进程内第一次见到它的时间 |

另外：`portBase`、`portSpan`、`ignoreNodeIds`、`now`。

`GET /central/`：同一份数据的只读 HTML。同样要 `Authorization` 头。浏览器不好带这个头，所以操作者看页面的方式是 SSH 到中心后访问 `http://127.0.0.1:7090/central/`，这一条本机地址免令牌。nginx **不要**把 `/central/` 露到公网。公网只露 `/central/v1/register`、`/central/v1/heartbeat`、`/central/v1/nodes`、`/central/v1/switch`、`/h/`。

没有 POST/DELETE 形式的增删接口。

### 5.6 端口怎么分

配置 `portBase`（默认 19000）和 `portSpan`（默认 1000）。可用闭区间 `[portBase, portBase + portSpan)`，默认 19000–19999。

第一次见到某个 id：

1. `start = portBase + (FNV-1a 32 位(nodeId) mod portSpan)`。
2. 从 `start` 起向后环绕，找第一个还没分给别的 id 的端口。
3. 分到之后，在本进程内固定。离线、隧道断、重复登记都不改。
4. 环绕一圈仍没有空位：`409 port-exhausted`，节点下一次启动再试。不挤掉离线节点的端口。

中心进程重启后内存没了，按同样算法重分。若旧的 `sshd` 还占着旧端口，而新结果不同，探测会显示隧道不通，连接页会给出新命令。这是重启的预期代价，不把分配表写盘（写盘就会把「令牌只在内存」旁边再养一份持久名单，违反第 9 条）。

忽略名单生效时释放端口，释放后可分给别人。

### 5.7 按节点转发

公开路径：`/h/<nodeId>/<剩余路径>`，外加原样的查询串。

| 情况 | 结果 |
| --- | --- |
| id 不在表里 | `404` |
| 在表里但离线或隧道探测不通 | `502`，正文一句「这台主机没连上」，不把内网端口写进正文 |
| 路径跳出前缀（`..`） | `400` |

转发到 `http://127.0.0.1:<listenPort>/<剩余路径>`。

要复用的纯函数（现成、有测试）：`rewriteLocation`、`rewriteBody`、`rewriteHtml`、`rewriteCss`、`rewriteJs`，位置 `packages/dsh-host-federation/src/host-gateway-path.ts:180-255`。实现时把前缀从 `/threadharbor/gateway/<id>` 换成 `/h/<id>`，函数仍不碰网络。

和现在网关的差别，必须改：

- 现在升级只认一条 `/threadharbor/gateway-ws`（`host-gateway-path.ts:22`）。新转发认 `/h/<id>/` 下的升级，节点真正的前端升级路径是 `/api/remote.mux`（`reference/deepseek-harness/packages/api/gateway/src/stream-protocol.ts:7`）。
- 现在网关丢掉浏览器的 `Cookie`，自己拿着换来的 cookie（`host-gateway.ts:54-66`）。新转发**把浏览器的 Cookie 原样送上去**，也把上游的 `Set-Cookie` 原样送回来。原因见下一小节。
- `Host` 原样用浏览器正在访问的那个。不要改写成 `127.0.0.1`。节点的 `--trusted-host` 和 cookie 都认这个值。
- 查询串、方法、其余头（除 hop-by-hop）原样。`X-Forwarded-*` 节点不读（`api-request-trust.ts:91-118` 的实现里没有这些头），不要靠它过检。
- 只有「合法 embed 文档导航」才改写来源头：`GET`/`HEAD`、查询带 `embed=1` 且白名单非空、`sec-fetch-mode: navigate`、`sec-fetch-dest` 为 `document` 或 `iframe`、`Origin` 缺失或等于中心 public origin、`Referer`（若带）属于 `embedFrameAncestors` 白名单；此时把 `sec-fetch-site` 改写为 `same-origin`。桌面 iframe 切页（含 303 后的第二次 `?embed=1` GET）靠这一条通过节点 DSH 0.3.0 的 CSRF 校验。其余请求（API/XHR、POST、非导航、非 embed、WebSocket 升级）原样保留 `Sec-Fetch-*` 与 `Origin` 交给节点拒绝（403），不能全局剥离，否则会关掉节点对跨站请求/CSWSH 的防护。

响应体改写范围与现在一致：HTML、CSS、JS 以及 `Location`。上限继续用现有的 32 MiB（`host-gateway-path.ts` 里的 `REWRITE_LIMIT_BYTES`）。超过则不改写并记一条日志，避免把二进制当文本。

### 5.8 换 cookie、重换、切换凭据

官方约束（都已在源码里）：

- 只有 `GET /` 且恰好一个 `token` 才换 cookie（`browser-auth.ts:241-247`）。
- cookie 名是访问地址的哈希，`Path=/`（`browser-auth.ts:106-108,121-123`）。同一 `Host` 下所有节点共用**一个** cookie 名。一次只能登着一台，这和「一次只看一台」一致。
- 校验时 cookie 里的 `authority` 必须等于请求的 `Host`（`browser-auth.ts:287-294`）。换票时用的 `Host` 必须是浏览器以后访问的中心域名，不能是 `127.0.0.1`。
- cookie 默认 30 天（`packages/client/connection/src/index.ts:104-113,128`）。启动令牌本身没有期限；节点重启就作废。调研报告写「默认天数未核到」，那一句作废，以这两行为准。
- `/api` 还要求 `Host` 是回环或 `--trusted-host`，带 `Origin` 时必须和 `Host` 相同，`sec-fetch-site: cross-site` 直接拒绝（`api-request-trust.ts:91-118`）。

因此中心不能把各节点的 cookie 都放进浏览器指望它们并存。切换时覆盖这一条 cookie。

也不能让「谁打开了中心网址，谁就自动拿到节点 cookie」。那样公网入口等于免登录进每一台 DSH。现有网关把 cookie 留在服务器上，是因为它前面还有本机 DSH 的准入（`host-gateway.ts:35-36`）。中心没有 DSH，这道准入不在了。

规则：

1. 节点 A 在浏览器已通过本机准入后，`POST /central/v1/switch`，字段 `fromNodeId`、`toNodeId`。中心发一个 32 字节随机串，60 秒、一次有效，绑死 `toNodeId`。
2. 浏览器只在导航 `/h/<to>/?switch=<凭据>` 时带上它。中心核销后立刻作废。
3. 中心向 `127.0.0.1:<端口>/?token=<内存中的启动令牌>` 发 GET，请求头 `Host` 设为对外域名（配置项 `publicHost`，例如 `harbor.example.com`，不含路径）。
4. 上游 `303` 且有 `Set-Cookie`：中心把这张 cookie 交给浏览器，并另设一张路径限定的标记 cookie：名 `th_slot`，`Path=/h/<id>/`，`HttpOnly`，`SameSite=Strict`，`Secure`。值是中心进程内随机密钥（`randomBytes(32)`，不落盘）的 HMAC，内容为节点 id 和到期时间；中心重启后旧标记失效，用户再切一次即可。标记默认 7 天，只证明「这个浏览器做过一次合法切换」。
5. 之后的 `/h/<id>/` 请求必须带上仍未过期的 `th_slot`，中心才把 `Cookie` 转上去。没有标记：`401`，正文告诉用户回到任意一台已经打开的节点，再点一次切换。不在这里自动换票。
6. 上游对一个**带了标记**的请求返回 `401`：中心用内存里的当前启动令牌重做第 3 步，最多一次，然后把新 cookie 和新标记交给浏览器并重放原请求。这是节点重启后的重换。标记不存在或过期，不重换。
7. 心跳带来新的启动令牌时，只更新内存，不主动去换 cookie。等下一次 `401` 再重换，避免无请求时打节点。

启动令牌不出现在 `/h/` 的地址上。`switch` 查询串用完即从 `303` 的 `Location` 里去掉。

### 5.9 浏览器只打本节点

页面所在的源，在第一次切换前是节点自己的源，切换后是中心域名。两种情况下，列表和切换都走**当前页面所在的那台 DSH** 的同源路径，由那台的宿主插件转发到中心。浏览器不设置 `fetch` 去中心的 `/central/...`，否则 `Origin` 对不上，也会把共享令牌暴露到页面。

| 浏览器看到的（同源） | 谁处理 | 中心上的对应 |
| --- | --- | --- |
| `GET /api/threadharbor.central.nodes` | 当前节点插件，先过准入 | `GET /central/v1/nodes` |
| `POST /api/threadharbor.central.switch` | 同上，body `{nodeId}` | `POST /central/v1/switch` |
| `GET /api/threadharbor.central.tunnel` | 同上 | 读心跳应答里已经记下的 `tunnelUp`，不从浏览器侧去扫端口 |

插件转发时加上共享令牌，并删掉中心应答里任何它不认识的字段。列表接口再加一个 `pageNodeId`（当前这台的 id），侧栏用它和地址栏互相核对。地址栏已经是 `/h/<id>/` 时，以地址栏为准。

这些路由挂在节点的 DSH 上，不是挂在中心上。中心不提供 `/api/threadharbor.*`。

---

## 6. 节点配置与设置页

### 6.1 三处分别放什么

| 项 | 放哪 | 原因 |
| --- | --- | --- |
| 中心地址 `centralBaseUrl` | 插件组合配置（profile 里该行的 `config`，非 volatile） | 进程启动就要，且不能经设置通道进浏览器 |
| 共享令牌 `sharedToken` | 同上 | 现有设置槽的 `data` 字典浏览器能读（`host-store.ts:14-21`）。令牌放进去就等于发给了每个打开页面的人。节点实例这里填**本节点自己的令牌**（`central.yml` 的 `nodeTokens[nodeId]`）；观察者桌面仍填中心 `sharedToken`（客户端令牌） |
| 节点 id `nodeId` | 同上 | 改 id 等于另一台节点，必须重启进程才重新登记 |
| 本机 DSH 端口 `dshPort` | 同上 | 固定端口节点填写；随机端口桌面节点改用 `register: true` |
| 显示名 | 设置页，写入现有设置槽 | 改名不用重启。心跳带上新名字 |
| SSH 目标、端口、用户、私钥路径 | 手动隧道用设置页；自管隧道用可信 profile 的 `managedTunnelSsh` | 自管的登记与 SSH 启动都不信任浏览器设置；两种模式都只存路径，不存私钥正文 |
| SSH 跳板 `proxyJump` | 仅手动隧道可在设置页填写；自管模式只允许直连 | 不让跳板子进程绕开非交互登录与严格的主机密钥检查 |
| 可信中心域名 | CLI 启动用 `--trusted-host`，桌面 profile 示例见 §6.3.1 | 插件不改已运行宿主的准入规则 |
| 中心分配的端口 | 不落盘 | 只在连接页向中心现要，避免记下一份过期端口 |
| 启动令牌 | 不落盘 | 每次从本进程取 |

设置页可以显示「共享令牌已配置 / 未配置」，不能把令牌读回来再填进输入框。要换令牌就改 profile 配置并重启这台 DSH。

### 6.2 组合配置样例

```yaml
- id: threadharbor-central-node
  name: '@goodjin2/dsh-host-federation/central-node'
  config:
    centralBaseUrl: https://harbor.example.com
    sharedToken: <本节点在中心 nodeTokens 里的令牌；观察者填中心 sharedToken>
    nodeId: macbook
    dshPort: 3080
```

`centralBaseUrl` 只含协议、主机、端口，不含路径。插件用它拼第 5 节的路径。

### 6.3 启动参数

节点上的 DSH 必须：

```sh
dsh --profile <profile> --port 3080 --no-open \
  --trusted-host harbor.example.com
```

- `--port` 与配置里的 `dshPort` 相同。默认监听仍是回环（官方 web 组合 `packages/bundle/web-app/cordis.patch.yml:174` 用 `ctx.webStartup.port ?? 3080`）。不要加 `--host 0.0.0.0`：官方直接拒绝（`startup.ts:74-76`）。
- `--trusted-host` 写中心域名，不带协议、不带路径。不带端口时，官方按「这个主机名的任意端口」接受（`api-request-trust.ts:68-80`）。公网是 443、浏览器 `Host` 不带端口，就写主机名。
- 漏了这个参数时，页面能打开也会在 `/api` 上收到 403。连接页把「启动参数里是否包含中心域名」列成一项缺项：插件比较配置里的域名和 `connection` 上的 `trustedHosts`。读不到就标成「未能确认」，不要假装通过。

中心那台机器不要装这个插件，也不要跑 DSH。


#### 6.3.1 桌面版随机端口与自管隧道

桌面版保留宿主自动选端口，不配置 `dshPort`；`register: true` 允许插件用实际监听端口登记、获取启动令牌和设置隧道目的端口。端口暂未就绪会在连接页提示并继续尝试；同时省略 `dshPort` 和 `register: true` 时仍是观察者。自管可单独关闭，现有手动命令和托管服务输出不变。

配置示例：将下面配置并入现有 profile 的对应两行，不重复追加行。把示例中的 SSH 主机、用户、密钥路径和令牌换成部署值。`port` 省略时用 22。自管模式只支持直连：若配置了 `proxyJump`，连接页会提示不支持，且不会启动 SSH；需要跳板时请用手动隧道。自管模式不读取浏览器里的 SSH 设置。

```yaml
- id: web-runtime
  config:
    trustedHosts: !!js "[...(ctx.webStartup.trustedHosts ?? []), 'dsh.agentlab.fun']"
- id: threadharbor-central-node
  name: '@goodjin2/dsh-host-federation/central-node'
  config:
    centralBaseUrl: https://dsh.agentlab.fun
    sharedToken: 'REPLACE_WITH_NODE_TOKEN'
    nodeId: macmini
    register: true
    managedTunnel: true
    managedTunnelSsh:
      target: ssh.example.com
      port: 22
      user: tunnel
      identityFile: /absolute/path/to/ssh-key
```

- 自管模式须在 macOS 或 Linux 使用支持所需选项的 `/usr/bin/ssh`；不支持 Windows、缺少相关选项的旧 OpenSSH。主机字段用普通域名或 IPv4；私钥路径须为可读的普通文件。SSH 不读取本机的用户/系统 SSH 配置，要求已核验的目标主机密钥在运行账号的 `known_hosts` 中，并能非交互认证。连接页的「已启动」只表示进程已启动，连通以中心探测为准。
- 看门进程通过宿主独占的管道得知宿主退出，再停止自己启动的 SSH。正常退出走同一条路径；宿主被强制结束时也不需要按保存的 PID 找进程。看门进程单独退出时，插件不等日志管道关闭，立即转为退避并重新检查。若 SSH 还在运行，插件只报告冲突，可能需要人工清理。不会按进程表向其他进程发送信号。
- 扫描只识别本机进程表里明示的常见 `-R` 参数和相同目标主机。出现冲突时，请先核对 PID 确属旧隧道，再停掉它的 LaunchAgent、服务或手动命令；插件会在约 30 秒的检查里接手。别名、SSH 配置中的转发、其他机器上的隧道可能无法识别；这时看连接页的退避提示及中心对应端口，不要按猜测去停进程。
- 从旧固定端口迁移要安排短暂停机。先核对桌面实际加载的插件 checkout、宿主包镜像和重建后的浏览器产物，备份桌面 profile 与旧节点、隧道的两个 plist。先停旧节点和旧隧道，再启动新桌面实例，避免同一个 `nodeId` 换了令牌但仍转发到旧端口。验收实际 `/h/macmini/`、中心显示 `online` 和 `tunnelUp`、旧端口释放，且重启后旧隧道消失、新隧道恢复，再决定是否移除旧 plist。失败时先退出新桌面，恢复旧配置和两个旧任务。加 `trustedHosts` 也可能让桌面目录选择改用浏览器界面；随机端口下退出登录后的 realm 行为尚未验证。

---

## 7. 侧栏整列替换

> 现状（2026-12-18，用户决定）：这一节写的是设计当时的形态。后来左栏又收窄了——顶部品牌行与「新会话」长条按钮、窄轨里的新会话图标都去掉了（新建会话走快捷键与工作区列表里的入口），左栏的全局面板列表也空了出来：手机配对、插件、自动化任务、上下文洞察四个入口搬到了会话右侧的边栏引导页。以下文字保留当时的设计与取舍，不按现状改写。

### 7.1 为什么必须停掉官方那一行

`sidebar` 是 `ui-layout` 声明的单槽（`reference/deepseek-harness/packages/client/ui-layout/src/client/index.ts:58-68`）。官方 `SidebarRoot` 占着它，并在同一次注册里声明 7 个子洞（`packages/client/ui-sidebar/src/client/index.ts:76-89`）：

- `sidebar.brand.mark`（single）
- `sidebar.brand.name`（single）
- `sidebar.toggle.badge`（single）
- `sidebar.panellist`（list）
- `sidebar.workspaces`（single）
- `sidebar.settings`（single）
- `sidebar.footer.action`（list）

同优先级再注册一个 `sidebar` 会在启动时抛错。不停用官方行，我们的外壳上不去。

停用写法放在 **profile 覆盖层**，不是放进本插件的 `cordis.patch.yml`（那份文件只 `insert` 自己的行）。历史就是这样写的（本仓 git `9b47a3e`、`2cca702`、`f85c8a6`）：

```yaml
- id: ui-sidebar
  disabled: true
```

官方行 id 是 `ui-sidebar`（`reference/deepseek-harness/packages/bundle/web-app/cordis.patch.yml` 中该行）。`disabled: true` 的含义见 `docs/official/develop/cordis-tutorial/06-composition-and-hmr.md:14-17`。

### 7.2 我们的外壳怎么注册

在现有浏览器入口里注册同名槽 `sidebar`，`children` 与上面 7 个洞的名字、`kind` 一致。少声明一个，原来的占用方就会注册进一个不存在的洞。

占用方（调研已核对，实现时若官方版本变了要再搜一次）：

| 洞 | 现在谁用 | 本轮 |
| --- | --- | --- |
| `brand.mark` / `brand.name` | 官方品牌（仅 official 构建） | 洞留着，外壳照旧 `renderSlot`，我们不自己画一个假商标 |
| `toggle.badge` | `ui-settings-general` | 留着 |
| `panellist` | 插件管理、定时任务、本仓旧的主机面板 | 前两个留着。本仓那条主机面板注册删掉 |
| `workspaces` | 官方 `ui-workspace` | **留官方实现**，不要再复制一份会话列表 |
| `settings` | `ui-settings-general` | 留着 |
| `footer.action` | 官方扩展，以及本仓 `HostSwitcher` | 洞留着。`HostSwitcher` 这条注册删掉，避免和主机行重复 |

外壳自己的结构，自上而下，与静态预览一致：

1. 品牌行（官方 `SidebarRoot.tsx` 里 `.logoRow` 那一块，继续把 mark/name 交给槽）。
2. 「新建会话」（继续调用官方注入的 `startSession`）。
3. **主机行**，以及就地展开的列表。这是外壳自己的组件，不是第 7 个洞。
4. 官方面板行（`panellist`），有才显示。
5. 工作区（`renderSlot('sidebar.workspaces', { wide, expandSidebar })`）。
6. 底部 `footer.action`，然后设置。

`wide` 和 `expandSidebar` 必须传。官方工作区在窄栏里会调用 `expandSidebar`（`ui-workspace/.../WorkspaceBrowser.tsx` 中 `expandSidebar()` 的分支；外壳侧现成写法是 `SidebarRoot.tsx:297-301`）。不传的话，窄栏里的搜索和展开会没有落点。

主机行的行为：

- 折叠时一行：当前页的显示名、在线点、展开箭头。
- 展开时列表推开下面的区域。每行：点、显示名。离线的行加「离线」，不可切换。
- 当前页那一行高亮并显示「本机」。没有第二套「这台进程才是本机」的标记。`pageNodeId` 只用来知道当前是谁，不单独画出来。
- 列表数据来自第 5.9 节，不来自旧登记簿。

官方在同一次 `apply` 里还注册了 `shell.leading`（`ui-sidebar/src/client/index.ts:94-98`），给 macOS 收起侧栏后的窗口按钮。整行停用后这个也没了。复制 `HeaderLeadingControls.tsx` 并同样注册到 `shell.leading`，注入面沿用官方的 `startSession` 和 `toggleSidebar`。不要改 `shell.leading` 的槽名。

### 7.3 复制哪些文件

从 `reference/deepseek-harness/packages/client/ui-sidebar/` 复制到本仓 `src/sidebar-fork/`，文件名改成下面这样，避免和官方包的类型、样式类在心理上混成一个模块：

| 来源 | 本仓 |
| --- | --- |
| `src/client/SidebarRoot.tsx` | `src/sidebar-fork/ForkSidebar.tsx` |
| `src/client/SidebarRoot.module.css` | `src/sidebar-fork/ForkSidebar.module.css` |
| `src/client/HeaderLeadingControls.tsx` 及它的 css | `src/sidebar-fork/ForkLeading.tsx` 及 css |
| `src/client/locales.ts` 里品牌、新建会话、面板这几条 | 并进本仓已有词典，不整文件复制 |

不复制官方 `package.json`、不把 `@deepseek-ai/dsh-client-ui-sidebar` 加进依赖再去改 `node_modules`。官方包继续装在 profile 里，只是那一行 `disabled`。

类型：组件的 props 用本仓浏览器侧已经在用的槽位类型。7 个洞的声明写在我们自己的 `register` 调用里。不要 `import` 官方侧栏的运行时符号。官方若导出我们需要的类型，只允许 `import type`，并且在文件头注明取自 0.2.0-rc.2 的哪一个路径，升级时好搜。

主机行是新文件 `src/sidebar-fork/HostRow.tsx`，不往官方文件里缝逻辑。官方文件只改「在新建会话和面板行之间插入 HostRow」这一处，方便以后对照 diff。

> 2026-12-24 更新：上表的复制源已换成已装的官方 0.3.0-rc.2（`SidebarRoot.tsx`、`SidebarRoot.module.css`、`HeaderLeadingControls.tsx`、`scroll-handoff.ts`、`panel-pins.ts`、`PanelIcon.tsx`），逐字复制、本地差异带 `threadharbor:` 标记；本包不渲染「新建会话」按钮，HostRow 是列的第一块。「不要 `import` 官方侧栏的运行时符号」仍然成立（类型从 `@deepseek-ai/dsh-client-ui-sidebar/client` 取）；复制件运行时 import 的是 `@deepseek-ai/dsh-client-ui-primitives/client`，与官方外壳相同。现行口径见 `2026-12-21-sidebar-session-tree.md` §4.8。

文案走本仓词典。不要在组件里写死中文或英文句子。

### 7.4 回滚

回到官方侧栏：从 profile 覆盖层删掉 `ui-sidebar` 的 `disabled: true`，重启 DSH。官方外壳回来，我们的 `sidebar` 注册会和它冲突，所以回滚时还要停用本插件的浏览器行，或者在我们的入口用一个配置开关不去注册 `sidebar`。

实现时做成一个开关，默认开：

- 开关开：注册我们的 `sidebar`，profile 里官方行保持 `disabled`。
- 开关关：我们不注册 `sidebar`。把官方那两行 `disabled` 去掉，即恢复官方列。

只删 `disabled`、却留着我们的注册，启动会因为重复占槽失败。回滚说明里两步都要写。

静态预览已按上述三条口径更新：页头「已定的三条口径」一段写的就是这三条；列内依次是品牌行、新建会话、主机行（含就地展开的列表）、官方面板行、工作区、底部设置；切换脚本把「本机」移到当前页那一行。实现照预览的结构和脚本，不要照更早版本的旧说明。

---

## 8. 连接页与命令

连接页是设置里的一节，不是侧栏上的第二套主机管理。打开时向本节点要：登记结果（有没有端口）、隧道通不通、下面这份缺项。

### 8.1 还缺什么时不给命令

每一项单独一行，缺了就说明去哪填：

| 缺项 | 去哪补 |
| --- | --- |
| 中心地址、共享令牌、节点 id、本机端口 | profile 里该插件的 `config`，然后重启 |
| 显示名 | 设置页 |
| SSH 目标、用户 | 设置页 |
| 私钥路径 | 设置页。不填则命令里不写 `-i`，走 ssh 默认密钥 |
| 中心还没给出端口 | 先看登记错误。中心没起、令牌错、id 被忽略、端口用尽，各显示第 5.2 节那个 `error` |
| `--trusted-host` 未能确认含中心域名 | DSH 启动参数，见第 6.3 节 |

私钥正文、密码不出现在这一页，命令里也不出现。

### 8.2 会话里执行的长命令

端口和各项都齐了才显示。整段可复制。下面按示例值写出，实现时替换尖括号：

```sh
# 节点上执行。中心端口以连接页为准，不要手改旧稿。
while true; do
  ssh -N -T \
    -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=15 \
    -o ServerAliveCountMax=3 \
    -o TCPKeepAlive=yes \
    -o StrictHostKeyChecking=accept-new \
    -i ~/.ssh/id_ed25519 \
    -p 22 \
    -R 127.0.0.1:19000:127.0.0.1:3080 \
    tunnel@harbor.example.com
  echo "ssh exited ($?), retry in 5s" >&2
  sleep 5
done
```

- `-N -T`：不执行远程命令、不分配终端。
- `ExitOnForwardFailure`：端口被占时立刻失败，而不是假装连上。
- `ServerAlive*`：约 45 秒无响应就断开，交给循环重拨。
- `-R` 左侧的 `127.0.0.1:` 把中心上的监听限制在回环。
- 有 `proxyJump` 时加 `-J <proxyJump>`。没有私钥路径时去掉 `-i` 那一行。

会话执行这条即可。它是前台循环，会话停则隧道停。长期运行用下面的系统服务，不要两处同时开着同一条 `-R`。

### 8.3 systemd（节点是 Linux 时）

`/etc/systemd/system/threadharbor-tunnel.service`：

```ini
[Unit]
Description=ThreadHarbor reverse tunnel to center
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=<运行 DSH 的用户>
ExecStart=/usr/bin/ssh -N -T -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o TCPKeepAlive=yes -o StrictHostKeyChecking=accept-new -i /home/<user>/.ssh/id_ed25519 -p 22 -R 127.0.0.1:19000:127.0.0.1:3080 tunnel@harbor.example.com
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

`systemctl --user` 或系统级都可以，和 DSH 用同一个用户。用户级时把 `WantedBy` 换成 `default.target` 并 `loginctl enable-linger`。文档里两句都写上。

### 8.4 launchd（节点是 macOS 时）

`~/Library/LaunchAgents/com.threadharbor.tunnel.plist`：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.threadharbor.tunnel</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/ssh</string>
    <string>-N</string>
    <string>-T</string>
    <string>-o</string><string>ExitOnForwardFailure=yes</string>
    <string>-o</string><string>ServerAliveInterval=15</string>
    <string>-o</string><string>ServerAliveCountMax=3</string>
    <string>-o</string><string>TCPKeepAlive=yes</string>
    <string>-o</string><string>StrictHostKeyChecking=accept-new</string>
    <string>-i</string><string>/Users/good/.ssh/id_ed25519</string>
    <string>-p</string><string>22</string>
    <string>-R</string><string>127.0.0.1:19000:127.0.0.1:3080</string>
    <string>tunnel@harbor.example.com</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
```

```sh
launchctl bootout gui/$UID ~/Library/LaunchAgents/com.threadharbor.tunnel.plist 2>/dev/null || true
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.threadharbor.tunnel.plist
```

端口变化后要改 plist 再 bootstrap。连接页在「中心给出的端口和命令里的端口不一致」时显示警告。

### 8.5 探测怎么算通

连接页的「探测」不从浏览器去连 SSH 端口。它调用 `GET /api/threadharbor.central.tunnel`。节点插件看的是自己最近一次心跳应答里的 `tunnelUp`：

- `true`：中心能对 `127.0.0.1:<分配端口>` 完成 TCP 连接。显示「隧道已通」。
- `false`：心跳是成功的（否则拿不到这个字段），但端口没人听。显示「进程在线，隧道未通」和那条命令。
- 心跳接口本身失败：显示「中心不可达」或具体的 `error`，不把 `tunnelUp` 猜成 false。

中心侧的判定就是第 5.3 节那一次连接。不发送 HTTP 请求去读 DSH 页面，避免探测本身触发换票。

---

## 9. 安全

### 9.1 两把令牌

| | 共享令牌 | 启动令牌 |
| --- | --- | --- |
| 谁生成 | 操作者，写入中心配置和每个节点的组合配置 | 节点 DSH 进程 |
| 放哪 | 两边的配置文件 | 只在中心进程内存，节点侧只活在 DSH 进程里 |
| 用来 | 登记、心跳、拉列表、申请切换凭据 | 向节点换浏览器 cookie |
| 轮换 | 改两边配置，重启中心和各节点 | 节点重启即换；心跳带上新值 |
| 泄露后 | 别人可以登记假节点、占用端口 | 在标记 cookie 还有效时可以重换进那一台 |

共享令牌用密码学随机串，至少 32 字节再做 base64url。不要用节点 id 或主机名。

轮换共享令牌：先改中心配置并重启中心（内存表清空），再改各节点并重启。中间会有一段全部离线。不提供「两把同时有效」的窗口，避免实现成第二套会话。

### 9.2 什么不准落盘

中心进程禁止写：启动令牌、切换凭据、上游 `Set-Cookie`、登记表。配置文件只有共享令牌、`publicHost`、监听地址、端口范围、忽略名单、标记有效期。

日志同样禁止这些字段。登记失败可以记节点 id 和 `error` 代码。

节点侧：启动令牌不进 `host-store` 的 `data`。共享令牌不进设置页的可回显字段。

### 9.3 传输

- 浏览器到 nginx：TLS。没有 TLS 就不部署，因为 cookie 是会话本身。
- nginx 到中心服务、中心服务到隧道端口：都在中心的回环上。
- 隧道是 SSH。
- 节点到中心的登记走 `https://<中心域名>/central/v1/...`，不另开明文端口。

### 9.4 nginx 暴露面

公网 location 只保留：

- `/h/`
- `/central/v1/register`
- `/central/v1/heartbeat`
- `/central/v1/nodes`
- `/central/v1/switch`
- `/central/v1/health`

`/central/` 状态页不进公网。登记接口没有令牌就是 401，不能靠「不告诉别人网址」当保护。

中心 SSH 只对节点使用的那个用户开放隧道所需的权限。这个用户不要能登录 shell（`sshd` 的强制命令或 `no-pty` 加上命令里已有的 `-N`）。具体 sshd 片段：

```text
Match User tunnel
  AllowTcpForwarding remote
  GatewayPorts no
  PermitTTY no
  ForceCommand /bin/false
```

`ForceCommand /bin/false` 与 `ssh -N` 可以同时用：`-N` 不执行远程命令。实现时若某版 sshd 拒绝这种组合，删掉 `ForceCommand`，保留 `PermitTTY no` 和 `AllowTcpForwarding remote`，并在部署记录里写明。这是推断中的兼容点，双机验收时要看一眼 `sshd` 日志。

### 9.5 冒名和误注册

- 没有共享令牌不能进表。这是唯一的「允许成为节点」的门槛。
- 已存在的 id 再次登记会覆盖显示名和启动令牌。令牌泄露后，攻击者可以抢掉一个已知 id 的转发。缓解：id 本身不公开到公网列表（列表要令牌），并且状态页能看见 `registeredAt` 突然刷新。不做第二因素，避免超出已确认范围。
- 忽略名单放配置文件。中心重启后仍然有效。被忽略的 id 拒绝登记，已有内存记录删除。
- 切换凭据绑节点 id、一次、60 秒。凭据不对不换 cookie。
- 没有 `th_slot` 标记，公网 `/h/<id>/` 不换票、不把内存里的启动令牌用出去。

---

## 10. 异常与降级

| 情况 | 行为 |
| --- | --- |
| 隧道断了，心跳还在 | 列表里在线，但 `tunnelUp` 为假。点它不导航。连接页显示「进程在线，隧道未通」。正在看这台的浏览器，下一次 `/api` 得到 `502`。 |
| 中心进程不可达 | 节点每 30 秒重试登记或心跳，页面列表接口失败时侧栏保留上一次成功的列表并显示「名单可能过期」。没有上一次就只留当前这一台（名字用本机配置的显示名），避免侧栏空白。不把失败伪装成「没有别的机器」。 |
| 节点离线（90 秒无心跳） | 列表仍显示，灰点加「离线」。点选只提示，与预览里离线那一态一致。端口保留。 |
| 节点重启，启动令牌变了 | 心跳带新令牌。已打开的页面在上游 `401` 且标记有效时重换一次。标记也没了：第 5.8 节的 401 说明，用户从仍能打开的任意节点再切一次。 |
| cookie 过期 | 与上一行同一条重换路径。官方默认 30 天。 |
| 分配端口在中心上已被别的程序占用 | `ssh -R` 因为 `ExitOnForwardFailure` 失败。中心探测为不通。处理：换一个没被占用的范围或停掉占端口的程序后，把该 id 写入忽略名单再从名单去掉，从而在**下一次中心重启**重分。不在运行中悄悄改端口，否则已经发出去的命令会对不上。若要立即换端口，只能重启中心进程（内存重分）。这一点写进连接页的失败说明。 |
| 节点改显示名 | 下一次心跳更新。列表跟着变。id 不变，端口不变。 |
| 同一 id 重复登记 | 更新事实，端口不变。后写的启动令牌胜出。 |
| 中心重启 | 内存清空。节点下一次心跳若得到 `404 unknown-node`，改为重新登记并采用新端口。旧隧道还连在旧端口上也不再被转发。连接页改显示新命令。 |
| 浏览器还停在已经不存在的节点 | `/h/<id>/` 得到 `404`。侧栏若还能向「当前节点」要列表，会失败（这台已经没有进程）。页面显示 404 正文，不自动跳到别的节点。用户从另一台仍活着的本机地址再进去。 |
| 忽略名单加上当前正在看的 id | 下一次请求 `404`。行为与上一行相同。 |
| 共享令牌配错 | 登记 `401`。连接页显示「中心拒绝了令牌」，不生成 SSH 命令。 |

侧栏不在中心不可达时禁用「新建会话」和工作区。那两块是当前这台 DSH 自己的，不依赖中心。

---

## 11. 迁移与删除

### 11.1 先告诉用户，再删数据

升级说明里用单独一段写明，将停止使用、且不迁走的内容：

- 设置槽里的 `dsh.host.registry`（旧登记簿，`registry.ts:84`）
- `dsh.host.identity`
- `dsh.host.self`（`federation-keys.ts:13`）
- `dsh.tailscale.peers`、`dsh.tailscale.refresh`、`dsh.tailscale.refreshed`、`dsh.tailscale.error`（`tailscale-keys.ts:13-27`）
- 浏览器 `localStorage` 的 `threadharbor.sidebarTree`（`src/sidebar-tree.ts:35`）

保留 `dsh.host.accessOrigin`。手机配对还在用它（`src/pairing-panel.ts` 与 `federation-keys.ts:19`）。

实现不要在第一次启动时静默 `unset` 这些键。设置页出现一节「旧的主机登记还在」，用户点确认后才删除上面列出的键。中心侧没有旧数据可迁。

### 11.2 组合行

`cordis.patch.yml` 删除：

| 行 id | 现在的位置 | 模块 |
| --- | --- | --- |
| `threadharbor-tailscale` | 约 42–43 行 | `tailscale` |
| `threadharbor-ssh-deploy` | 约 44–45 行 | `ssh-deploy` |
| `threadharbor-federation-sync` | 约 54–55 行 | `federation-sync` |
| `threadharbor-host-gateway` | 约 49–50 行 | `host-gateway` |

`threadharbor-host-store`（约 35–36 行）**保留**。它仍是设置通道的槽：显示名、SSH 事实、访问源、以及「用户确认后删除旧键」都走它。理由：浏览器设置必须落在这台机器的 profile 里，而不是落在 `localStorage`（`host-store.ts:1-21` 已经说明这件事）。不要把共享令牌放进这个槽。

`threadharbor-client` 保留，浏览器入口还在。

新增 `threadharbor-central-node`，指向新的宿主模块。

profile 覆盖层另加 `ui-sidebar` / `disabled: true`（第 7.1 节）。

### 11.3 宿主侧文件

删除整文件（及它们的测试）：

- `packages/dsh-host-federation/src/tailscale.ts`、`tailscale-keys.ts`
- `ssh-deploy.ts`、`ssh-deploy-id.ts`、`src/ssh/` 整个目录
- `host-remote-sessions.ts`、`host-remote-ops.ts`
- `federation-sync.ts`、`federation-merge.ts`、`federation.ts`
- `host-gateway.ts`（插件壳）

`host-gateway-path.ts` 里的改写函数**挪到** `packages/dsh-central/`，测试一起挪。节点上不再挂网关。留在节点侧会和中心各做一遍改写，路径前缀会叠两次。

`federation-keys.ts` 里只保留 `HOST_ACCESS_ORIGIN_KEY` 和 `FULL_UI_PAIR_PATH`（`/threadharbor/federation/pair-url`）。删掉 `HOST_SELF_KEY`、`FEDERATION_ANNOUNCE_PATH`、`FEDERATION_PUSH_PATH`。

配对路由从 `federation-sync.ts` 挪到新的节点模块，路径字符串不变。手机配对面板继续请求这条路径（`tests-client/pairing-panel.spec.ts` 锁着 `/threadharbor/federation/pair-url`）。不要改成别的路径，也不要动独立仓库里的 `/threadharbor/mobile/pair-url`。

`registry.ts` 的旧登记类型随登记簿删除。SSH 事实的字段定义留一份给设置页和登记 body 共用，不要再带 `launchUrl`、`remote`、`address` 这三项旧字段。

`index.ts` 的导出列表按删除结果改。`tests/wiring.spec.ts` 会检查组合行和模块对得上，删行之后跑它，缺的接线会在这里暴露。

### 11.4 路由

节点上删除，不再注册：

- `/api/threadharbor.host-ssh.inspect`
- `/api/threadharbor.host-ssh.deploy`
- `/api/threadharbor.host-ssh.operation`
- `/api/threadharbor.host-ssh.peer`
- `/api/threadharbor.host-ssh.connect`
- `/api/threadharbor.host-ssh.check`
- `/api/threadharbor.host-ssh.serve`
- `/api/threadharbor.host-ssh.service`
- `/api/threadharbor.host-ssh.start`
- `/api/threadharbor.host-ssh.local.assets`
- `/api/threadharbor.host-ssh.local.pick-identity`
- `/api/threadharbor.host-remote.sessions`
- `/api/threadharbor.host-remote.op`

以上常量在 `ssh-deploy.ts:29-41`。

删除：

- `/threadharbor/federation/announce`
- `/threadharbor/federation/push`
- `/threadharbor/gateway/` 以及 `/threadharbor/gateway-ws`

保留：

- `/threadharbor/federation/pair-url`

新增第 5.9 节的三条 `/api/threadharbor.central.*`。

### 11.5 浏览器侧注册

`src/client/index.ts` 里删掉：

- `sidebar.panellist` 上 id 为旧主机面板的那条（约 190–193 行）
- `main` 上同一面板的那条（约 194–197 行）
- `sidebar.footer.action` 的 `HostSwitcher`（约 205–214 行）
- `maybeRegisterSidebarTree`（`sidebar-tree.ts:78-79` 用 `priority: -10` 盖住 `sidebar.workspaces`）

保留：

- `settings.section` 改成连接页加「确认删除旧登记簿」，不再渲染 SSH 部署和 Tailscale 选择器
- `pairing-panel.ts` 的 `sidebar.panellist` 和 `main`（`PAIRING_PANEL_ID = 'threadharbor-pairing'`）

随旧能力删除的浏览器文件（先全仓搜引用再删，下面是当前已经查到的入口）：

- `src/sidebar-tree.ts`、`src/host-session-tree.tsx`、`src/host-session-tree.module.css`
- `src/remote-session-poll.ts`、`src/remote-tree-actions.ts`、`src/remote-session-store.ts`、`src/remote-conversation.tsx`
- `src/ssh-deploy.ts`、`src/ssh-bind-progress.ts`、`src/ssh-bind-progress-ui.tsx`
- `src/host-switcher.tsx`
- `src/host-check.tsx`（只服务于 tailscale serve 检查）
- `src/federation-announce.ts`

`src/panel.tsx` 若只剩部署和 Tailscale，整文件删除，设置节改由连接页组件替换。词典 `src/locales.ts` 里 `panel.tailscale.*`、`panel.check.*`、ssh-deploy 文案一并删，避免测试还要求它们成对。

`src/copy-for-ai.ts` 里 `ssh-deploy` 等场景若没有调用方，一起删。

### 11.6 不删

- 手机配对面板、配对文案、`dsh.host.accessOrigin`、`/threadharbor/federation/pair-url`。
- `dsh-mobile-relay` 仓库及其 `/threadharbor/mobile/pair-url`。
- 官方 `ui-workspace`。我们不复制会话列表。

---

## 12. 部署

两台机器。下面用「中心是 Linux、节点是本机 macOS」作为第 13 条的那一次验收。反过来也可以，命令按系统对调。

### 12.1 中心

1. 安装 nginx 和 Node。不安装 DSH。
2. 配置文件 `/etc/threadharbor/central.yml`：

```yaml
listen: 127.0.0.1:7090
publicHost: harbor.example.com
# 观察者/客户端令牌：可看 nodes/status、申请 switch，不能 register/heartbeat
sharedToken: <随机串>
# 各节点自己的令牌：register/heartbeat 只认本节点这一项；轮换期可写 [旧, 新] 两个
nodeTokens:
  macbook: <随机串>
  other-node: [<旧随机串>, <新随机串>]
portBase: 19000
portSpan: 1000
ignoreNodeIds: []
switchGrantTtlSec: 60
markerTtlSec: 604800
# 浏览器入口：默认 path（旧 /h/ 路径，行为不变）；port = 每节点独立端口网关
webMode: path
# port 模式的第二监听（仅回环；默认 127.0.0.1:7091）
gatewayListen: 127.0.0.1:7091
# 公开端口 = 节点 listenPort + gatewayPortOffset（默认 10000；不得与隧道端口窗口重叠）
gatewayPortOffset: 10000
# 可省略：默认同目录 central-ports.json；记录 nodeId→listenPort，中心重启后同 nodeId 复用端口
portStateFile: /var/lib/threadharbor/central-ports.json
# 按节点 id 隔离 DSH 登录 cookie
cookieIsolation: true
# 允许 iframe 嵌入 /h/<id>/ 与 port 模式节点页的父源白名单；仅当请求带 embed=1 时生效。空/省略 = 禁止嵌入。
# 支持精确 origin；平台/桌面父页使用随机端口时可写回环通配端口条目：
#   http://127.0.0.1:* / http://localhost:*（https 同理）
# port 模式下同 publicHost 任意端口（节点页互相嵌套切换）自动视为合法父源，CSP 自动追加
#   https://<publicHost>:* / http://<publicHost>:*；也可显式写这两条（只接受中心 publicHost 的通配端口）。
# 注意：CSP 不接受 IPv6 字面量的通配端口 http://[::1]:*（浏览器会忽略并告警）；
# 需要 IPv6 loopback 时写具体端口如 http://[::1]:3080。解析器暂仍接受旧写法以兼容旧配置。
embedFrameAncestors:
  - https://harbor.example.com
  - https://harbor.example.com:*
  - http://127.0.0.1:3080
  - http://localhost:3080
  - http://127.0.0.1:*
  - http://localhost:*
```

> `allowEmbedding` 字段已移除：旧配置仍写它会在启动时报 `ConfigError`，按提示改用 `embedFrameAncestors`。

文件权限 `0600`，属主是跑进程的用户。

3. systemd `/etc/systemd/system/threadharbor-central.service`：

```ini
[Unit]
Description=ThreadHarbor center
After=network-online.target

[Service]
Type=simple
User=threadharbor
ExecStart=/usr/bin/node /opt/threadharbor/packages/dsh-central/dist/main.js --config /etc/threadharbor/central.yml
Restart=on-failure
RestartSec=2
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

4. nginx：

```nginx
server {
  listen 443 ssl;
  server_name harbor.example.com;
  # 证书按这台机器现有方式填写

  proxy_http_version 1.1;
  proxy_buffering off;
  proxy_cache off;
  proxy_read_timeout 3600s;
  proxy_send_timeout 3600s;

  location /h/ {
    proxy_pass http://127.0.0.1:7090;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $http_connection;
  }

  location = /central/v1/health { proxy_pass http://127.0.0.1:7090; }
  location = /central/v1/register { proxy_pass http://127.0.0.1:7090; }
  location = /central/v1/heartbeat { proxy_pass http://127.0.0.1:7090; }
  location = /central/v1/nodes { proxy_pass http://127.0.0.1:7090; }
  location = /central/v1/switch { proxy_pass http://127.0.0.1:7090; }

  location /central/ { return 404; }
}
```

`Host $host` 保持浏览器原来的主机名。不要用 `proxy_set_header Host 127.0.0.1`。

5. SSH 用户 `tunnel` 按第 9.4 节限制。
6. 状态页：在中心上 `curl -sS http://127.0.0.1:7090/central/v1/health` 应返回 `{"ok":true}`。看清单用浏览器打开 `http://127.0.0.1:7090/central/`（SSH 端口转发也可以）。这不是给普通浏览器用户的地址。

### 12.2 节点

1. 本机照旧安装 DSH 和本插件。中心不装。
2. profile 写入第 6.2 节的配置，并写入第 7.1 节的 `ui-sidebar` 停用。
3. 用第 6.3 节的参数启动。`--port` 与 `dshPort` 一致。
4. 打开这台的本机地址，进入连接页，补显示名和 SSH 事实。
5. 缺项清零后复制命令，先在会话里跑通（第 8.2 节），再装成 launchd 或 systemd。
6. 连接页显示「隧道已通」后，从侧栏切到另一台。地址栏变成中心域名。

### 12.3 建议的验证顺序

1. 中心 `health` 通，状态页是空表。
2. 只起节点、不起隧道：状态页出现该 id，离线或「刚登记」，`tunnelUp` 为假。侧栏能看见它，点了不跳转。
3. 拉起隧道：`tunnelUp` 变为真。
4. 从节点本机页切到中心路径，会话列表是那一台自己的，不是合并树。
5. 停掉隧道：已打开的页面随后 `502`，侧栏变成不可切。
6. 重启节点 DSH：心跳恢复后，带标记的页面能继续（重换）；这是双机上最容易失败的一步，单独看。
7. 重启中心：节点重新登记，连接页端口若变化，按新命令重连。

---

## 13. 验收与测试

### 13.1 十三条决定怎么验收

| # | 怎么算通过 |
| --- | --- |
| 1 | 远端机器没有跑过本仓的部署脚本。进程列表里没有 ssh-deploy 的安装步骤。插件是在那台机器上自己装的。 |
| 2 | 浏览器里只有一棵会话树，属于地址栏那一台。官方 `ui-sidebar` 行是 `disabled`。侧栏 DOM 来自 `ForkSidebar`。 |
| 3 | 主机行没有分组标题，没有 IP。当前行有高亮和「本机」，其他行没有。 |
| 4 | 品牌行和「新建会话」在主机行之上。展开列表把工作区顶下去，没有 `position: fixed` 的浮层。对照 `multi-host-sidebar-mock.html` 的列结构。 |
| 5 | 从节点本机地址点另一台后，地址栏是 `https://<中心>/h/<id>/`，刷新仍停在这里。会话、设置都属于这一台。 |
| 6 | 中心 `sshd` 上能看到节点连入的 `-R`。节点之间没有隧道。状态页的端口与 `-R` 左侧一致。 |
| 7 | 中心 `ps` 里没有 `dsh`。有一个 node 进程和一个 nginx。配置是单一 YAML。 |
| 8 | 抓一段中心日志，确认没有令牌字符串。停掉节点 90 秒后状态变为离线。30 秒有心跳记录（时间戳间隔）。 |
| 9 | 状态页没有添加/删除按钮。把 id 写进 `ignoreNodeIds` 并重启中心后，该 id 消失且登记返回 `ignored`。 |
| 10 | 连接页命令可粘贴运行。缺一项时不给假命令。隧道没起时探测结果为未通。 |
| 11 | 全仓搜不到这四项的路由和组合行。手机配对页仍能取出 `/threadharbor/federation/pair-url`。中转仓库没有 diff。 |
| 12 | 升级后旧键还在，直到用户在设置里确认。中心状态页从空表开始，不出现旧登记簿里的主机。 |
| 13 | 第 12.3 节在「macOS 节点 + Linux 中心」上走完，并有一次反向角色的记录：Linux 当节点、macOS 当中心，至少走通登记、隧道和一次切换。第 13 条要求的是这两台机器，角色对调一次是为了挡住「命令只在一种系统上写对了」。 |

### 13.2 自动化覆盖什么

| 检查 | 覆盖 | 不覆盖 |
| --- | --- | --- |
| `packages/dsh-central` 单测 | 端口分配与环绕、重复登记不换端口、忽略名单、90 秒离线、令牌不出现在 JSON 里、无标记不换票、标记有效才重换一次、改写前缀 `/h/<id>` | 真 SSH、真 nginx |
| 现有改写测试随文件挪走 | HTML/CSS/JS/`Location` 前缀 | |
| 节点插件单测 | 登记 body 的形状、共享令牌不进设置字典、同源代理会删掉未知字段、配对路径仍是原来的字符串 | 真中心 |
| `npm run typecheck` 与 `npm run typecheck:client` | 宿主与浏览器类型 | |
| `npm run test` 与 `npm run test:client` | 上面这些，以及删完之后配对面板测试仍在 | |
| `npm run build` | `lib/client.js` 含新外壳 | 桌面不重启就仍是旧包 |
| `tests/wiring.spec.ts` | 删掉的组合行不再被引用，新行指向存在的模块 | |
| 容器级 `node scripts/check-client-activation.mjs threadharbor`（脚本在 `dsh-plugins/scripts/`，不在本仓） | 浏览器半边在故障注入下不会悄悄装不上 | 视觉 |
| `npm run check` | 只串 `typecheck`、`test`、`build`（`package.json:93`） | **不含** `typecheck:client` 和 `test:client`。这两条要单独跑 |

双机不进单元测试。没有两台机器时，实现任务不能把第 12.3 节标成通过。

### 13.3 激活和回滚试一次

在测试 profile 里：

1. 停用官方侧栏、打开我们的开关，重启。七个洞上的官方占用方（设置、工作区、插件行）仍在，主机行出现。
2. 关掉我们的开关并去掉 `disabled`，重启。官方侧栏回来，没有主机行，启动日志里没有「重复注册 sidebar」。

第 2 步失败就说明回滚不是「一行」，要改第 7.4 节的实现直到它是。

---

## 14. 风险与未验证

截至 2026-12-11，下面这些没有在双机上跑过。文档里写了预期，不把预期写成已经发生的事。

1. **停用官方侧栏之后，各注入方重挂的时序没有实机验证。** `slots.inject` 会等洞出现，推断上我们先声明七个洞即可。若某个官方包在 `disabled` 的同一轮里缓存了「洞不存在」并不重试，工作区会空白。第 13.3 节就是为了抓住这个。
2. **`--trusted-host` + 反向隧道 + nginx 三者一起没有测过。** 单独看源码，`Host` 原样、令牌换票时用同一 `Host`，`/api` 应能通过。任何一个环节改写了 `Host` 都会 403。验收时抓一条节点访问日志核对 `Host`。
3. **节点重启后，浏览器重换的手感没有测过。** 规则是标记有效才重换一次。若官方把 `401` 写成别的状态，重换不会触发，页面会停在未登录。实现时对「上游 401」做测试替身；真机只在第 12.3 节第 6 步看。
4. **cookie 默认 30 天已经在源码里核对**（`connection/src/index.ts:104-113`）。没核对的是：桌面版安装包是否与 `reference/` 这棵 0.2.0-rc.2 逐字节一致。若桌面包改过 `cookieMaxAgeDays`，以桌面包为准，来改标记默认为「不超过官方 cookie 期限」。
5. **fork 的上游成本。** 官方侧栏一改布局，`src/sidebar-fork/` 要手工合并。把差异限制在「插入 HostRow」和注册入口，就是为了让 diff 还能看。升级 DSH 时把这一目录列入对照清单，不要指望依赖升级把 fork 带过去。
6. **`ForceCommand /bin/false` 与 `ssh -N` 的组合**在目标 sshd 上是否接受，未验证（第 9.4 节）。
7. **同一 `Host` 只有一个 cookie 名**（`browser-auth.ts:106-108`）。快速连点两台时，后一次导航覆盖前一次。这是「一次只看一台」的结果，不是并发会话。不要在实现时再加多开窗口同步。
8. **中心重启会换端口分配的结果**（若环绕起点上的旧端口被占）。连接页必须显示新端口。没有持久分配表是有意的。

不做的替代方案，写在这里以免实现时再走回去：

- 中心代持 cookie、浏览器不保存：公网 `/h/` 会变成免登录入口。否决。
- 每台一个子域名来绕开 cookie 只有一份：证书、`--trusted-host` 和「浏览器停在一个中心地址」都对不上。否决。
- 端口用哈希本地算、不回传：冲突时节点不知道该连哪个口，也违反「由中心回传」。否决。
- 继续用节点上的旧网关、中心只做 TCP：旧网关的升级路径和 cookie 策略都是按「浏览器还停在本机源」写的，留着会和 `/h/` 改写叠在一起。否决，所以删 `threadharbor-host-gateway`。

---

## 15. 决定对照

| 决定 | 落在 |
| --- | --- |
| 1. 各机自装，删除远程部署 | 1.2、1.3、11.2、11.3、11.4 |
| 2. 一次一台，整列替换官方侧栏 | 1.1、7 |
| 3. 显示名 + 在线点，不分组，当前行高亮并带「本机」 | 7.2、5.4、10 |
| 4. 品牌行与新建会话保留，主机行在其下，就地展开 | 7.2，对照预览文件结构 |
| 5. 整页切换，经中心；首次可从任意节点打开 | 3.1、3.2 |
| 6. 星形反向隧道，端口分配并回传 | 3、5.2、5.6、8.2 |
| 7. 中心不装 DSH；nginx + 单进程 + 一份配置 | 4.3、4.4、12.1 |
| 8. 共享令牌，启动上报，30 秒心跳，90 秒离线，启动令牌只在内存 | 5.2、5.3、6、9.1、9.2 |
| 9. 只读状态页，动态清单，忽略名单清退 | 5.5、5.2、9.5 |
| 10. 连接页命令、缺项、探测、系统服务 | 8 |
| 11. 删除四项旧能力；手机配对和中转不动 | 11，配对路径保留说明在 11.3、11.6 |
| 12. 不迁移旧登记簿；删除前告知 | 11.1 |
| 13. macOS + Linux 双机验收 | 12.3、13.1 第 13 行 |
| 14. 一次性切换凭据 + 路径标记 cookie，公网入口不自动换票 | 5.8、9.5、10 |
| 15. 登记走 HTTPS、数据走隧道，端口先回传再用 | 3.3、5.2、5.6、6.1 |
| 16. 删节点网关、改写逻辑搬到中心；设置槽保留但不放共享令牌 | 5.7、6.1、11.2、11.3 |

---

## 实现时建议的拆分

不是本轮要做的事，只是避免一个人改到一半把边界搅在一起：

1. 中心进程：登记、心跳、端口、状态页、健康检查。没有转发也能用状态页验收第 8、9 条。
2. 转发、换票、标记 cookie、切换凭据。用测试替身扮演节点 DSH。
3. 节点宿主插件：配置、上报、三条同源代理、配对路由搬家。
4. 删除第 11 节的文件和注册，修 `wiring` 与词典测试。
5. 侧栏 fork 与连接页。最后做，因为它依赖 1～3 的接口已经稳定。
6. 双机按第 12.3 节走一遍，再回头改文档里的未验证项。
