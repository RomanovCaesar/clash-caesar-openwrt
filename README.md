# Clash Caesar for OpenWrt

在 OpenWrt 路由器上运行 [Concord](https://github.com/mocchen/concord)（Rust 重写的 mihomo 兼容内核）的控制插件。插件本身只有 shell、awk、ucode 和 LuCI 前端（JS/CSS），不带二进制，所有架构共用一个包，压缩包总计约 180 KB（解压后约 470 KB），128 MB 闪存的路由器也能轻松装下。

| 包 | 内容 |
|---|---|
| `clash-caesar` | procd 服务、配置生成（`caesar.sh` + `yaml.awk`）、节点出口探测（`probe.uc`）、历史流量统计（`traffic.uc`）、nftables 透明代理（TPROXY / TUN / 混合）、dnsmasq 转发、订阅/模版/内核下载、内置 cn/ru/ir 模版 |
| `luci-app-clash-caesar` | Material Design 3 风格 LuCI 页面（浅色/深色切换、按钮波纹反馈）：概览、代理组（世界地图与国旗分组）、连接、规则、流量统计、订阅（含在线编辑）、外部资源、设置（含域名嗅探细项）、日志（实时流与系统日志），含简体中文翻译 |

## 要求

- OpenWrt 23.05 及以上（firewall4 / nftables、客户端渲染的 LuCI）。依赖：`firewall4 kmod-nft-tproxy ip-tiny ca-bundle uclient-fetch jsonfilter ucode ucode-mod-fs ucode-mod-uclient ucode-mod-uloop`。装了 `curl` 时会改用 curl 下载订阅，以便读取 `Subscription-Userinfo`（流量/到期）。TUN 和混合模式另需 `kmod-tun`（约 64 KB），不作为依赖；选了 TUN 但没装时，设置页会提示并可一键安装（apk / opkg 均可）。
- 内核：插件从 GitHub Release 下载 `concord-*-linux-<arm64|x86_64>-musl`，用同名 `.sha256` 校验后安装，默认仓库 `mocchen/concord`（设置 → 内核里可改）。路由器连不上 GitHub 时，可以在「设置 → 内核」上传内核文件，或填一个下载代理（需要 curl）。**目前只有 aarch64 和 x86_64 有 musl 版**，mipsel / armv7 路由器需要自己交叉编译后把路径填进「内核路径」。
- Geo 数据（GeoSite / GeoIP / ASN，来自 MetaCubeX/meta-rules-dat）：内核启动前由插件按配置所需补齐，先试 GitHub，失败依次换 jsDelivr 的 cdn、fastly、testingcf 节点；每次最多 120 秒，并用发布方的 `.sha256sum` 校验。默认每 7 天更新一次，设置 → 内核里可改间隔或手动更新。
- 空间：内核约 30–36 MB，Geo 数据约 13 MB。闪存小的机器把「内核路径」和「数据目录」放到 U 盘。

## 安装

从 [Releases](https://github.com/RomanovCaesar/clash-caesar-openwrt/releases) 下载对应格式的包，传到路由器的 `/tmp`：

```sh
# OpenWrt 25.12 及以上（apk）
apk update
apk add --allow-untrusted /tmp/clash-caesar-*.apk /tmp/luci-app-clash-caesar-*.apk /tmp/luci-i18n-clash-caesar-zh-cn-*.apk

# OpenWrt 23.05 / 24.10（ipk）
opkg update
opkg install /tmp/clash-caesar_*.ipk /tmp/luci-app-clash-caesar_*.ipk /tmp/luci-i18n-clash-caesar-zh-cn_*.ipk
```

中文翻译包可不装。包没有签名，所以 apk 需要 `--allow-untrusted`。

## 编译

把两个目录放进 OpenWrt SDK 的 `package/`（或作为 feed），然后：

```sh
make package/clash-caesar/compile package/luci-app-clash-caesar/compile V=s
```

也可以推一个 `v*` 标签（须与两个 Makefile 的 `PKG_VERSION` 一致），让 `.github/workflows/build.yml` 用 SDK 同时出 `.ipk`（24.10 SDK）和 `.apk`（25.12 SDK）并发布 Release；在 Actions 页手动运行则只编译、不发布。

## 使用

1. 设置 → 内核 → 安装内核。
2. 订阅 → 添加订阅（链接或上传 YAML）→ 保存并应用 → 更新 → 在「当前订阅」里选中。
3. 概览 → 启动。代理组页切换节点、测速；概览页切换规则/全局/直连。

## 工作方式

**配置生成**（`caesar.sh generate`，产物在 `/var/run/clash-caesar/config.yaml`，不写闪存）

订阅文件原样保存在 `/etc/clash-caesar/profiles/`。生成时 `yaml.awk` 按顶层键整块取舍，不需要 YAML 解析器：

1. 去掉插件接管的键：端口、`allow-lan`、`external-controller*`、`secret`、`mode`、`log-level`、`ipv6`、`dns`、`tun`、`profile`、`routing-mark`、`interface-name` 等（完整列表见 `caesar.sh` 的 `MANAGED`）。
2. 套模版（与桌面版、m-ui 同一套规则）：和桌面版一样，模版功能默认关闭，订阅按原样运行；在「订阅」页打开「启用订阅模版」后，没单独指定模版的订阅用「全局模版」（默认是内置模版，地区 cn/ru/ir 可选），单个订阅也可以另选模版或设为不使用；删掉的模版按「跟随全局」处理，删掉的全局模版回落到内置模版。套模版时默认只替换 `proxy-groups`、`rules`、`rule-providers`、`sub-rules`；开了「模版覆盖其它设置」则只从订阅取 `proxies`、`proxy-providers`。模版里的 `include-all-proxies` 改成 `include-all`。内置模版由 `tools/gen-templates.cjs` 从桌面版源码生成，改内置模版后重新生成。
3. 追加插件生成的段：端口、控制接口（`0.0.0.0:9090` + 随机密钥 + CORS）、`routing-mark`、`find-process-mode: off`、`store-selected`/`store-fake-ip`、DNS（fake-ip 或 redir-host）、可选嗅探，以及出口探测开启时的 4 条隐藏探测分组与本机 `127.0.0.1` 混合监听端口。

**节点出口探测与世界地图**（与桌面版一致，可在「设置 → 位置与隐私」关闭）

- 生成内核配置时追加 4 个隐藏分组 `__caesar_probe_0..3`（`include-all: true`、`hidden: true`）和 4 个只监听 `127.0.0.1` 的 `mixed` 入站，入站通过 `proxy` 绑定到对应探测分组。
- 内核启动或热重载后，`probe.uc` 通过 `ucode`（`uclient` + `uloop`）并发切分组并经对应探测端口访问 `ipinfo.io/json` 查询节点出口 IP、国家与 ASN（中国大陆出口再用 `myip.ipip.net` 细分到省份），不会改动用户当前选中的节点；结果缓存 24 小时（`/etc/clash-caesar/node-geo.json`，探测过程中的实时进度写在 `/var/run/clash-caesar/node-geo.json`，避免频繁写闪存）。
- 代理组页与桌面版一致：左侧分组卡片支持搜索、定位当前节点、整组测速、按出口国家折叠与国旗显示、排序与简洁/详细模式；右侧为可缩放平移的节点世界地图（`world.json` 已按 Natural Earth 投影预计算，路由器端无需 `d3`），可用「3D」按钮切换成能拖动旋转、滚轮缩放的三维地球（默认二维），分隔条可拖动，出口 IP 默认隐藏后两段。可在设置中配置切换节点自动断开连接、自定义测速 URL 与超时时间。

**实时连接、规则、外部资源、历史流量统计与实时日志**

- **连接**：实时查看活跃与已关闭连接，支持搜索、按时间/速率/流量/主机排序、暂停刷新、单条或全部断开以及连接详情弹窗。
- **规则**：查看当前生效的分流规则、命中次数与命中率，支持搜索和实时启用/停用单条规则（`PATCH /rules/disable`）。
- **外部资源**：查看并单个/批量更新 `proxy-providers`、`rule-providers` 以及 Geo 数据。
- **流量统计**：后台 `traffic.uc` 每 5 秒统计连接增量并按小时（24h）和按天（7d / 30d）汇总，实时结果写入 tmpfs（`/var/run/clash-caesar/traffic.json`），每 15 分钟及退出时才持久化到闪存（`/etc/clash-caesar/traffic.json`）；前端使用纯 SVG 绘制上传/下载趋势图，并提供按域名、代理节点、规则与局域网设备的今日/累计排行。
- **日志**：支持内核 WebSocket 实时日志流与系统 `logread` 切换，提供级别过滤、关键字搜索、暂停、清空与复制。
- **订阅编辑与域名嗅探**：已下载的订阅可直接在网页内编辑 YAML 并热重载（保留流量/到期信息）；设置页提供完整的 `sniffer` 域名嗅探配置（HTTP/TLS/QUIC 端口、强制/跳过域名、跳过源/目标地址等）。

**自定义模版**（与桌面版、m-ui 相同）：可以从网址导入、从文件导入、从已下载的订阅生成。导入时清理：去掉 `proxies`、`proxy-providers` 和所有注释；原来列了节点或从节点集合取节点的分组标记为 `include-all-proxies`；直接指向节点的规则改指向第一个放节点的分组，并显示清理统计。导入后可以查看、编辑（只校验不清理）、重命名、设为全局模版、删除；内置模版可以查看。比桌面版多一项：从网址导入的模版记住网址，可以点「更新」重新下载（同样清理）。

路由器上没有 YAML 解析器，清理和校验在浏览器里做：LuCI 按需加载 `js-yaml`（`clash-caesar/js-yaml.lib`，命名成 `.lib` 是为了不被 SDK 的 jsmin 再压缩一遍），逻辑在 `tools/clash_caesar_template.js`，从桌面版 `subTemplate.ts` 移植；路由器只负责下载原文（`caesar.sh fetch_template`）和保存浏览器传回的结果（`save_template`，会再检查不含节点）。

订阅、模版更新和不涉及进程/端口/防火墙的设置改动，都对内核发 SIGHUP 热重载（Concord 重载失败会保留旧配置），局域网连接不断；改端口、透明代理、DNS 模式等才重启服务。

**透明代理**（Concord 不处理 `iptables`/`auto-redirect`，由插件负责）

- 独立的 `table inet clash_caesar`，不碰 fw4 的表：LAN 接口进来的 TCP/UDP（排除私有/保留地址、发往路由器本机的、回包方向、绕过名单）`tproxy` 到 7894 并打 `0x162` 标记，`ip rule fwmark 0x162 → table 162 → local default dev lo`。内核自己的出站带 `routing-mark 0x163`，不会回环。
- 透明代理方式（设置 → 透明代理 → 方式）：
  - **TPROXY**（默认）：如上，最省 CPU。
  - **TUN**：Concord 建一块虚拟网卡 `caesar-tun`（地址取 fake-ip 网段的头一个 /30，即 `198.18.0.1/30`），内核的 `auto-route` 关闭，由插件路由：上面同一套筛选规则改为打 `0x164` 标记，`ip rule fwmark 0x164 → table 164 → default dev caesar-tun`。绕过名单、代理路由器自身、fake-ip 这些设置在 TUN 下照常生效；内核出站仍靠 `routing-mark 0x163` 避免回环。TUN 的 `dns-hijack` 留空，DNS 仍由 dnsmasq 交给内核。
  - **混合**：TCP 走 TPROXY，UDP 走 TUN（关掉「代理 UDP」时等同 TPROXY）。
  - fw4 默认丢弃转发到不属于任何区域的网卡，所以包里带一个 fw4 自动加载的 `/usr/share/nftables.d/chain-pre/forward/30-clash-caesar.nft`，只放行进出 `caesar-tun` 的转发；网卡只在 TUN/混合模式运行时存在。装完插件后 fw4 还没重载过时，插件启动时会把这两条规则临时插进 fw4。
- `tproxy` 写在打标记之前：内核没监听时这条规则不生效，连接按原路由直连，不会被吞掉。但 dnsmasq 仍转发给内核，所以内核挂掉时 DNS 会失败，停止服务即恢复。
- 路由器自身：默认只把发往 fake-ip 网段的连接送进内核（路由器也经 dnsmasq 拿到 fake-ip）；勾选「代理路由器自身」后全部代理。
- DNS：在 dnsmasq 的 conf-dir 放一个 `no-resolv` + `server=127.0.0.1#7874`，停止时删除，不改 `/etc/config/dhcp`。可选把局域网发往其它 DNS 的查询重定向回 dnsmasq。
- 防火墙和 dnsmasq 在内核端口真正监听后才接上，下载 Geo 数据期间局域网保持直连。Geo 数据补不齐时内核不启动（procd 重试，之后任一接口 ifup 时再启动），不会带着空配置运行。

## 已知限制

- 内核控制接口是 HTTP。用 HTTPS 打开 LuCI 时浏览器会拦截，概览的实时流量和代理组页不可用，请用 HTTP 访问 LuCI。
- 路由器端 `ucode` 探测节点出口位置时走明文 HTTP（请求 `http://ipinfo.io/json` 和 `http://myip.ipip.net/`），与桌面版经 CONNECT 隧道走 HTTPS 不同。可在「设置 → 位置与隐私」关闭自动查询。
- Concord 不提供 `external-ui`，想用 zashboard / metacubexd 需要自己托管页面，后端填 `http://路由器:9090` 和密钥。
- 后端脚本的错误提示是英文。
- 订阅必须是 Clash YAML；分享链接列表、base64 订阅不支持（订阅请求的 UA 是 `clash.caesar/v<版本> (clash.meta)`，机场一般会返回 Clash 格式）。

## 许可

GPL-3.0-or-later。内置模版规则与 Clash Caesar 桌面版、m-ui 一致。

第三方资源与库：
- [js-yaml](https://github.com/nodeca/js-yaml) 4.3.2 — MIT 许可。
- 国旗图集 `flags.png` 由 [flag-icons](https://github.com/lipis/flag-icons)（Copyright (c) 2013 Panayiotis Lipiridis）渲染生成 — MIT 许可。
- 世界地图轮廓 `world.json` 由 [world-atlas](https://github.com/topojson/world-atlas)（ISC 许可，数据源 Natural Earth 公有领域）预投影生成。
