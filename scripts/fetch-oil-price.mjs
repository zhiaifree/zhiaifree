#!/usr/bin/env node
/**
 * 抓取今日油价（92# / 95# / 98#）→ public/oil-price.json
 *
 * ── 为什么不能每天把 31 个省都抓一遍 ──
 * 上游一次只能查一个省（传数组 / 逗号 / 「全国」都试过，不支持），
 * 登录额度是 20 次/天/接口。31 个省全抓一遍光价格接口就要 31 次，超额。
 *
 * ── 数据分成两层 ──
 * 基础层：各省的官方零售限价。两次调价之间它是不变的，只有真调价时才变。
 *         所以只在「刚调完价的那几天」和「平时低频轮转」时刷新，
 *         平时每天只用掉 1~2 次价格接口额度。
 * 周期层：全国统一的涨跌幅度（元/吨）和下次调价时间。每省一样，
 *         每天 1 次预测接口就够（预测接口和价格接口给的是同一个数）。
 *
 * ── 调价发生时 ──
 * 本地时间过了调价时刻，就用「上一轮记下的每吨变化」按各标号的吨升换算
 * 算出各省新价，立刻生效，不用等 31 个省逐个抓完（上游的价格接口在
 * 调价后还会缓存几小时的旧价，等它切换要等好几个小时）。
 *
 * ── 推算可能差 0.01 元/升 ──
 * 上游给的「每吨变化」是按国际原油测算的，可能和发改委最终公布的幅度差几元，
 * 折到每升就是 0.01 的偏差。所以每天核对几个省：官方值和本地算的不一致就纠正
 * （连续两个省偏差一样 = 全国性偏差，改所有省；只有这一个省偏 = 个别省特殊，
 * 只改它自己）。几天内自动收敛。
 *
 * 环境变量（可写进 .env，CI 里用 Secrets）：
 *   OIL_PRICE_PROVINCE  默认省份 / 直辖市。默认读 src/lib/constants.ts 的 OIL_PRICE.province
 *   APIZERO_KEY          apizero 的 API Key（匿名额度只有 2 次/天，登录后 20 次/天，建议配置）
 *   APIHZ_ID / APIHZ_KEY 接口盒的公共 ID 与 KEY（apizero 挂了时的备用价格源）
 *   OIL_PRICE_MIN_REFRESH_MINUTES  最短刷新间隔（分钟）。默认 360 分钟（6 小时）
 *   OIL_PRICE_VERIFY_PER_DAY       平时每天核对几个省（默认 2）
 *   OIL_PRICE_VERIFY_AFTER_ADJUST  刚调完价后每天核对几个省（默认 6）
 *   OIL_PRICE_MAX_DAILY_CALLS      一天最多调上游多少次（默认 18）。账号没充值，
 *                                  只能靠每天的免费额度，这个上限保证手动触发
 *                                  再多次也吃不掉当天的额度
 *   OIL_PRICE_FORCE=1               忽略上面的间隔，强制抓一次
 *   OIL_PRICE_STRICT=1              抓不到上游时以退出码 1 失败（定时刷新任务用）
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
/** 平时每天核对几个省 */
const VERIFY_PER_DAY = Number(process.env.OIL_PRICE_VERIFY_PER_DAY || 2);
/** 刚调完价后每天核对几个省（那几天官方数据刚翻新，要多核几遍）
 *  一天两次定时任务 = 12 次，加上手动触发也还在 20 次/天的额度内 */
const VERIFY_AFTER_ADJUST = Number(
  process.env.OIL_PRICE_VERIFY_AFTER_ADJUST || 6,
);
/**
 * 一天最多调多少次上游。
 *
 * 上游的免费额度按天计，用完了当天再调就报 4022/4030，第二天才恢复。
 * 这里设一个比上游额度略低的硬上限：即使手动触发很多次，
 * 也不会把一整天的额度提前吃光。
 * 正常用量：一天两次定时任务 × (1 次额度查询 + 1 次预测 + 2~6 次核对) = 8~16 次。
 */
const MAX_DAILY_CALLS = Number(process.env.OIL_PRICE_MAX_DAILY_CALLS || 18);

const PRICE_API = "https://v1.apizero.cn/api/oil-price";
const FORECAST_API =
  "https://v1.apizero.cn/api/oil-price-forecast?action=forecast";
const USER_INFO_API = "https://v1.apizero.cn/api/user-info";
const APIHZ_API = "https://cn.apihz.cn/api/jinrong/youjia.php";

/** 账号额度/余额的落地位置：放在仓库根目录，不在 public/ 下，不会被站点公开 */
const USAGE_FILE = resolve(ROOT, "apizero-usage.json");

const TIMEOUT = 8000;

/**
 * 上游覆盖的 31 个大陆省级行政区，按「来的访客多 → 少」排。
 * 轮转核对时先挑访客多的，省得高频省份的数据老旧。
 */
const PROVINCES = [
  "广东", "浙江", "山东", "江苏", "四川", "河南", "河北", "湖南", "湖北",
  "福建", "安徽", "北京", "上海", "天津", "陕西", "辽宁", "江西", "重庆",
  "广西", "云南", "山西", "黑龙江", "吉林", "贵州", "内蒙古", "新疆",
  "甘肃", "海南", "宁夏", "西藏", "青海",
];

/**
 * 各标号每吨约合多少升（发改委口径：92# 密度 0.7344、95# 0.7410、98# 0.7435）
 * 调价幅度从「元/吨」折到「元/升」就是除以这个数。
 */
const LITERS_PER_TON = {
  gasoline_92: 1361.7,
  gasoline_95: 1349.5,
  gasoline_98: 1344.9,
};

/** 每吨变化不足这个数就不调价（发改委规则：幅度小于 50 元/吨时本轮不调） */
const ADJUST_MIN_PER_TON = 50;

/**
 * 一个调价周期大约 10 个工作日（日历约 14 天）。
 * 超过这个间隔还没固化，说明中间漏掉了至少一轮，不能再按「上一轮的变化」推算，
 * 只能靠轮转核对把各省的官方价慢慢拉回来。
 */
const CYCLE_GUARD_MS = 14 * 86400000;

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

/**
 * 本轮最后一次失败的原因。
 *
 * 「额度用尽」和「Key 出问题」都表现为抓不到数据，但处理方式完全不同：
 * 前者明天自动恢复，后者会让任务一直绿着、数据却一直不更新。
 * 所以把原因记下来写进数据文件，排查时不用去翻 CI 日志。
 */
let lastError = null;
/** 本轮有没有遇到鉴权类错误（有的话严格模式下要让任务变红） */
let authFailed = false;
/**
 * 本轮有没有撞到「余额不足」。
 * 和「今日额度用完」不同：额度用完明天会恢复，余额不足是账号层面没钱了，
 * 得人去充值，不然任务会一直绿着、数据却一直不更新。
 */
let balanceExceeded = false;

/** 把失败原因翻成人话，记到 lastError 里 */
function noteError(scope, body) {
  const code = body?.code;
  if (code && AUTH_ERRORS[code]) {
    authFailed = true;
    lastError = `${scope} 鉴权失败（${code}）：${AUTH_ERRORS[code]}`;
  } else if (code === 4022) {
    balanceExceeded = true;
    lastError = `${scope} 余额不足（4022），账号要充值才能继续调用`;
  } else if (code === 4030) {
    lastError = `${scope} 今日额度已用完`;
  } else if (code) {
    lastError = `${scope} 上游返回 code ${code}${body?.msg ? `：${body.msg}` : ""}`;
  } else {
    lastError = `${scope} 请求失败（网络错误或上游无响应）`;
  }
  console.warn(`[oil-price] ${lastError}`);
}

/** 主数据源：apizero 的调价预测（全国口径，各省通用） */
async function fetchForecast() {
  const res = await getJson(FORECAST_API, {
    headers: APIZERO_KEY ? { Authorization: `Bearer ${APIZERO_KEY}` } : {},
  });
  if (res.quotaExceeded) {
    noteError("预测接口", res.body);
    return { quotaExceeded: true };
  }
  if (!res.body) {
    noteError("预测接口", null);
    return { error: true };
  }
  if (res.body.code !== 0) {
    warnAuthError(res.body);
    noteError("预测接口", res.body);
    return { error: true };
  }
  return { forecast: res.body.data };
}

/**
 * 查账号还剩多少额度、余额多少。
 *
 * 上游的扣费顺序是「每日免费额度 → 账户余额」，两样都没了就会返回
 * 4022「余额不足」。光看报错分不清是「今天的免费额度用完了（明天恢复）」
 * 还是「这个账号彻底没钱了（必须充值）」，所以专门查一次账号信息。
 *
 * 这个接口是只读且完全免费的：不扣余额、不扣次数包。
 */
async function fetchUsage() {
  if (!APIZERO_KEY) return null;
  const res = await getJson(USER_INFO_API, {
    headers: { Authorization: `Bearer ${APIZERO_KEY}` },
  });
  if (!res.body || res.body.code !== 0) return null;

  const d = res.body.data ?? {};
  return {
    balanceYuan: d.balance?.yuan ?? null,
    todayCalls: d.usage?.today_calls ?? null,
    monthCalls: d.usage?.month_calls ?? null,
    monthSpentYuan: d.usage?.month_spent?.yuan ?? null,
    trialRemaining: d.trial?.remaining ?? null,
    trialUsed: d.trial?.used ?? null,
    plansRemaining: Array.isArray(d.plans)
      ? d.plans.map((p) => p.remaining).filter((v) => typeof v === "number")
      : [],
    vipDaysLeft: d.vip?.days_left ?? null,
    fetchedAt: Date.now(),
  };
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
  if (res.quotaExceeded) {
    noteError("价格接口", res.body);
    return { quotaExceeded: true };
  }
  if (!res.body) {
    noteError("价格接口", null);
    return { error: true };
  }
  if (res.body.code !== 0) {
    warnAuthError(res.body);
    noteError("价格接口", res.body);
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

const round2 = (value) => Math.round(value * 100) / 100;

/**
 * 调价时刻一律按北京时间算。
 *
 * 上游给的「1月8日24时」= 北京时间 1月9日 0 点。
 * 但本地开发机是 Asia/Shanghai、GitHub Actions 的 runner 是 UTC，
 * 用 new Date(y, m, d) 这种「本地时区」写法，同一段逻辑在两处会算出相差
 * 8 小时的时间点：CI 里判断「调价时刻还没到」，页面就得多显示 8 小时的旧价。
 * 国内不实行夏令时，UTC+8 是固定偏移，直接按它算最省事也最不会错。
 */
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 当前时刻对应的「北京时间」的 Date（用 getUTC* 取值就是北京时间的年月日时分） */
function cnNow(now = Date.now()) {
  return new Date(now + CN_OFFSET_MS);
}

/** 北京时间某个自然日 0 点对应的时间戳（day 传 32 之类会自动进位） */
function cnMidnight(year, month, day) {
  return Date.UTC(year, month - 1, day) - CN_OFFSET_MS;
}

/** 把时间戳格式化成北京时间的 YYYY-MM-DD */
function formatCnDate(ts) {
  const d = new Date(ts + CN_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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
  const year = cnNow().getUTCFullYear();

  const build = (y) => {
    // 「11月26日24时」= 11 月 27 日 0 点（北京时间）
    return new Date(cnMidnight(y, month, day + 1));
  };

  const moment = build(year);
  // 解析出来的时间点已经过去半年以上 → 文案说的是下一年
  if (moment.getTime() - Date.now() < -180 * 86400000) {
    return build(year + 1);
  }
  return moment;
}

/** 调价日当天 24 时（= 次日 0 点，北京时间）的时间戳 */
function adjustMomentOf(dateText) {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText ?? "");
  if (!matched) return 0;
  return cnMidnight(
    Number(matched[1]),
    Number(matched[2]),
    Number(matched[3]) + 1,
  );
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
  // 预测接口的日期是「当天 24 时调整」，换算成时刻同样要走北京时间
  const nextFromForecast = forecast?.next_adjust_date;
  if (moment && nextFromForecast) {
    const forecastMoment = adjustMomentOf(nextFromForecast);
    if (forecastMoment && forecastMoment > moment.getTime()) {
      return true;
    }
  }

  // 过渡快照：上游没给出任何调价信息，无法确认它是最新的
  // （接口盒本来就不返回调价信息，这条判据对它不适用）
  if (checkTransitional && isTransitionalSnapshot(price)) {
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

/**
 * 每吨变化 → 各标号每升变化。
 * 先取绝对值四舍五入到分再取符号，和发改委公布调整幅度表的算法一致。
 * 幅度不足 50 元/吨时本轮不调价，返回 null。
 */
function perLiterDeltas(perTon) {
  if (typeof perTon !== "number") return null;
  if (Math.abs(perTon) < ADJUST_MIN_PER_TON) return null;

  const deltas = {};
  for (const [type, liters] of Object.entries(LITERS_PER_TON)) {
    const value = round2(Math.abs(perTon) / liters);
    deltas[type] = perTon > 0 ? value : -value;
  }
  return deltas;
}

/**
 * 算出某个省当前应该显示的价格。
 *
 * 基础价是上游官方价（含它抓取时已经发生的调价），
 * 之后每发生一次调价，就把那次调价的每升变化加上去。
 */
function effectivePrices(item, cycle) {
  const applied = Number.isInteger(item?.appliedCount)
    ? item.appliedCount
    : 0;
  const pending = cycle.boundaries.slice(applied);
  if (!pending.length) return item?.basePrices ?? item?.prices ?? [];

  const extra = new Map();
  for (const boundary of pending) {
    for (const [type, delta] of Object.entries(boundary.byGrade ?? {})) {
      extra.set(type, (extra.get(type) ?? 0) + delta);
    }
  }

  return (item.basePrices ?? item.prices ?? []).map((p) => {
    const add = extra.get(p.type);
    return add ? { ...p, price: round2(p.price + add) } : { ...p };
  });
}

const existing = readExisting();

// ── 省份表：每个省的官方价 + 已经包含了几次调价 ──────────────────
const table = { ...(existing?.provinces ?? {}) };
// 兼容旧格式：早期文件把省份快照放在顶层 price 上
if (!Object.keys(table).length && existing?.price) {
  table[existing.price.province || PROVINCE] = existing.price;
}
// 早期写入的省份条目没有 fetchedAt（那时还没按省抓）→ 用文件里的写入时间补齐
for (const [name, item] of Object.entries(table)) {
  if (!item.fetchedAt) {
    table[name] = { ...item, fetchedAt: existing?.fetchedAt ?? 0 };
  }
  // 补齐基础价：新模型里基础价单独存一份
  if (!item.basePrices) {
    table[name] = {
      ...item,
      basePrices: item.prices ?? [],
      appliedCount: Number.isInteger(item.appliedCount) ? item.appliedCount : 0,
    };
  }
}

// ── 周期状态：全国口径的涨跌幅度、调价时刻、历次调价记录 ────────
const cycle = {
  changePerTon: existing?.cycle?.changePerTon ?? null,
  direction: existing?.cycle?.direction ?? null,
  nextAdjustDate: existing?.cycle?.nextAdjustDate ?? null,
  adjustAt: existing?.cycle?.adjustAt ?? 0,
  boundaries: Array.isArray(existing?.cycle?.boundaries)
    ? existing.cycle.boundaries
    : [],
  /** 最新一轮调价还没能推算出新价（幅度没公布）→ 页面要提示「新价待更新」 */
  pending: existing?.cycle?.pending ?? false,
};

// 上游匿名额度是「每个接口每天 2 次」，抓太勤会直接 429，所以先看看手上的数据够不够新
const ageMinutes = existing?.fetchedAt
  ? (Date.now() - existing.fetchedAt) / 60000
  : Infinity;

// 调价刚发生、上游缓存还没切过来时，用更短的间隔重试
const currentSnapshot = table[PROVINCE] ?? existing?.price;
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

const prediction = forecast?.prediction ?? null;
const perTonNow =
  typeof prediction?.estimated_change_per_ton === "number"
    ? prediction.estimated_change_per_ton
    : null;
const nextAdjustDate = forecast?.next_adjust_date ?? cycle.nextAdjustDate;

// ── 1b. 查账号额度（只读、免费）─────────────────────────────────
// 抓到 4022「余额不足」时，只有这一条能分清是「今天用完了」还是「彻底没钱了」
const usage = await fetchUsage();
if (usage) {
  writeFileSync(USAGE_FILE, JSON.stringify(usage, null, 2), "utf8");
  console.log(
    `[oil-price] 账号额度：今日已用 ${usage.todayCalls ?? "?"} 次，` +
      `试用剩余 ${usage.trialRemaining ?? "?"} 次，余额 ${usage.balanceYuan ?? "?"} 元`,
  );
}

/**
 * 当天还能调多少次价格接口。
 *
 * 上游的免费额度是按天算的（日额度用完当天再调就报 4022 / 4030），
 * 手动触发几次就可能把一整天的额度吃掉，第二天全部落空。
 * 所以这里拿 user-info 报上来的「今日已用次数」当硬上限：
 * 剩下的额度只用来核对几个省，省得再多也不超。
 *
 * 本轮已经花掉的两次（额度查询 + 调价预测）也算进去。
 */
const usedToday = (usage?.todayCalls ?? 0) + 2;
const budgetLeft = Math.max(0, MAX_DAILY_CALLS - usedToday);
console.log(
  `[oil-price] 今日调用预算：已用 ${usedToday} 次，还能再调 ${budgetLeft} 次` +
    `（上限 ${MAX_DAILY_CALLS} 次）`,
);

// ── 2. 调价固化：本地时间过了调价时刻，就用上一轮的每吨变化推算新价 ──
let justAdjusted = false;
const lastBoundary = cycle.boundaries[cycle.boundaries.length - 1] ?? null;
const boundaryPassed =
  cycle.adjustAt &&
  (!lastBoundary || lastBoundary.adjustAt !== cycle.adjustAt) &&
  Date.now() > cycle.adjustAt;

if (boundaryPassed) {
  // 中间漏了超过一个周期，就不能拿「上一轮的变化」去推算了（那已经是上一上轮的值）
  if (Date.now() - cycle.adjustAt > CYCLE_GUARD_MS) {
    console.warn(
      "[oil-price] 距离上一轮调价已经超过一个周期，中间漏掉了调价，" +
        "这次不推算新价，靠轮转核对把各省官方价拉回来",
    );
    cycle.boundaries = [];
    for (const item of Object.values(table)) item.needsVerify = true;
    cycle.pending = true;
  } else {
    const perTon = cycle.changePerTon;
    const byGrade = perLiterDeltas(perTon);
    cycle.boundaries.push({ adjustAt: cycle.adjustAt, perTon, byGrade });

    if (byGrade) {
      console.log(
        `[oil-price] 调价时刻已过，按 ${perTon} 元/吨 本地推算各省新价：` +
          Object.entries(byGrade)
            .map(([type, d]) => `${type} ${d > 0 ? "+" : ""}${d}`)
            .join("  "),
      );
      cycle.pending = false;
    } else if (typeof perTon === "number") {
      // 幅度太小 → 发改委规则是本轮不调价，价格保持不变
      console.log(
        `[oil-price] 调价时刻已过，但幅度 ${perTon} 元/吨 不足 ${ADJUST_MIN_PER_TON}，按「不调价」处理`,
      );
      cycle.pending = false;
    } else {
      console.warn(
        "[oil-price] 调价时刻已过，但手上没有这一轮的变化幅度，无法推算新价",
      );
      cycle.pending = true;
    }
    justAdjusted = true;
    // 推算出来的价要和官方值核对一遍
    for (const item of Object.values(table)) item.needsVerify = true;
  }
}

// ── 3. 更新周期信息（全国口径，各省通用）─────────────────────────
// 注意顺序：上面的推算用的是「上一轮」的每吨变化，这里才写入新一轮的
cycle.changePerTon = perTonNow ?? cycle.changePerTon;
cycle.direction = prediction?.direction ?? cycle.direction;
cycle.nextAdjustDate = nextAdjustDate;
if (nextAdjustDate) cycle.adjustAt = adjustMomentOf(nextAdjustDate);

// ── 4. 轮转核对：抽几个省，把官方价和本地算的比对 ────────────────
/**
 * 挑要核对的省：
 * 刚调完价时优先核对「推算出来的」（needsVerify），否则按「最久没核对过」排。
 */
function pickProvinces(count) {
  const entries = Object.entries(table);
  const pending = entries.filter(([, item]) => item.needsVerify);
  const rest = entries
    .filter(([, item]) => !item.needsVerify)
    .sort(
      (a, b) => (a[1].verifiedAt ?? 0) - (b[1].verifiedAt ?? 0),
    );
  return [...pending, ...rest].slice(0, count).map(([name]) => name);
}

const daysSinceAdjust = cycle.adjustAt
  ? (Date.now() - cycle.adjustAt) / 86400000
  : Infinity;
// 刚调完价的那一周多核对几个省（官方数据刚翻新，要多核几遍）；
// 注意是「调价之后」，还没到调价日（天数是负的）不算
const verifyCount =
  justAdjusted || (daysSinceAdjust >= 0 && daysSinceAdjust < 7)
    ? VERIFY_AFTER_ADJUST
    : VERIFY_PER_DAY;

// 额度不够就少核对几个省，但一个都不停——完全停下会让各省的数据一直停在旧值
const planSize = Math.min(verifyCount, budgetLeft);
let dailyBudgetHit = false;
if (planSize < verifyCount) {
  dailyBudgetHit = true;
  console.warn(
    `[oil-price] 今日调用额度只剩 ${budgetLeft} 次，这轮只核对 ${planSize} 个省` +
      `（原计划 ${verifyCount} 个）`,
  );
}
const plan = pickProvinces(planSize);

let quotaHit = false;
let updatedCount = 0;
/** 本轮观察到的偏差：省名 → { 标号: 偏差 }，用来判断是「全国性偏差」还是「个别省特殊」 */
const observedErrors = [];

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
  // 上游还没切换到调价后的新价时，这一份是旧快照，不能拿来覆盖
  const stale = isStaleSnapshot(
    data,
    forecast,
    prev,
    new Date(),
    source === "apizero",
  );

  if (stale) {
    console.warn(`[oil-price] ${province} 上游返回的仍是调价前的旧快照，保留本地数据`);
    continue;
  }

  // 刷新前的本地推算价，用来和官方价比对
  const before = effectivePrices(prev, cycle);
  const beforeMap = new Map(before.map((p) => [p.type, p.price]));
  const officialMap = new Map((data.prices ?? []).map((p) => [p.type, p.price]));

  // 偏差：官方价 - 本地推算价
  const error = {};
  for (const type of Object.keys(LITERS_PER_TON)) {
    const off = officialMap.get(type);
    const mine = beforeMap.get(type);
    if (typeof off === "number" && typeof mine === "number") {
      const diff = round2(off - mine);
      if (diff !== 0) error[type] = diff;
    }
  }

  const hasError = Object.keys(error).length > 0;
  if (hasError) {
    // 和本轮其它省的偏差完全一样 → 全国性偏差（是推算用的幅度本身错了）
    const sameShape = observedErrors.find((other) =>
      Object.keys(other).every((k) => error[k] === other[k]) &&
      Object.keys(error).every((k) => other[k] === error[k]),
    );
    if (sameShape) {
      // 把偏差并进最近一次调价的每升变化里，所有省重算就都对了
      const boundary = cycle.boundaries[cycle.boundaries.length - 1];
      if (boundary?.byGrade) {
        for (const [type, diff] of Object.entries(error)) {
          boundary.byGrade[type] = round2(boundary.byGrade[type] + diff);
        }
        console.warn(
          `[oil-price] 官方价和本地推算差 ${JSON.stringify(error)}，` +
            "判定为全国性偏差，已修正调价幅度",
        );
      }
    } else {
      console.warn(
        `[oil-price] ${province} 官方价和本地推算差 ${JSON.stringify(error)}，` +
          "判定为个别省特殊，按官方价覆盖该省",
      );
    }
    observedErrors.push(error);
  }

  // 官方价 → 新的基础价（它已经包含了上游切换后的最新一轮调价）
  table[province] = {
    ...prev,
    province,
    update_date: data.update_date,
    prices: data.prices ?? [],
    basePrices: data.prices ?? [],
    appliedCount: cycle.boundaries.length,
    next_adjustment: data.next_adjustment ?? "",
    next_adjust_date: data.next_adjust_date ?? null,
    estimated_change_per_ton: data.estimated_change_per_ton ?? null,
    change_rate: data.change_rate ?? null,
    change_rate_as_of: data.change_rate_as_of ?? null,
    working_day: data.working_day ?? null,
    fetchedAt: Date.now(),
    verifiedAt: Date.now(),
    needsVerify: false,
  };
  updatedCount += 1;
}

if (quotaHit) {
  console.warn(
    "[oil-price] 价格接口今日额度已用完，本轮到此为止，剩下的省份下次轮换时再核对",
  );
}

// ── 5. 算出各省当前应该显示的价格，写文件 ────────────────────────
for (const [name, item] of Object.entries(table)) {
  item.prices = effectivePrices(item, cycle);
  // 显示用的生效日期：官方价日期，和「本地推算用到的最近一次调价日」取新的那个
  const lastBoundary = cycle.boundaries[cycle.boundaries.length - 1];
  const boundaryDate = lastBoundary
    ? formatCnDate(lastBoundary.adjustAt)
    : "";
  item.effectiveDate =
    boundaryDate && boundaryDate > (item.update_date ?? "")
      ? boundaryDate
      : (item.update_date ?? "");
}

// 只保留最近几次调价记录，再多也没用了（省的数据早就追上来了）
if (cycle.boundaries.length > 6) {
  cycle.boundaries = cycle.boundaries.slice(-6);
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
  cycle,
  provinces: table,
  forecast,
  /**
   * 本轮刷新的结果，排查用：
   * verified = 这轮核对成功几个省，quotaHit = 是否撞到额度，
   * error = 最后一次失败的原因（没有失败就是 null）
   */
  lastRun: {
    at: Date.now(),
    verified: updatedCount,
    quotaHit,
    authFailed,
    balanceExceeded,
    error: lastError,
    /** 今日调用预算用满了，这轮少核对了几个省 */
    dailyBudgetHit,
    budgetLeft,
    /**
     * 额度快照（只放次数类信息，余额留在服务器上的 apizero-usage.json，不公开）
     */
    usage: usage
      ? {
          todayCalls: usage.todayCalls,
          trialRemaining: usage.trialRemaining,
          trialUsed: usage.trialUsed,
          plansRemaining: usage.plansRemaining,
        }
      : null,
  },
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
  `[oil-price] 本轮核对 ${updatedCount} 个省，共 ${Object.keys(table).length}/31 个省有数据`,
);
console.log(`[oil-price] ${PROVINCE} ${summary || "-"}  |  ${trend}`);
console.log(
  `[oil-price] 下次调价 ${cycle.nextAdjustDate || "-"}，已记录 ${cycle.boundaries.length} 次调价`,
);

if (!APIZERO_KEY) {
  console.warn(
    "[oil-price] 提示：匿名额度 2 次/天，登录后 20 次/天（apizero.cn/account/keys）。" +
      "配了 Key 才能一天把 31 个省轮一遍",
  );
}
