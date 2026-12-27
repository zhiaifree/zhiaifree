#!/usr/bin/env node
/**
 * 抓取今日油价（92# / 95# / 98#）→ public/oil-price.json
 *
 * - 构建前自动执行（见 package.json 的 build 脚本），也可手动 `pnpm oil` 刷新
 * - 上游接口不可用时保留原有文件，退出码 0，不影响构建
 *
 * 数据结构：
 *   {
 *     "province": "江苏",        // 默认省，访客不在国内 / 查不到归属地时显示它
 *     "fetchedAt": 1730000000000,
 *     "provinces": {              // 全国各省的当前价，按需轮转刷新
 *       "江苏": { "update_date": "...", "prices": [...], "fetchedAt": ... },
 *       "广东": { ... }
 *     },
 *     "forecast": { ... }         // 全国口径的调价预测（各省通用）
 *   }
 *
 * 环境变量（可写进 .env，CI 里用 Secrets）：
 *   OIL_PRICE_PROVINCE  默认省份 / 直辖市。默认读 src/lib/constants.ts 的 OIL_PRICE.province
 *   APIZERO_KEY          apizero 的 API Key（匿名额度只有 2 次/天，登录后 20 次/天，建议配置）
 *   APIHZ_ID / APIHZ_KEY 接口盒的公共 ID 与 KEY（apizero 挂了时的备用价格源）
 *   OIL_PRICE_MIN_REFRESH_MINUTES  最短刷新间隔（分钟）。上游匿名额度是「每个接口每天 2 次」，
 *                                   默认 360 分钟（6 小时）留出安全余量；
 *                                   定时刷新一天两次，12 小时 > 360 分钟，不受影响
 *   OIL_PRICE_FORCE=1              忽略上面的间隔，强制抓一次
 *   OIL_PRICE_STRICT=1             抓不到上游时以退出码 1 失败（定时刷新任务用，
 *                                   避免「任务全绿但数据一直是旧的」）
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  process.loadEnvFile(resolve(ROOT, ".env"));
} catch {
  /* 没有 .env 就直接用环境变量 */
}

/** 省份统一从 src/lib/constants.ts 的 OIL_PRICE.province 读，改那一处即可 */
function provinceFromConstants() {
  try {
    const src = readFileSync(resolve(ROOT, "src/lib/constants.ts"), "utf8");
    const matched = /province:\s*["'`]([^"'`]+)["'`]/s.exec(src);
    return matched?.[1] ?? "";
  } catch {
    return "";
  }
}

const OUT_FILE = resolve(ROOT, "public/oil-price.json");
const PROVINCE =
  process.env.OIL_PRICE_PROVINCE || provinceFromConstants() || "江苏";
// trim 一下：从控制台复制 Key 时很容易带上前后空格或换行，
// 上游会当成无效 Key（4011）
const APIZERO_KEY = (process.env.APIZERO_KEY || "").trim();
const APIHZ_ID = process.env.APIHZ_ID || "";
const APIHZ_KEY = process.env.APIHZ_KEY || "";
const MIN_REFRESH_MINUTES = Number(
  process.env.OIL_PRICE_MIN_REFRESH_MINUTES || 360,
);
const FORCE = process.env.OIL_PRICE_FORCE === "1";
const STRICT = process.env.OIL_PRICE_STRICT === "1";

const PRICE_API = "https://v1.apizero.cn/api/oil-price";
const FORECAST_API =
  "https://v1.apizero.cn/api/oil-price-forecast?action=forecast";
const APIHZ_API = "https://cn.apihz.cn/api/jinrong/youjia.php";

const TIMEOUT = 8000;

/**
 * 鉴权 / 开通相关的业务错误码，附上人话提示。
 * 上游文档：https://apizero.cn/aidocs/prod/apis/auth
 * 不加这层提示的话，脚本只会安静地跳过，日志里看不出是鉴权问题。
 */
const AUTH_ERRORS = {
  4011: "API Key 无效或格式不对（检查是不是多复制了空格，Bearer 后面必须有一个空格）",
  4013: "API Key 已被暂停，去控制台「API Key」里重新启用",
  4014: "当前出口 IP 不在 Key 白名单里（GitHub Actions 的出口 IP 是变动的，别给这把 Key 配 IP 白名单）",
  4015: "这个接口必须带 API Key",
  4031: "还没开通该接口，去接口页（apizero.cn/aidocs/oil-price）点一下「免费开通」（零费用）",
};

/** 命中鉴权类错误码时打印明确提示，返回 true 表示确实是鉴权问题 */
function warnAuthError(body) {
  const code = body?.code;
  if (!code || !AUTH_ERRORS[code]) return false;
  console.warn(`[oil-price] 上游返回 ${code}：${AUTH_ERRORS[code]}`);
  return true;
}

/**
 * 上游覆盖的 31 个大陆省级行政区，按「来的访客多 → 少」排。
 *
 * 上游一次只能查一个省，而额度按天计（匿名 2 次/天、登录 20 次/天），
 * 所以只能轮着抓：先抓默认省（它是访客查不到归属地时的兜底），
 * 再按「最久没更新」依次补齐，额度用完就停，下一轮接着补。
 * 排在前面的是人口大省，先覆盖它们，命中率最高。
 */
const PROVINCES = [
  "广东", "浙江", "山东", "江苏", "四川", "河南", "河北", "湖南", "湖北",
  "福建", "安徽", "北京", "上海", "天津", "陕西", "辽宁", "江西", "重庆",
  "广西", "云南", "山西", "黑龙江", "吉林", "贵州", "内蒙古", "新疆",
  "甘肃", "海南", "宁夏", "西藏", "青海",
];

/**
 * 调价发生后的「等上游缓存刷新」窗口。
 * 调价通常在 24 时生效，上游价格接口的缓存切换有延迟，
 * 这段时间内需要缩短刷新间隔，才能尽快拿到调价后的新价格。
 */
const ADJUST_WAIT_WINDOW_MS = 48 * 60 * 60 * 1000;

/** 处于等上游刷新的窗口内时，用更短的刷新间隔 */
const ADJUST_WAIT_REFRESH_MINUTES = Number(
  process.env.OIL_PRICE_ADJUST_WAIT_MINUTES || 60,
);

/**
 * 取上游 JSON。
 * quotaExceeded 表示「今天的额度用完了」——这是预期内的状态，不是接口故障，
 * 调用方要区别对待：撞到额度就收工，不能当成失败重试。
 */
async function getJson(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const body = await res.json().catch(() => null);
    if (res.status === 429 || body?.code === 4030) {
      return { quotaExceeded: true, body };
    }
    if (!res.ok) return { error: true, body };
    return { body };
  } catch {
    return { error: true };
  } finally {
    clearTimeout(timer);
  }
}

/** 主数据源：apizero 的调价预测（全国口径，各省通用） */
async function fetchForecast() {
  const res = await getJson(FORECAST_API, {
    headers: APIZERO_KEY ? { Authorization: `Bearer ${APIZERO_KEY}` } : {},
  });
  if (res.quotaExceeded) return { quotaExceeded: true };
  if (!res.body) return { error: true };
  if (res.body.code !== 0) {
    warnAuthError(res.body);
    return { error: true };
  }
  return { forecast: res.body.data };
}

/** 主数据源：apizero 的单个省份油价 */
async function fetchApiZeroProvince(province) {
  const headers = { "Content-Type": "application/json" };
  if (APIZERO_KEY) headers.Authorization = `Bearer ${APIZERO_KEY}`;

  const res = await getJson(PRICE_API, {
    method: "POST",
    headers,
    body: JSON.stringify({ province }),
  });
  if (res.quotaExceeded) return { quotaExceeded: true };
  if (!res.body) return { error: true };
  if (res.body.code !== 0) {
    warnAuthError(res.body);
    return { error: true };
  }
  return { data: res.body.data };
}

/** 备用价格源：接口盒（只有价格，没有调价信息） */
async function fetchApiHz(province) {
  if (!APIHZ_ID || !APIHZ_KEY) return null;

  const url =
    `${APIHZ_API}?id=${encodeURIComponent(APIHZ_ID)}` +
    `&key=${encodeURIComponent(APIHZ_KEY)}` +
    `&sheng=${encodeURIComponent(province)}`;
  const res = await getJson(url);
  if (!res.body) return null;

  const body = res.body;
  if (body?.code !== 200 || !body?.data) return null;

  const zone = body.data.data1 ?? {};
  const prices = [];
  const push = (name, type, value) => {
    if (value === null || value === undefined) return;
    prices.push({ name, type, price: Number(value), unit: "元/升" });
  };

  push("92号汽油", "gasoline_92", zone["92"]);
  push("95号汽油", "gasoline_95", zone["95"]);
  // 部分省份不供应 98#，用「爱跑 98」顶替
  push("98号汽油", "gasoline_98", zone["98"] ?? zone["ap98"]);
  push("0号柴油", "diesel_0", zone["0h"]);
  if (!prices.length) return null;

  return {
    province: body.sheng || province,
    update_date: String(body.date ?? "").replace(/年|月/g, "-").replace(/日$/, ""),
    prices,
    next_adjustment: "",
    forecast: "",
  };
}

/** 读取已有的数据文件（上游全挂时用来兜底，也是判断刷新间隔的依据） */
function readExisting() {
  try {
    if (!existsSync(OUT_FILE)) return null;
    return JSON.parse(readFileSync(OUT_FILE, "utf8"));
  } catch {
    return null;
  }
}

/**
 * 从「下次油价11月26日24时调整」这类文案里解析出调价时刻（当天 24 时，即次日 0 点）。
 *
 * 文案里没有年份：12 月看到「1月8日」说的是下一年 1 月，年份必须顺延。
 * 早先按当前年份硬算，跨年那一轮会被当成「今年 1 月」（早过去了），
 * 于是上游刚给的新价格被误判成调价前的旧价，怎么刷都刷不上去。
 */
function parseAdjustmentMoment(text) {
  const matched = /(\d{1,2})月(\d{1,2})日/.exec(text ?? "");
  if (!matched) return null;
  const month = Number(matched[1]);
  const day = Number(matched[2]);
  const year = new Date().getFullYear();

  const build = (y) => {
    // 「11月26日24时」= 11 月 27 日 0 点，按本地时区构造
    const moment = new Date(y, month - 1, day, 0, 0, 0, 0);
    moment.setDate(moment.getDate() + 1);
    return moment;
  };

  const moment = build(year);
  // 解析出来的时间点已经过去半年以上 → 文案说的是下一年
  if (moment.getTime() - Date.now() < -180 * 86400000) {
    return build(year + 1);
  }
  return moment;
}

/** 上游快照里有没有可用的调价信息（文案或日期，任一有即可） */
function hasAdjustHint(price) {
  if (!price) return false;
  return Boolean(price.next_adjustment || price.next_adjust_date);
}

/**
 * 上游的「过渡快照」。
 *
 * 调价切换那段时间里，上游的价格接口还挂着调价前的旧价格，但调价相关字段
 * （next_adjustment / next_adjust_date）会先变成 null，等缓存切到新一轮才补上。
 * 这份快照没法证明自己是最新的，本地那份要是带着调价信息，就更该用本地那份。
 *
 * 注意：上游改过返回结构——早期是「update_date 为 null + 调价时刻已过」，
 * 现在是「调价字段为 null」，两种形态都要认。
 */
function isTransitionalSnapshot(price) {
  return Boolean(price) && !hasAdjustHint(price);
}

/**
 * 判断上游返回的「当前油价」是不是调价前的旧快照。
 *
 * 上游价格接口带缓存层：调价生效后的一段时间内，它仍会返回上一轮的旧价格，
 * 但 next_adjustment 文案已经指向下一个调价日、预测接口也已经按新一轮计算。
 * 此时如果照单全收，页面就会一直显示调价前的价格。
 *
 * 判定依据：next_adjustment 指向的时刻已经过去（说明这份价格数据跨过了调价点，
 * 却还是旧价），或者它与预测接口给出的下一轮调价日不一致。
 */
function isStaleSnapshot(
  price,
  forecast,
  existing = null,
  now = new Date(),
  checkTransitional = true,
) {
  if (!price) return false;

  const moment = parseAdjustmentMoment(price.next_adjustment);
  if (moment && moment.getTime() <= now.getTime()) {
    return true; // 调价时刻已过，价格却还是调价前的
  }

  // 预测接口给出的下一轮调价日，比价格接口自报的更晚 → 价格接口落后了一轮
  const nextFromForecast = forecast?.next_adjust_date;
  if (moment && nextFromForecast) {
    const forecastMoment = new Date(`${nextFromForecast}T00:00:00`);
    if (!Number.isNaN(forecastMoment.getTime()) && forecastMoment.getTime() > moment.getTime()) {
      return true;
    }
  }

  // 过渡快照：上游没给出任何调价信息，无法确认它是最新的。
  // 本地那份带着调价信息，就不要用过渡快照把它盖掉。
  // （接口盒本来就不返回调价信息，这条判据对它不适用）
  if (checkTransitional && isTransitionalSnapshot(price) && hasAdjustHint(existing)) {
    return true;
  }

  // 上游的价格日期比本地更旧 → 绝不能拿更旧的价格覆盖更新的数据
  const incomingDate = price.update_date || "";
  const localDate = existing?.update_date || "";
  if (incomingDate && localDate && incomingDate < localDate) {
    return true;
  }

  return false;
}

/**
 * 调价发生后的一段时间内，上游缓存可能还没切换过来。
 * 这段时间里要更频繁地重试，否则「当前油价」会停留在上一轮。
 */
function isAdjustWindowOpen(price, now = new Date()) {
  if (!price) return false;
  const moment = parseAdjustmentMoment(price.next_adjustment);
  if (moment) {
    // 调价时刻已过，但新一轮价格还没生效 → 处于「等上游刷新」的窗口
    const elapsed = now.getTime() - moment.getTime();
    return elapsed > 0 && elapsed < ADJUST_WAIT_WINDOW_MS;
  }
  // 过渡快照：上游正在切换缓存，同样要盯着点，过一会儿再抓一次
  return isTransitionalSnapshot(price);
}

const existing = readExisting();

// 上游匿名额度是「每个接口每天 2 次」，抓太勤会直接 429，所以先看看手上的数据够不够新
const ageMinutes = existing?.fetchedAt
  ? (Date.now() - existing.fetchedAt) / 60000
  : Infinity;

// 调价刚发生、上游缓存还没切过来时，用更短的间隔重试，
// 否则「当前油价」会整轮停留在调价前的价格上
const currentSnapshot = existing?.provinces?.[PROVINCE] ?? existing?.price;
const waitingForNewPrice = isAdjustWindowOpen(currentSnapshot);
const refreshMinutes = waitingForNewPrice
  ? Math.min(MIN_REFRESH_MINUTES, ADJUST_WAIT_REFRESH_MINUTES)
  : MIN_REFRESH_MINUTES;

if (!FORCE && ageMinutes < refreshMinutes) {
  console.log(
    `[oil-price] 数据是 ${Math.round(ageMinutes)} 分钟前抓的（阈值 ${refreshMinutes} 分钟），本次跳过`,
  );
  process.exit(0);
}

// ── 1. 全国口径的调价预测（各省通用，单独计额度）─────────────────
const forecastRes = await fetchForecast();
// 预测抓失败时保留旧预测，别把已有的信息冲掉
let forecast = forecastRes.forecast ?? existing?.forecast ?? null;
if (forecastRes.quotaExceeded) {
  console.warn("[oil-price] 预测接口今日额度已用完，沿用已有的预测数据");
}

// ── 2. 逐省抓当前价，按需轮转 ────────────────────────────────────
const table = { ...(existing?.provinces ?? {}) };
// 兼容旧格式：早期文件把省份快照放在顶层 price 上
if (!Object.keys(table).length && existing?.price) {
  table[existing.price.province || PROVINCE] = existing.price;
}
// 早期写入的省份条目没有 fetchedAt（那时还没按省抓）→ 用文件写入时间补齐，
// 否则轮转排序会把它当成「从没抓过」，白占一次额度
for (const [name, item] of Object.entries(table)) {
  if (!item.fetchedAt) {
    table[name] = { ...item, fetchedAt: existing?.fetchedAt ?? 0 };
  }
}

/** 默认省优先（它是访客查不到归属地时的兜底），其余按「最久没更新」排 */
const plan = [
  PROVINCE,
  ...PROVINCES.filter((p) => p !== PROVINCE).sort(
    (a, b) => (table[a]?.fetchedAt ?? 0) - (table[b]?.fetchedAt ?? 0),
  ),
];

let quotaHit = false;
let updatedCount = 0;

for (const province of plan) {
  if (quotaHit) break;

  const res = await fetchApiZeroProvince(province);
  if (res.quotaExceeded) {
    quotaHit = true;
    break;
  }

  let data = res.data ?? null;
  let source = "apizero";
  if (!data) {
    data = await fetchApiHz(province);
    source = "apihz";
  }

  if (!data) {
    console.warn(`[oil-price] ${province} 抓取失败，跳过`);
    continue;
  }

  const prev = table[province];
  // 过渡快照的判据只对 apizero 成立：接口盒本来就不返回调价信息
  const stale = isStaleSnapshot(
    data,
    forecast,
    prev,
    new Date(),
    source === "apizero",
  );

  if (stale) {
    console.warn(
      `[oil-price] ${province} 上游返回的仍是调价前的旧快照，保留本地数据`,
    );
    continue;
  }

  table[province] = { ...data, fetchedAt: Date.now() };
  updatedCount += 1;
}

if (quotaHit) {
  console.warn(
    "[oil-price] 价格接口今日额度已用完，本轮到此为止，剩下的省份下次轮换时再抓",
  );
}

if (!updatedCount && !Object.keys(table).length) {
  console.warn("[oil-price] 上游接口暂时不可用，且本地还没有任何省份数据");
  if (STRICT) {
    console.error("[oil-price] 严格模式：上游接口不可用，本次刷新判定为失败");
    process.exit(1);
  }
  process.exit(0);
}

const payload = {
  province: PROVINCE,
  fetchedAt: Date.now(),
  provinces: table,
  forecast,
};

writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2), "utf8");

const current = table[PROVINCE];
const summary = current?.prices
  ?.filter((p) => p.type.startsWith("gasoline"))
  .map((p) => `${p.type.replace("gasoline_", "")}# ${p.price}`)
  .join("  ");
const trend = forecast?.prediction
  ? `${forecast.prediction.direction} ${forecast.prediction.estimated_change_per_ton} 元/吨`
  : "预测暂缺";
console.log(
  `[oil-price] 本轮更新 ${updatedCount} 个省，共 ${Object.keys(table).length}/31 个省有数据`,
);
console.log(`[oil-price] ${PROVINCE} ${summary || "-"}  |  ${trend}`);
console.log(
  `[oil-price] 数据日期 ${current?.update_date || "-"}，写入时间 ${new Date(
    payload.fetchedAt,
  ).toLocaleString("zh-CN")}`,
);

if (!APIZERO_KEY) {
  console.warn(
    "[oil-price] 提示：匿名额度 2 次/天，登录后 20 次/天（apizero.cn/account/keys）。" +
      "配了 Key 才能一天把 31 个省轮一遍",
  );
}
