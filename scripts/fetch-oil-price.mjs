#!/usr/bin/env node
/**
 * 抓取油价 → public/oil-price.json
 *
 * ── 数据分两层 ──
 * 基础价（各省官方零售限价）：来自公开发布的各省调价表。
 *   一次请求就能拿到 31 个省，不限次、不花钱，也不占任何账号额度。
 * 浮动数据（涨跌幅度、下次调价日）：来自 apizero 的调价预测接口，每天 1 次。
 *   它给的是「本轮累计涨跌幅度」和「下次调价日」，全国统一，各省通用。
 *
 * ── 为什么不再本地推算基础价 ──
 * 之前脚本用「上一轮的每吨变化」按吨升换算推出新价，再靠轮转核对纠偏。
 * 那样一旦某一轮算错，后面每一轮都建立在错的值上，偏差会一直传下去。
 * 现在基础价只来自外部公布的原值：算错的可能直接归零，不存在累积偏差。
 * 「预计调价后价格」仍然按接口给出的幅度算一次展示值，而且每次都从当前官方价重算，不叠加。
 *
 * ── 兜底 ──
 * 主源抓不到时用 oilpulse-cn 的快照（它也是 Actions 跑爬虫提交到仓库）。
 * 它的 98# 在 10 个省是陈旧值，所以只当兜底，不做首选。
 *
 * 环境变量（可写进 .env，CI 里用 Secrets）：
 *   OIL_PRICE_PROVINCE  默认省份 / 直辖市。默认读 src/lib/constants.ts 的 OIL_PRICE.province
 *   APIZERO_KEY          apizero 的 API Key（只有预测接口和账号信息要用）
 *   OIL_PRICE_MIN_REFRESH_MINUTES  最短刷新间隔（分钟）。默认 30
 *   OIL_PRICE_FORCE=1    忽略上面的间隔，强制抓一次
 *   OIL_PRICE_STRICT=1   基础价抓不到或不合格时以退出码 1 失败（定时刷新任务用）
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
/** 账号额度/余额的落地位置：放在仓库根目录，不在 public/ 下，不会被站点公开 */
const USAGE_FILE = resolve(ROOT, "apizero-usage.json");

const PROVINCE =
  process.env.OIL_PRICE_PROVINCE || provinceFromConstants() || "江苏";
// trim 一下：从控制台复制 Key 时很容易带上前后空格或换行，
// 上游会当成无效 Key（4011）
const APIZERO_KEY = (process.env.APIZERO_KEY || "").trim();
const FORCE = process.env.OIL_PRICE_FORCE === "1";
const STRICT = process.env.OIL_PRICE_STRICT === "1";
const MIN_REFRESH_MINUTES = Number(
  process.env.OIL_PRICE_MIN_REFRESH_MINUTES || 30,
);

/** 基础价主源：公开发布的各省调价表（发改委零售限价） */
const BASE_TABLE_URL = "https://www.qiyoujiage.cn/oilprice/index.html";
/** 兜底：oilpulse-cn 每天两次更新的快照，它自己也是 Actions 跑爬虫提交到仓库 */
const BACKUP_RAW_URL =
  "https://raw.githubusercontent.com/ZhangHowie/oilpulse-cn/main/data/latest.json";
/** 兜底的第二条通道：raw 直连超时时的备用地址 */
const BACKUP_API_URL =
  "https://api.github.com/repos/ZhangHowie/oilpulse-cn/contents/data/latest.json?ref=main";
/** 浮动数据：调价预测（全国口径） */
const FORECAST_API =
  "https://v1.apizero.cn/api/oil-price-forecast?action=forecast";
/** 账号额度查询（只读、免费） */
const USER_INFO_API = "https://v1.apizero.cn/api/user-info";

const TIMEOUT = 15000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/**
 * 31 个大陆省级行政区。
 * 公开的调价表用的就是「江苏」这种简称，和这里一一对应；
 * 顺序按访客多 → 少排，兜底数据缺失时优先保住前面的省。
 */
const PROVINCES = [
  "广东", "浙江", "山东", "江苏", "四川", "河南", "河北", "湖南", "湖北",
  "福建", "安徽", "北京", "上海", "天津", "陕西", "辽宁", "江西", "重庆",
  "广西", "云南", "山西", "黑龙江", "吉林", "贵州", "内蒙古", "新疆",
  "甘肃", "海南", "宁夏", "西藏", "青海",
];

/** 价格条目的类型 → 展示名 */
const GRADE_NAMES = {
  gasoline_92: "92号汽油",
  gasoline_95: "95号汽油",
  gasoline_98: "98号汽油",
  diesel_0: "0号柴油",
  diesel_89: "-89号柴油",
};

/**
 * 调价时刻一律按北京时间算。
 *
 * 上游给的「1月8日24时」= 北京时间 1月9日 0 点。
 * 本地开发机是 Asia/Shanghai、GitHub Actions 的 runner 是 UTC，
 * 用 new Date(y, m, d) 这种「本地时区」写法，同一段逻辑在两处会算出相差
 * 8 小时的时间点。国内不实行夏令时，UTC+8 是固定偏移，直接按它算最省事。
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
 * 「X月X日24时调价」= 当天结束（次日 0 点，北京时间）的那一刻。
 *
 * 发改委的调价都是当天 24 时生效，所以按日期粒度比较就够：
 * 官方表里标注的日期就是这一轮调价的日子。
 */
function adjustMomentOf(dateText) {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText ?? "");
  if (!matched) return 0;
  return cnMidnight(
    Number(matched[1]),
    Number(matched[2]),
    Number(matched[3]) + 1,
  );
}

const round2 = (value) => Math.round(value * 100) / 100;

/* ── 网络 ─────────────────────────────────────────────────────────── */

async function fetchText(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { "User-Agent": UA, ...(init.headers ?? {}) },
    });
    if (!res.ok) return { error: true, status: res.status };
    return { text: await res.text() };
  } catch {
    return { error: true };
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url, init = {}) {
  const res = await fetchText(url, {
    ...init,
    headers: { Accept: "application/json", ...(init.headers ?? {}) },
  });
  if (res.error || !res.text) return { error: true };
  try {
    return { body: JSON.parse(res.text) };
  } catch {
    return { error: true };
  }
}

/* ── 基础价：公开发布的调价表 ─────────────────────────────────────── */

/**
 * 把一个价格字符串转成数字。
 * 官方表里没有供应的标号写成「—」，转出来是 null（不是 0）。
 */
function parseNumber(text) {
  const value = Number(String(text ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** 把「类型 → 价格」的映射转成页面用的价格条目 */
function toPriceList(map) {
  const prices = [];
  for (const [type, value] of Object.entries(map)) {
    if (typeof value !== "number") continue;
    prices.push({
      name: GRADE_NAMES[type] ?? type,
      type,
      price: value,
      unit: "元/升",
    });
  }
  return prices;
}

/**
 * 解析各省发改委公布的零售限价表。
 *
 * 页面结构（2026-12 实测）：
 *   <tr><td class="nm">江苏</td><td class="num">7.77</td>…<td class="t">2026-12-25 12:09:29</td></tr>
 * 列依次是：地区 | 92# | 95# | 98# | 0#柴油 | 数据时间
 *
 * 98# 在吉林/新疆/西藏是「—」：这三个省的 98# 走市场调节价，官方不公布限价，
 * 这里如实留空，页面就不显示这一行，不拿别的价格凑数。
 */
function parseBaseTable(html) {
  const rows = [];
  for (const rowMatch of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(
      (m) => m[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim(),
    );
    if (cells.length < 5) continue;
    const province = cells[0];
    if (!PROVINCES.includes(province)) continue;
    rows.push({
      province,
      prices: {
        gasoline_92: parseNumber(cells[1]),
        gasoline_95: parseNumber(cells[2]),
        gasoline_98: parseNumber(cells[3]),
        diesel_0: parseNumber(cells[4]),
      },
      updatedAt: /(\d{4}-\d{2}-\d{2})/.exec(cells[5] ?? "")?.[1] ?? "",
    });
  }
  return rows;
}

/**
 * 主数据源：公开发布的各省调价表。
 * 一次请求拿 31 个省，不限次、不花钱、不占账号额度。
 */
async function fetchBaseFromTable() {
  const res = await fetchText(BASE_TABLE_URL);
  if (res.error || !res.text) {
    console.warn("[oil-price] 调价表抓取失败");
    return null;
  }
  const rows = parseBaseTable(res.text);
  if (!rows.length) {
    console.warn("[oil-price] 调价表里解析不到省份，页面结构可能变了");
    return null;
  }
  const provinces = {};
  let updatedAt = "";
  for (const row of rows) {
    provinces[row.province] = {
      province: row.province,
      update_date: row.updatedAt,
      prices: toPriceList(row.prices),
    };
    if (row.updatedAt > updatedAt) updatedAt = row.updatedAt;
  }
  return { provinces, updatedAt, source: "qiyoujiage.cn" };
}

/* ── 基础价：兜底（oilpulse-cn 快照）──────────────────────────────── */

/** GitHub contents 接口返回的是 base64，这里解开 */
function decodeGithubContent(text) {
  const json = JSON.parse(text);
  if (typeof json?.content === "string") {
    return JSON.parse(
      Buffer.from(json.content.replace(/\s/g, ""), "base64").toString("utf8"),
    );
  }
  return json;
}

/**
 * 解析 oilpulse-cn 的快照。
 * 结构：{ updated_at, provinces: { 省: { t92, t95, t98, t0, t89 } } }
 * t89 是北方 -89# 柴油，部分省写 0.00 表示当地不供应。
 */
function parseBackupSnapshot(raw) {
  const source = raw?.provinces;
  if (!source || typeof source !== "object") return null;
  const date = String(raw.updated_at ?? "").slice(0, 10);
  const provinces = {};
  for (const [name, item] of Object.entries(source)) {
    const province = item?.province ?? name;
    if (!PROVINCES.includes(province)) continue;
    const prices = toPriceList({
      gasoline_92: parseNumber(item.t92),
      gasoline_95: parseNumber(item.t95),
      gasoline_98: parseNumber(item.t98),
      diesel_0: parseNumber(item.t0),
      diesel_89: parseNumber(item.t89),
    });
    if (!prices.length) continue;
    provinces[province] = { province, update_date: date, prices };
  }
  if (Object.keys(provinces).length < 28) return null;
  return { provinces, updatedAt: date, source: "oilpulse-cn" };
}

async function fetchBaseFromBackup() {
  // 两条通道：raw 直连最快；api 通道在 raw 超时时也能通
  for (const url of [BACKUP_RAW_URL, BACKUP_API_URL]) {
    const res = await fetchText(url, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (res.error || !res.text) continue;
    try {
      const raw =
        url === BACKUP_API_URL ? decodeGithubContent(res.text) : JSON.parse(res.text);
      const parsed = parseBackupSnapshot(raw);
      if (parsed) {
        console.log(
          `[oil-price] 兜底源命中（${url === BACKUP_API_URL ? "api" : "raw"}）`,
        );
        return parsed;
      }
    } catch {
      /* 换下一条通道 */
    }
  }
  return null;
}

/* ── 浮动数据：调价预测 ───────────────────────────────────────────── */

/**
 * 鉴权 / 开通相关的业务错误码，附上人话提示。
 * 上游文档：https://apizero.cn/aidocs/prod/apis/auth
 */
const AUTH_ERRORS = {
  4011: "API Key 无效或格式不对（检查是不是多复制了空格，Bearer 后面必须有一个空格）",
  4013: "API Key 已被暂停，去控制台「API Key」里重新启用",
  4014: "当前出口 IP 不在 Key 白名单里（GitHub Actions 的出口 IP 是变动的，别给这把 Key 配 IP 白名单）",
  4015: "这个接口必须带 API Key",
  4031: "还没开通该接口，去接口页（apizero.cn/aidocs/oil-price）点一下「免费开通」（零费用）",
};

/** 本轮最后一次失败的原因 */
let lastError = null;
/** 本轮有没有遇到鉴权类错误（有的话严格模式下要让任务变红） */
let authFailed = false;
/** 本轮有没有撞到「余额不足」 */
let balanceExceeded = false;
/** 本轮有没有撞到「今日额度用完」 */
let quotaHit = false;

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
    quotaHit = true;
    lastError = `${scope} 今日额度已用完`;
  } else if (code) {
    lastError = `${scope} 上游返回 code ${code}${body?.msg ? `：${body.msg}` : ""}`;
  } else {
    lastError = `${scope} 请求失败（网络错误或上游无响应）`;
  }
  console.warn(`[oil-price] ${lastError}`);
}

/**
 * 调价预测：全国口径，各省通用，每天 1 次就够。
 * 给的是「本轮累计涨跌幅度」和「下次调价日」。
 */
async function fetchForecast() {
  const res = await getJson(FORECAST_API, {
    headers: APIZERO_KEY ? { Authorization: `Bearer ${APIZERO_KEY}` } : {},
  });
  if (res.error || !res.body) {
    noteError("预测接口", res.body);
    return null;
  }
  if (res.body.code !== 0) {
    noteError("预测接口", res.body);
    return null;
  }
  return res.body.data ?? null;
}

/**
 * 查账号还剩多少额度、余额多少。
 *
 * 这个接口是只读且完全免费的：不扣余额、不扣次数包。
 * 主要是排查用：预测接口出问题时，能分清是「今天的免费额度用完了（明天恢复）」
 * 还是「这个账号彻底没钱了（必须充值）」。
 */
async function fetchUsage() {
  if (!APIZERO_KEY) return null;
  const res = await getJson(USER_INFO_API, {
    headers: { Authorization: `Bearer ${APIZERO_KEY}` },
  });
  if (res.error || !res.body || res.body.code !== 0) return null;

  const d = res.body.data ?? {};
  return {
    balanceYuan: d.balance?.yuan ?? null,
    todayCalls: d.usage?.today_calls ?? null,
    monthCalls: d.usage?.month_calls ?? null,
    trialRemaining: d.trial?.remaining ?? null,
    trialUsed: d.trial?.used ?? null,
    plansRemaining: Array.isArray(d.plans)
      ? d.plans.map((p) => p.remaining).filter((v) => typeof v === "number")
      : [],
    vipDaysLeft: d.vip?.days_left ?? null,
    fetchedAt: Date.now(),
  };
}

/* ── 校验 ─────────────────────────────────────────────────────────── */

/**
 * 数据校验：宁可让任务变红，也不要把一份明显不对的数据写上去。
 *
 * - 至少 28 个省有价格（31 个省里少几个还能接受，少一半说明是解析出错了）
 * - 价格必须落在全国实际区间内：汽油 4~15 元/升、柴油 4~12 元/升
 */
function validateProvinces(provinces) {
  const errors = [];
  const names = Object.keys(provinces);
  if (names.length < 28) {
    errors.push(`只有 ${names.length}/31 个省有价格`);
  }
  if (!provinces[PROVINCE]) {
    errors.push(`默认省「${PROVINCE}」没有价格`);
  }
  for (const [name, item] of Object.entries(provinces)) {
    if (!item.prices.some((p) => p.type === "gasoline_92")) {
      errors.push(`${name} 缺少 92# 价格`);
    }
    for (const price of item.prices) {
      const max = price.type.startsWith("gasoline") ? 15 : 12;
      if (!(price.price >= 4 && price.price <= max)) {
        errors.push(`${name} ${price.type} 价格异常：${price.price}`);
      }
    }
  }
  return errors;
}

/* ── 主流程 ───────────────────────────────────────────────────────── */

/** 读取已有的数据文件（判断刷新间隔用） */
function readExisting() {
  try {
    if (!existsSync(OUT_FILE)) return null;
    return JSON.parse(readFileSync(OUT_FILE, "utf8"));
  } catch {
    return null;
  }
}

/**
 * 只看会影响页面显示的部分，用来判断数据是不是真的变了。
 * 两次定时任务之间价格通常不动，没必要每次都改文件、每次都发一次版。
 */
function contentSignature(payload) {
  return JSON.stringify({
    provinces: payload.provinces,
    cycle: payload.cycle,
    forecast: payload.forecast,
  });
}

const existing = readExisting();

const ageMinutes = existing?.fetchedAt
  ? (Date.now() - existing.fetchedAt) / 60000
  : Infinity;
if (!FORCE && ageMinutes < MIN_REFRESH_MINUTES) {
  console.log(
    `[oil-price] 数据是 ${Math.round(ageMinutes)} 分钟前抓的（阈值 ${MIN_REFRESH_MINUTES} 分钟），本次跳过`,
  );
  process.exit(0);
}

// ── 1. 基础价：公开发布的调价表 → 兜底 oilpulse-cn 快照 ────────────
let base = await fetchBaseFromTable();
if (!base) base = await fetchBaseFromBackup();
if (!base) {
  console.error("[oil-price] 基础价抓取失败（调价表和兜底源都不可用）");
  if (STRICT) {
    console.error("[oil-price] 严格模式：判定为失败，本次不写文件");
    process.exit(1);
  }
  process.exit(0);
}

const validationErrors = validateProvinces(base.provinces);
if (validationErrors.length) {
  console.error("[oil-price] 基础价校验不通过：");
  for (const error of validationErrors) console.error(`  - ${error}`);
  // 不合格的数据一律不写：写坏了，页面就会显示一份错的价格
  if (STRICT) {
    console.error("[oil-price] 严格模式：判定为失败，本次不写文件");
    process.exit(1);
  }
  process.exit(0);
}

// ── 2. 浮动数据：调价预测（每天 1 次）──────────────────────────────
const freshForecast = await fetchForecast();
if (!freshForecast) {
  console.warn("[oil-price] 预测接口没拿到数据，沿用已有的预测");
}
const forecast = freshForecast ?? existing?.forecast ?? null;

const prediction = forecast?.prediction ?? null;
const changePerTon =
  typeof prediction?.estimated_change_per_ton === "number"
    ? prediction.estimated_change_per_ton
    : null;
const nextAdjustDate =
  forecast?.next_adjust_date ?? existing?.cycle?.nextAdjustDate ?? null;

// ── 3. 周期状态 ────────────────────────────────────────────────────
/**
 * 「最近一次调价」从两处推断：
 *   1) 预测接口的「下次调价日」变了 → 上一次记下的那个日子就是刚发生的那一轮；
 *   2) 官方表里的数据日期比已知的调价日新 → 官方已经换到新一轮，以它为准。
 *
 * 只有主源（官方调价表）才带「这一轮调价是哪天」这个信息，
 * 兜底快照只知道自己是什么时候抓的，所以不参与这个判断。
 */
const officialDate = base.source === "qiyoujiage.cn" ? base.updatedAt : "";
let lastAdjustDate = existing?.cycle?.lastAdjustDate ?? "";
const previousNext = existing?.cycle?.nextAdjustDate ?? null;
if (previousNext && nextAdjustDate && previousNext !== nextAdjustDate) {
  lastAdjustDate = previousNext;
  console.log(
    `[oil-price] 下次调价日从 ${previousNext} 变成 ${nextAdjustDate}，最近一次调价记为 ${lastAdjustDate}`,
  );
}
if (officialDate && officialDate > lastAdjustDate) {
  lastAdjustDate = officialDate;
}
// 官方价还停在调价前（调价已经发生，公开的表还没刷新）→ 页面提示「新价待更新」
const pending = Boolean(
  officialDate && lastAdjustDate && officialDate < lastAdjustDate,
);

const cycle = {
  /** 本轮累计变化（元/吨），全国统一 */
  changePerTon,
  direction: prediction?.direction ?? existing?.cycle?.direction ?? null,
  /** 下次调价日 */
  nextAdjustDate,
  /** 下次调价生效时刻 */
  adjustAt: nextAdjustDate ? adjustMomentOf(nextAdjustDate) : 0,
  /** 最近一次调价日 */
  lastAdjustDate: lastAdjustDate || null,
  /** 最近一次调价生效时刻 */
  lastAdjustAt: lastAdjustDate ? adjustMomentOf(lastAdjustDate) : 0,
  /** 官方价还停在调价前 */
  pending,
};

// ── 4. 账号额度（只读、免费，排查用）────────────────────────────────
const usage = await fetchUsage();
if (usage) {
  writeFileSync(USAGE_FILE, JSON.stringify(usage, null, 2), "utf8");
  console.log(
    `[oil-price] 账号额度：今日已用 ${usage.todayCalls ?? "?"} 次，` +
      `试用剩余 ${usage.trialRemaining ?? "?"} 次，余额 ${usage.balanceYuan ?? "?"} 元`,
  );
}

// ── 5. 写文件 ──────────────────────────────────────────────────────
const payload = {
  province: PROVINCE,
  fetchedAt: Date.now(),
  /** 基础价来自哪儿，排查用 */
  source: base.source,
  cycle,
  provinces: base.provinces,
  forecast,
  /** 抓取脚本这一轮的结果，排查用 */
  lastRun: {
    at: Date.now(),
    source: base.source,
    provinceCount: Object.keys(base.provinces).length,
    quotaHit,
    authFailed,
    balanceExceeded,
    error: lastError,
    /** 额度快照（只放次数类信息，余额不进仓库） */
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

if (existing && contentSignature(existing) === contentSignature(payload)) {
  console.log("[oil-price] 数据没有变化，不改写文件");
} else {
  writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2), "utf8");
  console.log("[oil-price] 数据已写入 public/oil-price.json");
}

const current = base.provinces[PROVINCE];
const summary =
  current?.prices
    ?.filter((p) => p.type.startsWith("gasoline"))
    .map((p) => `${p.type.replace("gasoline_", "")}# ${p.price}`)
    .join("  ") ?? "";
console.log(
  `[oil-price] 基础价来源 ${base.source}，${Object.keys(base.provinces).length}/31 个省`,
);
console.log(`[oil-price] ${PROVINCE} ${summary || "-"}`);
console.log(
  `[oil-price] 预测：${
    prediction
      ? `${prediction.direction} ${prediction.estimated_change_per_ton} 元/吨`
      : "暂缺"
  }，下次调价 ${nextAdjustDate || "-"}`,
);
if (pending) {
  console.warn("[oil-price] 公开的调价表还停在调价前，页面会提示「新价待更新」");
}

// 严格模式：上游接口的鉴权/余额有问题时让任务变红。
// 基础价已经写进文件了，站点不会受影响，但浮动数据会一直是旧的，
// 不报出来的话这个状态会一直绿着、数据却一直不更新。
if (STRICT && (authFailed || balanceExceeded)) {
  console.error(
    "[oil-price] 严格模式：上游接口鉴权或余额有问题，本次刷新判定为失败",
  );
  process.exit(1);
}
