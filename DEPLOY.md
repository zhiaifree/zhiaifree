# 云服务器 Docker 部署（HTTPS + 证书自动续期）

## 方案说明

```
GitHub push
   └─> GitHub Actions（三个 job，部署与镜像构建并行）
         ├─ build       ：抓油价 → pnpm 构建 dist/ → 打包 site.tar.gz
         ├─ deploy      ：上传 site.tar.gz → 服务器 → 换进正在跑的 nginx 容器 → 公网校验
         └─ build-image ：构建 Docker 镜像 → 推送到 GHCR（备用，不阻塞部署）
用户 ──HTTPS──> Caddy（80/443，全服务器唯一入口）
                 ├─ zhiaifree.cn        → nginx（Astro 静态站点，容器 web）
                 ├─ elong.zhiaifree.cn  → 宿主机进程 13000（项目 1）
                 ├─ baby.zhiaifree.cn   → 宿主机进程 13001（项目 2）
                 ├─ family.zhiaifree.cn → 宿主机进程 13002（项目 3）
                 ├─ genshin.zhiaifree.cn → 宿主机进程 13003（项目 4）
                 ├─ tool.zhiaifree.cn    → 宿主机进程 13004（项目 5）
                 └─ lunch.zhiaifree.cn   → 静态页（public/lunch/，不占端口）
```

在原有 nginx 容器前面加了一个 **Caddy** 反向代理容器，由它负责 HTTPS：

- **证书自动申请**：首次启动时自动向 Let's Encrypt 申请免费证书（ACME HTTP-01 验证）
- **证书自动续期**：Caddy 在证书过期前（约剩余 30 天时）**进程内自动续期**，无需 cron、无需任何手动操作
- **HTTP 自动跳转 HTTPS**
- 证书保存在 `caddy_data` 数据卷中，容器重启/重建后不会重复申请

**站点更新走「换静态文件」而不是「换镜像」**：CI 把构建好的 `dist/` 打包传到服务器，直接替换掉运行中 nginx 容器的 `/usr/share/nginx/html` 目录。好处是**不拉镜像、不重建容器、没有停机**，几十秒就能完成（原因见下方「部署方式变更」）。

部署架构与配置文件：

| 文件 | 作用 |
|------|------|
| `Dockerfile` | 构建 Astro 静态站点镜像（nginx），未改动 |
| `docker-compose.yml` | 编排 web（站点）+ caddy（HTTPS 网关）；服务器通过 `WEB_IMAGE` / `CADDY_IMAGE` 变量使用 GHCR 预构建镜像 |
| `Caddyfile` | Caddy 配置（域名、反向代理、压缩、安全头） |
| `.github/workflows/deploy.yml` | push 到 main 自动部署（构建静态文件 → 上传服务器 → 换进 nginx 容器 → 公网校验），同时并行构建镜像推到 GHCR |
| `.env.example` | 域名配置模板 |

> **为什么 Caddy 镜像要走 GHCR 转存**：国内云服务器直连 Docker Hub 拉取镜像经常超时/极慢（曾导致一次部署假成功——容器没起来但 CI 显示绿色）。因此 CI 每次构建时会把 `caddy:2-alpine` 转存为 `ghcr.io/<仓库>:caddy-2-alpine`，服务器全部镜像统一从 GHCR 拉取。部署脚本使用显式错误检查和健康检查（Caddy 必须在 80 端口响应，否则 CI 直接报红并输出容器日志）。

### 部署方式变更：镜像拉取 → 直接换静态文件

原先部署是「CI 推镜像 → 服务器 `docker compose pull && up -d`」。实际跑下来这条链路在国内服务器上**又慢又不稳**：拉一次镜像要 13～14 分钟，2026-10-31 那次拉了 13 分钟后直接失败，站点停在旧版本。

静态站其实不需要每次都换镜像——**页面内容全在 `dist/` 里**，所以改成：

1. CI 在 runner 上 `pnpm install && astro build`，把 `dist/` 打包成 `site.tar.gz`（约 1.1 MB）
2. 上传到服务器 `~/blog`，解包后用 tar 管道传进运行中的 `web` 容器的 `/tmp/newhtml`
3. 容器内 `mv` 原子替换 `/usr/share/nginx/html`，旧目录留作回滚，md5 不一致就自动回滚
4. 最后走公网域名校验首页确实是新版本、`/oil-price.json` 可访问

| 对比项 | 旧（拉镜像） | 新（换静态文件） |
|--------|-------------|-----------------|
| 耗时 | 13～14 分钟，且可能失败 | 约 1 分钟 |
| 是否重建容器 | 是（会中断） | 否，零停机 |
| 依赖镜像仓库 | 是（国内拉 GHCR 不稳） | 否 |
| 镜像内容 | 随每次部署更新 | 仍会推到 GHCR，但服务器不主动拉 |

> 镜像构建保留在 `build-image` job 里并继续推送到 GHCR，与部署并行。**它失败不会影响站点更新**。
> 唯一需要注意：服务器上的 `web` 容器跑的仍是当初那个镜像，站点内容来自容器里被替换过的 `/usr/share/nginx/html`（容器可写层，重启服务器不会丢）。如果你在服务器上手动执行 `docker compose pull && docker compose up -d`，容器会被重建、站点会回到镜像里的内容——那就再 push 一次代码让 CI 重新覆盖即可。

> 注意：`.env` 在 `.gitignore` 中不会被推送。**服务器上的 `.env` 由部署脚本每次自动生成**（域名来自 GitHub Secrets 中的 `DOMAIN`），本地 `.env` 只用于本地测试。

## 一次性配置（首次部署前）

### 1. 服务器准备

- 服务器已安装 **Docker 和 Docker Compose 插件**（`docker compose version` 能正常输出）
- 云服务器安全组放行 **80/TCP、443/TCP**（443/UDP 可选，用于 HTTP/3），80 端口是证书验证必需的
- 服务器能正常拉取 `ghcr.io` 镜像（现有部署流程已在用，无需额外配置）

### 2. 域名解析

需要一个域名（Let's Encrypt 不支持给裸 IP 签发受信任证书），添加 **A 记录**指向云服务器公网 IP，`ping 你的域名` 能返回服务器 IP 即可。

> 服务器在中国大陆则域名需 ICP 备案；境外（含香港）不需要。

### 3. GitHub Secrets

到仓库 **Settings → Secrets and variables → Actions** 添加：

| Secret | 值 |
|--------|-----|
| `DOMAIN` | 你的域名，如 `blog.example.com`（`SSH_HOST` 等已有 Secret 保持不变） |

## 自动部署（日常使用）

配置完成后，日常部署就是正常推代码：

```bash
git add . && git commit -m "..." && git push
```

GitHub Actions 会自动完成：抓一次油价 → 构建 `dist/` → 打包上传到服务器 `~/blog` → 换进运行中的 nginx 容器 → 走公网域名校验新版本已上线。同时并行构建 Docker 镜像推送到 GHCR。

首次部署后查看证书申请情况：

```bash
# 在服务器上
cd ~/blog && docker compose logs -f caddy
# 看到 certificate obtained successfully 即成功
```

之后浏览器访问 `https://你的域名`，HTTP 自动 301 跳转 HTTPS。

> 部署失败时先看 GitHub Actions 的日志，脚本里的报错信息会指明缺什么（如未设置 DOMAIN Secret、服务器未装 compose 插件等）。

## 首页「今日油价」卡片

首页 `Now` 卡片已改为「今日油价」，展示 92# / 95# / 98# 的当日油价，以及本轮**预计调整幅度、调价后价格与调价时间**。

### 数据链路

```
scripts/fetch-oil-price.mjs ──抓上游──> public/oil-price.json ──> 构建进 dist
                                                              └─> 浏览器同源读取 /oil-price.json
```

浏览器只读同源的 `/oil-price.json`，不消耗上游接口额度，也没有跨域问题。

**只有一条路径会调上游接口**：

| 触发方式 | 做什么 | 频率 |
|----------|--------|------|
| `.github/workflows/refresh-oil-price.yml` | 只抓数据 → 上传服务器 → `docker compose cp` 进正在跑的容器。**不重建镜像、不重启站点、没有停机** | 每天 3 次（北京时间 00:07 / 12:07 / 20:07，实际会被 GitHub 调度器推迟，见下） |

`deploy.yml`（每次 push 触发）**不抓上游**，只把站点上正在用的那份 `oil-price.json` 当基准打进静态文件。上游额度按天计（匿名每个接口 5 次/天），而 push 是高频动作，每次都去抓会很快撞上限 —— 额度耗光的表现正是「数据不更新」，很难一眼看出。

> 卡片在浏览器里每 30 分钟会重新拉一次 `/oil-price.json`，所以热替换数据文件后**不需要重新构建站点**，用户马上就能看到新价格。构建期写进 HTML 的那份只是无 JS 环境（爬虫、禁用脚本）的兜底，会比数据文件慢一次 push。

> **GitHub 的定时任务不保证准点**：实测 cron 分别在 **03:54 / 04:27 / 07:27**（北京时间）才启动，这是 GitHub Actions 调度器的排队行为，不是脚本问题。调价通常在 24 时生效，所以一天跑三次（覆盖 00:07 / 12:07 / 20:07）能在当天白天把新价格拿到手；想更实时可以继续加，但要留意上游额度。

- 上游接口挂掉时脚本**保留已有数据**并以 0 退出，不会让构建失败；价格接口挂了但预测接口还活着时，只刷新预测
- 抓取脚本带节流：`public/oil-price.json` 里的 `fetchedAt` 距今不足 `OIL_PRICE_MIN_REFRESH_MINUTES`（默认 **360 分钟**）就跳过
- 定时刷新会先 `curl` 站点上正在用的那份数据当基准，接口额度有限，别浪费
- **定时刷新任务用 `OIL_PRICE_STRICT=1`**：抓不到上游就以退出码 1 失败、任务变红，而不是悄悄沿用旧数据

### 定时刷新曾经静默失效（2026-11-03 修复）

11 月 1～3 日的定时任务**连续三次显示绿色，但线上数据一直停在 10/31**（官方累计 90 元/吨，实际已变成 160）。原因是 `appleboy/scp-action` 会保留源目录层级：

```
source: "public/oil-price.json" + target: "~/blog"
  → 文件落到 ~/blog/public/oil-price.json
  → 复制步骤去找 ~/blog/oil-price.json，找不到 → docker compose cp 失败
  → 但那一步只 echo 不 exit 1，且带 continue-on-error → 整条链路全绿
```

修复了三处：

1. scp 步骤加 `strip_components: 1`，文件直接落到 `~/blog/oil-price.json`
2. 复制步骤去掉 `continue-on-error`，失败时 `exit 1`；复制后还会比对容器内外文件的 `fetchedAt`，不一致就重试
3. 抓取步骤加 `OIL_PRICE_STRICT=1`，上游不可用时任务变红

> 教训：**「任务绿灯」不等于「数据更新了」**。凡是「静默兜底」的步骤，都要留一个能让它变红的开关，否则出问题只能靠人肉发现。

### 调价后「当前油价」停在旧价（2026-11-13 修复）

11 月 12 日 24 时江苏调价，92# 由 8.85 降到 **8.34**（江苏省发改委 2026 年第 20 号公告）。但 11 月 13 日 06:13 抓到的数据里，92# 仍是 **8.85**，页面上显示的一直是调价前的价格。

原因不在本站脚本，而在**上游价格接口有缓存层**：

```
11-13 06:13 抓到的那份：
  prices: 92# 8.85        ← 调价前的旧价
  next_adjustment: "下次油价11月12日24时调整"   ← 调价时刻已过，价格却还是旧的
  update_date: null       ← 缓存快照的特征字段
而同一时刻直连上游拿到的是：
  prices: 92# 8.34        ← 正确的调价后价格
  next_adjustment: "下次油价11月26日24时调整"
```

上游在调价生效后要过一段时间才把缓存切到新一轮，而旧脚本**无法分辨**这份数据是「调价前的旧快照」还是「当前价格」，照单全收写进了 `oil-price.json`。于是当天抓到的就是旧价，第二天抓到的可能又是旧价。

修法是**识别陈旧快照，并拒绝用旧价覆盖已有数据**：

1. `scripts/fetch-oil-price.mjs` 新增 `isStaleSnapshot()`：调价时刻已过、或价格接口自报的调价日比预测接口更早 → 判定为陈旧
2. 命中陈旧时**不覆盖已有的当前油价**，只刷新预测部分；本地也没有有效数据时保持原样
3. `src/lib/oilPrice.ts` 同步加 `isStalePrice()`，把 `stale` 标记透出到卡片
4. 卡片在陈旧状态下**明确显示「调价后新价待更新」**，并停用「涨跌 / 调价后价格」两列 —— 拿调价前的价去推算调价后的价是没有意义的
5. 调价后 48 小时内属于「等上游刷新」窗口，节流间隔从 360 分钟收紧到 60 分钟，拿到新价尽快写回

> 判断陈旧不依赖 `update_date`：上游缓存快照里这个字段是 `null`，正常的响应也可能没有它。真正稳定的信号是 `next_adjustment` 里的调价时刻与当前时间的先后关系。

### 相关环境变量

| 变量 | 作用 | 默认 |
|------|------|------|
| `OIL_PRICE_PROVINCE` | 展示哪个省的油价（临时覆盖用） | 读 `src/lib/constants.ts` 的 `OIL_PRICE.province`，即「江苏」 |
| `OIL_PRICE_MIN_REFRESH_MINUTES` | 最短刷新间隔（分钟），数据没这么旧就不重新抓 | `360` |
| `OIL_PRICE_ADJUST_WAIT_MINUTES` | 调价后等上游刷新的窗口期内用的更短间隔（分钟） | `60` |
| `OIL_PRICE_FORCE` | 设为 `1` 忽略上面的间隔，强制抓一次 | 无 |
| `OIL_PRICE_STRICT` | 设为 `1` 时，抓不到上游就以退出码 1 失败（定时刷新任务用） | 无 |
| `APIZERO_KEY` | apizero 的 API Key。**不配也能跑**（见下方说明），配了只是更稳 | 无 |
| `APIHZ_ID` / `APIHZ_KEY` | 接口盒的公共 ID / KEY，主接口不可用时的备用价格源 | 无 |

> **不配 Key 也能用**：上游匿名额度是每个接口每天 5 次，抓一轮用 2 个请求。当前配置每天跑 3 次定时任务，加上节流后实际每天只用 2～3 次，**够用**。
> 节流阈值设成 360 分钟是有意为之：这样**即使把 cron 改成很频繁，一天最多也只抓 4 次**，不会因为触发太勤把匿名额度耗光（额度耗光的表现正是「数据不更新」，很难一眼看出）。push 完全不调上游，所以往仓库里推多少次都不会多耗一次额度。
> 唯一的小风险是 CI 的 IP 是共享的，匿名额度可能被别的任务先花掉 —— 抓不到时**定时刷新任务会变红**（`OIL_PRICE_STRICT=1`），不会静默停在旧数据；介意的话再去 `apizero.cn/account/keys` 注册个免费 Key（登录后 20 次/天），填到 GitHub Secrets 的 `APIZERO_KEY` 即可。
>
> **改省份只需改一处**：`src/lib/constants.ts` 里的 `OIL_PRICE.province`，抓取脚本会自动读取。
>
> 省份是省一级的零售限价，同省各城市一致；江苏等省份的 98# 在部分数据源里记作「爱跑 98」，脚本已做兼容。

### 手动刷新数据

```bash
pnpm oil        # 重新抓一次并写入 public/oil-price.json
pnpm build:oil  # 先抓一次再构建（本地预览用；CI 和 Docker 都只做纯构建）
```

## 首页「Time zone」卡片背面的日语单词

卡片可以点击翻转，背面显示六个随机日语单词（汉字 + 假名 + 罗马字 + 中文释义 + 等级），**每次翻到背面就重抽一组**。

### 词库

`src/lib/japaneseWords.ts` 是构建期生成的静态数据，共 **4899 条**，覆盖 JLPT **N5～N2** 全量：

| 等级 | 条数 |
|------|------|
| N5 | 705 |
| N4 | 643 |
| N3 | 1695 |
| N2 | 1856 |
| **合计** | **4899** |

- 词表：Jonathan Waller 的 JLPT 词表，Yomitan / Anki 生态通用标准
- 中文释义：jmdict-cn（JMdict 中文化版本）
- 罗马字：由假名按 Hepburn 规则转写

**为什么是 N5～N2 全量而不是只有 N2**：社区对「N2 词汇量」有两种口径——N2 **新增词**约 1750～2045 条，
但通过 N2 需要的**累计**词汇约 6000 条（含 N5～N3 基础层）。从零备考的话基础层同样要背，
所以四级全收，每条带 `level` 字段标明难度，卡片上标在词条右上角。

去重按「词|读音」而不是只按词：`開く`（あく/ひらく）、`今日`（きょう/こんにち）这类同形不同读音的词全部保留——
读音辨析本身就是 N2 的考点。

**不接外部接口**：词库放在本地，前端每次翻面只是从本地数组里随机抽 6 个，没有额度和可用性风险。

数据源与许可见 [CREDITS.md](./CREDITS.md)，这些数据都是 CC BY-SA 4.0。

### 重新生成词库

```bash
node scripts/build-n2-words.mjs <数据目录>
```

脚本需要这几个输入（脚本开头有说明）：Waller 的四级词表、jmdict-cn 的分等级 JSON、补充用的日中词典。
生成后请抽样核对中文释义。

### 卡片高度不够时怎么处理的

卡片高度跟着视口走，矮屏笔记本上只有几十像素高，六个词按 16px 排会挤出去。所以：

- `TimeZoneCard.astro` 里按舞台实际高度打 `data-density`（`lg` / `md` / `sm`），CSS 据此降一档字号
- 释义过长时按义项截断（`build-n2-words.mjs` 里的 `MEANING_MAX_CHARS`），第一义项始终完整保留
- 等级标记绝对定位在词条右上角，不占横向宽度——放行内会把单词挤到折行，
  窄列（768 宽时每列才 92px）一折行整列就多高一截，最后一行会被顶出卡片
- 万一还是放不下，背面可以滚动；拖动滚动不会误触发翻面（翻面只在位移小于 6px 的点击上生效）

> **词库从 1856 扩到 4899 后溢出概率上升**：N5/N4 里有不少长词和敬语（如「お出でになる」「行ってまいります」），
> 在窄列里会折行。当前各断点实测：375/768/1280×720/1440/1920 都不溢出，
> 1024×700 有 3/40 次溢出约 17px（该档舞台只有 73px，太极限），背面可滚动兜底。

## 多项目共用 HTTPS 网关（Node.js 等新项目接入）

Caddy 是全服务器唯一监听 80/443 的进程，所有项目共用它做 HTTPS。每个二级域名各自一张证书，Let's Encrypt 自动申请、自动续期：

- `https://zhiaifree.cn` → 博客（web 容器）
- `https://elong.zhiaifree.cn` → Node 项目 1（宿主机进程，内部监听 13000）
- `https://baby.zhiaifree.cn` → Node 项目 2（宿主机进程，内部监听 13001）
- `https://family.zhiaifree.cn` → Node 项目 3（宿主机进程，内部监听 13002）
- `https://genshin.zhiaifree.cn` → Node 项目 4（宿主机进程，内部监听 13003）
- `https://tool.zhiaifree.cn` → Node 项目 5（宿主机进程，内部监听 13004）
- `https://lunch.zhiaifree.cn` → 静态页（仓库里的 `public/lunch/index.html`，随站点一起部署，不占端口）

> 早先是「同域名不同端口」（`zhiaifree.cn:3000/3001/3002`），现已改成二级域名：端口形式的入口不再监听 3000/3001/3002，也不用再单独放行这些端口。

当前方案：Node 项目用**服务器的 Node 环境直接运行**（pm2/systemd/node 均可），不跑容器。Caddy 容器通过 `host.docker.internal`（compose 里已配 `host-gateway`）访问宿主机进程。

### 接入步骤（以项目 1 为例）

1. **监听端口必须是 13000**（项目 2 用 13001，项目 3 用 13002，项目 4 用 13003，项目 5 用 13004），且绑定 `0.0.0.0`：

   ```js
   app.listen(13000, "0.0.0.0");  // Express 示例
   ```

   - **不能监听 80/443**：已被 Caddy 占用，会 `EADDRINUSE` 启动失败
   - **不能只绑 127.0.0.1**：Caddy 容器经网桥访问宿主机，绑 127.0.0.1 会 502
   - 13000～13004 不在安全组放行之列，外部无法直连，只能走 Caddy 的 HTTPS，所以绑 0.0.0.0 是安全的
2. 启动进程（推荐 pm2，崩溃自动重启 + 开机自启）：

   ```bash
   pm2 start app.js --name project1   # 内部监听 13000
   pm2 save && pm2 startup            # 持久化 + 开机自启
   ```
3. DNS 加一条 A 记录：`elong` → 服务器公网 IP（`baby`、`family`、`genshin`、`tool` 同理）。**证书签发依赖 DNS**：没解析到本机，Let's Encrypt 会签发失败，二级域名直接访问不通。

### 新增一个二级域名要改哪些地方

以新增 `grandpa.zhiaifree.cn` 为例，改两处：

| 位置 | 改动 |
|------|------|
| `Caddyfile` | 加一段 `grandpa.{$DOMAIN} { reverse_proxy host.docker.internal:13005 }` |
| DNS | 加 A 记录 `grandpa` → 服务器公网 IP |

> 域名写成 `xxx.{$DOMAIN}` 而不是写死完整域名：换域名时只要改 GitHub Secrets 里的 `DOMAIN`，所有二级域名会跟着一起换。
>
> `docker-compose.yml` 不用动 —— 对外只有 80/443，所有二级域名共用。
>
> `deploy.yml` 里的二级域名探测列表（`for SUB in ...`）也要加上新的域名，否则部署时不会校验它是否真的通了。

### 注意事项

- **不要**让任何进程/容器监听宿主机的 80/443（会与 Caddy 冲突导致启动失败）
- 项目未启动时，对应二级域名访问返回 502，属正常现象
- 若以后某项目改为 Docker 容器运行：容器加入 `shared-apps` 网络（已创建），并把 Caddyfile 对应行改成 `reverse_proxy 容器名:端口` 后推送
- Node 进程代码无需任何 HTTPS/证书逻辑，保持纯 HTTP
- **安全组**：现在只需要放行 80/443（证书验证 + 访问）。原来为 3000/3001/3002 开的规则可以删掉了，安全组是独立的一层，服务器本机 `iptables` 是全放行的（`INPUT ACCEPT`），但云厂商安全组在更外层
- **改了 Caddyfile 也必须重建容器才生效**：`Caddyfile` 是只读挂载，compose 只比对「生成的 compose 配置」、**不看挂载文件的内容**，所以只改 Caddyfile 而不改 compose 时，普通 `docker compose up -d caddy` 会认为「配置没变」而跳过重建，新配置永远不生效（表现为新二级域名探测 000、部署变红）。部署脚本因此统一用 `docker compose up -d --no-deps --force-recreate caddy`，并且**只在 `Caddyfile` / `docker-compose.yml` 的哈希变化时**才重建，日常发版不会碰网关。重建只影响 Caddy 容器，博客的 web 容器不受影响；证书存在 `caddy_data` 数据卷里，重建容器不会丢证书
- **改完记得推送**：`Caddyfile` 和 `docker-compose.yml` 是由 CI 的部署流程同步到服务器的，服务器上的网关配置以仓库为准。部署脚本会比对这两个文件的哈希，**变了才会校验语法并重建 caddy 容器**，没变则完全不碰网关（所以日常发版不会重启网关）。语法校验用的是一次性容器，写错的 `Caddyfile` 不会被带上线
- **网关配置什么时候会同步**：每次 push 都会走一遍部署流程，但只有 `Caddyfile` / `docker-compose.yml` 的哈希变化时才会重建 caddy。服务器上 `~/blog/.gateway-hash` 记录着当前生效配置的哈希

## 证书自动续期说明

- Caddy 使用 ACME 协议，证书剩余约 **30 天** 时自动续期，全程无感，**不需要任何手动操作或定时任务**。
- 续期依赖 80/443 端口持续可达，保持安全组放行即可。
- 证书存储在 `caddy_data` 数据卷中，**不要删除该卷**，否则会重新申请证书（Let's Encrypt 有每周 5 次同名证书的限流，频繁重置可能触发限流被暂时封禁）。
- 每次代码部署会替换 web 容器里的站点文件但**不会**动证书数据卷，续期不受部署影响。

## 手动部署（备用）

不想走 GitHub Actions 时，**推荐用仓库里的脚本**（它会直接从 `deploy.yml` 里抽取部署脚本，和 CI 跑的是同一份）：

```bash
pnpm deploy          # 用当前 dist/ 直接推上服务器
pnpm deploy:build    # 先本地构建再推
```

可覆盖的环境变量：`SSH_HOST` / `SSH_USER` / `SSH_KEY` / `DOMAIN`。

纯手工的话，在服务器上执行：

**方式一：换静态文件**（和 CI 一致，推荐）

```bash
# 先在本地构建并打包
pnpm install --frozen-lockfile && pnpm exec astro build
tar czf site.tar.gz -C dist .

# 传到服务器后执行
cd ~/blog
echo "DOMAIN=你的域名" > .env
rm -rf newhtml && mkdir -p newhtml
cd newhtml && tar xzf ../site.tar.gz && cd ..
docker compose exec -T web sh -c 'rm -rf /tmp/newhtml && mkdir -p /tmp/newhtml'
tar cf - -C newhtml . | docker compose exec -T web sh -c 'cd /tmp/newhtml && tar xf -'
docker compose exec -T web sh -c 'chmod -R a+rX /tmp/newhtml'
docker compose exec -T web sh -c 'rm -rf /usr/share/nginx/html.old && mv /usr/share/nginx/html /usr/share/nginx/html.old && mv /tmp/newhtml /usr/share/nginx/html'
docker compose exec -T web sh -c 'rm -rf /usr/share/nginx/html.old'
```

**方式二：整体重建容器**（会用镜像里的内容覆盖站点，国内拉镜像很慢）

```bash
# docker-compose.yml 和 Caddyfile 可从仓库复制到 ~/blog
cd ~/blog
echo "DOMAIN=你的域名" > .env
export WEB_IMAGE=ghcr.io/zhiaifree/zhiaifree:latest
export CADDY_IMAGE=ghcr.io/zhiaifree/zhiaifree:caddy-2-alpine
docker compose pull
docker compose up -d --remove-orphans
```

## 常用命令（服务器上 `~/blog` 目录）

```bash
docker compose logs -f caddy   # 查看 Caddy 日志（证书申请/续期都会记录在这里）
docker compose ps              # 查看服务状态
docker compose down            # 停止（数据卷保留）
export WEB_IMAGE=ghcr.io/zhiaifree/zhiaifree:latest
export CADDY_IMAGE=ghcr.io/zhiaifree/zhiaifree:caddy-2-alpine
docker compose pull && docker compose up -d   # 手动更新站点

# 更换域名：改 GitHub Secrets 里的 DOMAIN 后重新部署，
# 或直接改服务器上的 .env 后执行 docker compose up -d caddy
```

## 本地测试（可选）

本地 `docker compose` 不设 `WEB_IMAGE` 时会自动构建镜像：

```bash
cp .env.example .env   # 本地测试可填 DOMAIN=localhost
docker compose up -d --build
```

`DOMAIN=localhost` 时 Caddy 用内部自签证书，浏览器会有警告，仅用于测试，不能对外服务。

## 已知注意事项

- `astro.config.mjs` 中 `site: "https://zhiaifree.github.io"` 用于生成 sitemap、RSS 和规范链接。如果你打算长期用自己的域名对外服务，建议把它改成你的正式域名（会影响 SEO 元数据，不影响页面正常访问）。目前该配置同时服务 GitHub Pages 部署，改前请确认不再依赖 GitHub Pages 的地址。
- 如果 GHCR 镜像包是私有的，服务器需要先 `docker login ghcr.io`（用有 read:packages 权限的 PAT）。
