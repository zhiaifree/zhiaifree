/**
 * 今日油价（92# / 95# / 98# 汽油）
 *
 * 数据链路：
 *   构建期 scripts/fetch-oil-price.mjs 抓上游 → public/oil-price.json
 *   浏览器读同源 /oil-price.json（不消耗上游配额，也没有跨域问题）
 *
 * 上游接口：
 *   - 实时油价 POST https://v1.apizero.cn/api/oil-price     各省发改委零售限价
 *   - 调价预测 GET  https://v1.apizero.cn/api/oil-price-forecast?action=forecast
 *     依据国际原油实时行情测算「截至当前」的累计变化与涨跌方向
 *
 * 吨价 → 升价：按各标号汽油密度换算（1 吨 ≈ 升数），与发改委调价表口径一致。
 */

export const OIL_GRADES = ["92", "95", "98"] as const;

export type OilGrade = (typeof OIL_GRADES)[number];

/** 每吨汽油约合多少升（92# 密度 0.7344、95# 0.7410、98# 0.7435 g/cm³） */
const LITERS_PER_TON: Record<OilGrade, number> = {
  "92": 1361.7,
  "95": 1349.5,
  "98": 1344.9,
};

export interface RawPricePayload {
  province: string;
  /** 上游有时返回 null（缓存快照里没有这个字段），此时用抓取时间兜底 */
  update_date: string | null;
  prices: { name: string; type: string; price: number; unit: string }[];
  /**
   * 调价信息。上游在调价切换窗口里会把这两个字段置为 null，
   * 所以类型上必须允许 null，不能当成一定有值。
   */
  next_adjustment: string | null;
  forecast: string | null;
  /** 下一轮调价日（YYYY-MM-DD），上游可能直接给日期而不是文案 */
  next_adjust_date?: string | null;
  /** 本轮计价周期截至当前的累计变化（元/吨），官方口径 */
  estimated_change_per_ton?: number;
  /** 计价周期第几个工作日 */
  working_day?: number;
  /** 国际原油均价变化率（%） */
  change_rate?: number;
  change_rate_as_of?: string;
  crude_avg_usd?: number;
}

export interface RawForecastPayload {
  next_adjust_date: string;
  days_remaining: number;
  prediction: {
    direction: string;
    estimated_change_per_ton: number;
    estimated_change_per_liter: number;
    confidence: string;
    analysis: string;
  };
}

/** public/oil-price.json 的结构 */
export interface RawProvincePrice extends RawPricePayload {
  /** 这个省的数据是什么时候抓的 */
  fetchedAt?: number;
  /** 上游官方价（含抓取时已经发生的调价） */
  basePrices?: RawPricePayload["prices"];
  /** 官方价里已经包含了几次调价 */
  appliedCount?: number;
  /** 最近一次核对官方价的时间 */
  verifiedAt?: number;
  /** 推算出来的价还没和官方值核对过 */
  needsVerify?: boolean;
  /** 当前价格的生效日期（官方价日期 / 本地推算用到的调价日，取新的） */
  effectiveDate?: string;
}

/**
 * 周期状态（全国口径，各省通用）
 *
 * 上游一次只能查一个省、登录额度 20 次/天，31 个省没法每天全抓一遍。
 * 所以把「各省基准价」和「全国涨跌幅度」拆成两层：
 * 基准价低频刷新，调价时按全国幅度本地推算各省新价，
 * 幅度每天只花 1 次预测接口拿。
 */
export interface RawCycle {
  /** 本轮累计变化（元/吨），全国统一 */
  changePerTon?: number | null;
  /** 上涨 / 下跌 / 搁浅 / 待定 */
  direction?: string | null;
  /** 下次调价日 YYYY-MM-DD */
  nextAdjustDate?: string | null;
  /** 下次调价生效时刻（时间戳） */
  adjustAt?: number;
  /** 最新一轮调价还没能算出新价 → 页面提示「调价后新价待更新」 */
  pending?: boolean;
  /** 历次调价记录 */
  boundaries?: {
    adjustAt: number;
    perTon: number | null;
    byGrade?: Record<string, number> | null;
  }[];
}

export interface RawOilFile {
  /** 默认省：访客不在国内、或查不到归属地时显示它 */
  province: string;
  /** 数据文件写入时间 */
  fetchedAt: number;
  /** 全国各省的当前价，按需轮转刷新，没抓到的省不在里面 */
  provinces?: Record<string, RawProvincePrice>;
  /** 周期状态（全国口径的涨跌幅度和调价时间） */
  cycle?: RawCycle;
  /** 旧格式：单个省的快照（现在的数据是按省存进 provinces 的） */
  price?: RawPricePayload | null;
  /** 全国口径的调价预测，各省通用 */
  forecast: RawForecastPayload | null;
  /** 抓取脚本最后一轮的结果，排查用 */
  lastRun?: {
    at: number;
    /** 这轮核对成功几个省 */
    verified: number;
    /** 是否撞到上游额度 */
    quotaHit?: boolean;
    /** 是否鉴权失败 */
    authFailed?: boolean;
    /** 是否余额不足（要去充值） */
    balanceExceeded?: boolean;
    /** 今日调用预算用满了，这轮少核对了几个省 */
    dailyBudgetHit?: boolean;
    /** 今日还能再调多少次 */
    budgetLeft?: number;
    /** 最后一次失败的原因 */
    error?: string | null;
    /** 额度快照（次数类信息，余额不公开） */
    usage?: {
      todayCalls?: number | null;
      trialRemaining?: number | null;
      trialUsed?: number | null;
      plansRemaining?: number[];
    } | null;
  };
}

export interface OilGradePrice {
  grade: OilGrade;
  /** 当前零售价（元/升） */
  price: number;
  /** 截至当前的预计调整幅度（元/升），正数为上调 */
  change: number | null;
  /** 预计调价后的价格（元/升） */
  expected: number | null;
}

export interface OilSnapshot {
  province: string;
  /** 油价数据更新日期 YYYY-MM-DD */
  updateDate: string;
  /** 下次调价生效日期 YYYY-MM-DD */
  nextAdjustDate: string;
  /** 距调价生效剩余天数 */
  daysRemaining: number;
  /** 调价方向：上涨 / 下跌 / 搁浅 / 待定 */
  direction: string;
  /** 本轮累计变化（元/吨） */
  changePerTon: number | null;
  /**
   * 上游是否已经公布本轮变化率。
   * 新一轮计价周期刚开始时官方还没发布累计变化率，
   * 这时涨跌幅度和「调价后价格」是拿不到的，要明说而不是显示成「—」。
   */
  changePublished: boolean;
  grades: OilGradePrice[];
  /** 数据抓取时间戳 */
  fetchedAt: number;
  /**
   * 当前价格是否还停留在调价前。
   * 上游价格接口有缓存层，调价生效后的一段时间内仍返回上一轮的旧价格；
   * 这时「当前油价」不能当作新价展示，涨跌推算也要一并停用。
   */
  stale: boolean;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * 时间一律按北京时间口径算。
 *
 * 上游的调价时刻是北京时间（"1月8日24时" = 北京时间 1月9日 0 点），
 * 抓取脚本那边也统一按 UTC+8 算，两边必须对得上。
 * 国内不实行夏令时，偏移量是固定的，不需要按地区查时区。
 */
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 当前时刻对应的「北京时间」的 Date（用 getUTC* 取值就是北京时间的年月日时分） */
function cnNow(now: number = Date.now()): Date {
  return new Date(now + CN_OFFSET_MS);
}

/** 北京时间某个自然日 0 点对应的时间戳 */
function cnMidnight(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day) - CN_OFFSET_MS;
}

/** 从「下次油价10月29日24时调整」这类文案里抠出日期 */
function parseAdjustDate(text: string): string {
  const matched = /(\d{1,2})月(\d{1,2})日/.exec(text ?? "");
  if (!matched) return "";
  const year = cnNow().getUTCFullYear();
  const month = String(matched[1]).padStart(2, "0");
  const day = String(matched[2]).padStart(2, "0");
  // 文案里没有年份：12 月看到「1月8日」说的是下一年 1 月，年份要顺延
  const candidate = cnMidnight(Number(year), Number(month), Number(day));
  if (candidate - Date.now() < -180 * 86400000) {
    return `${year + 1}-${month}-${day}`;
  }
  return `${year}-${month}-${day}`;
}

/**
 * 解析「下次油价11月26日24时调整」里的调价时刻。
 * 「24时」= 当天结束，也就是次日 0 点。
 *
 * 文案里没有年份：12 月看到「1月8日」说的是下一年 1 月，年份必须顺延。
 * 早先按当前年份硬算，跨年那一轮会被当成「今年 1 月」（早过去了），
 * 于是新价格被误判成调价前的旧价，页面反而显示「调价后新价待更新」。
 */
function parseAdjustMoment(text: string): Date | null {
  const matched = /(\d{1,2})月(\d{1,2})日/.exec(text ?? "");
  if (!matched) return null;
  const year = cnNow().getUTCFullYear();
  const month = Number(matched[1]);
  const day = Number(matched[2]);

  const build = (y: number) => new Date(cnMidnight(y, month, day + 1));

  const moment = build(year);
  // 解析出来的时间点已经过去半年以上 → 文案说的是下一年
  if (moment.getTime() - Date.now() < -180 * 86400000) {
    return build(year + 1);
  }
  return moment;
}

/**
 * 判断上游给的「当前油价」是不是调价前的旧快照。
 *
 * 上游价格接口带缓存层：调价生效后的一段时间内，它仍会返回上一轮的旧价格，
 * 但 next_adjustment 文案已经指向下一个调价日。此时如果照单全收，
 * 页面就会一直显示调价前的价格 —— 正是线上出现过的现象。
 *
 * 判定依据：next_adjustment 指向的时刻已经过去（调价点已跨过，价格却还是旧的），
 * 或者它比预测接口给出的下一轮调价日更早（价格接口落后了一轮）。
 */
export function isStalePrice(
  price: RawPricePayload | null,
  forecast: RawForecastPayload | null,
  now: Date = new Date(),
): boolean {
  if (!price) return false;

  const moment = parseAdjustMoment(price.next_adjustment);
  if (moment && moment.getTime() <= now.getTime()) return true;

  const nextFromForecast = forecast?.next_adjust_date;
  if (moment && nextFromForecast) {
    const forecastMoment = new Date(`${nextFromForecast}T00:00:00`);
    if (
      !Number.isNaN(forecastMoment.getTime()) &&
      forecastMoment.getTime() > moment.getTime()
    ) {
      return true;
    }
  }

  return false;
}

/**
 * 距离某个日期还有几天。
 * 两个日期都按北京时间算：调价时刻是北京时间定的，
 * 拿访客所在时区的「今天」去减，海外访客会差一天。
 */
function daysUntil(iso: string): number {
  if (!iso) return 0;
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!matched) return 0;
  const target = cnMidnight(
    Number(matched[1]),
    Number(matched[2]),
    Number(matched[3]),
  );
  const now = cnNow();
  const today = cnMidnight(
    now.getUTCFullYear(),
    now.getUTCMonth() + 1,
    now.getUTCDate(),
  );
  return Math.round((target - today) / 86400000);
}

/** 兜底用抓取时间当「更新日期」，格式与上游的 YYYY-MM-DD 保持一致 */
function formatIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 把上游原始数据整理成卡片需要的结构 */
export function normalizeOilData(
  raw: RawOilFile | null,
  province = "",
): OilSnapshot | null {
  if (!raw) return null;

  // 取访客所在省的数据；没抓到就退回默认省，再退回旧格式的单省数据
  const table = raw.provinces ?? {};
  const priceData =
    (province && table[province]) || table[raw.province] || raw.price;
  if (!priceData) return null;

  const prediction = raw.forecast?.prediction;

  // 新模型里，「最新一轮调价是否已经算出新价」由周期状态决定：
  // 上游的价格接口在调价后还会缓存几小时旧价，靠各省自己判断会误报。
  // 旧格式（没有 cycle 字段）才走各省自己那份调价信息判断。
  const stale = raw.cycle
    ? Boolean(raw.cycle.pending)
    : isStalePrice(priceData, raw.forecast);

  // 两个来源，优先用更及时的那个：
  // 1) 周期状态里的 changePerTon —— 每天刷新一次，全国口径，最及时
  // 2) 价格接口里的 estimated_change_per_ton —— 各省各存一份，但只在核对那天才更新
  // 3) 预测接口的 estimated_change_per_ton —— 兜底
  const cyclePerTon =
    typeof raw.cycle?.changePerTon === "number"
      ? raw.cycle.changePerTon
      : null;
  const officialPerTon =
    cyclePerTon !== null
      ? cyclePerTon
      : typeof priceData.estimated_change_per_ton === "number"
        ? priceData.estimated_change_per_ton
        : null;
  const predictedPerTon =
    typeof prediction?.estimated_change_per_ton === "number"
      ? prediction.estimated_change_per_ton
      : null;

  let changePerTon: number | null = null;
  let direction = "待定";

  if (officialPerTon !== null) {
    changePerTon = officialPerTon;
    direction =
      officialPerTon > 0 ? "上涨" : officialPerTon < 0 ? "下跌" : "搁浅";
  } else if (predictedPerTon !== null) {
    const dir = prediction?.direction ?? "待定";
    const want = dir === "上涨" ? 1 : dir === "下跌" ? -1 : 0;
    // 预测接口偶尔正负号和描述对不上，以方向为准
    changePerTon =
      want === 0
        ? 0
        : Math.sign(predictedPerTon) === want
          ? predictedPerTon
          : -predictedPerTon;
    direction = dir;
  }

  const grades = OIL_GRADES.map((grade) => {
    const item = priceData.prices?.find((p) => p.type === `gasoline_${grade}`);
    const price = item ? Number(item.price) : NaN;
    const hasPrice = !Number.isNaN(price);
    // 价格还停在调价前时，用它推算「调价后价格」没有意义
    // 每升变化先四舍五入到分：发改委公布的调整幅度就是按分公布的，
    // 抓取脚本本地推算新价时用的也是这个口径，两边要对得上
    const change =
      stale || changePerTon === null || !hasPrice
        ? null
        : round2(changePerTon / LITERS_PER_TON[grade]);

    return {
      grade,
      price: hasPrice ? price : NaN,
      change,
      expected: change === null ? null : round2(price + change),
    };
  });

  const nextAdjustDate =
    raw.cycle?.nextAdjustDate ||
    raw.forecast?.next_adjust_date ||
    priceData.next_adjust_date ||
    parseAdjustDate(priceData.next_adjustment);
  // 倒计时自己按调价日算：上游给的 days_remaining 是它抓数据那天的值，
  // 数据文件一天才换一次，跨天后会差一天（今天该显示 12 天后却还写着 13 天后）
  const daysRemaining = nextAdjustDate
    ? daysUntil(nextAdjustDate)
    : typeof raw.forecast?.days_remaining === "number"
      ? raw.forecast.days_remaining
      : 0;

  return {
    province: priceData.province || province || raw.province,
    // 生效日期：官方价日期，和本地推算用到的最近一次调价日，取新的那个
    updateDate:
      priceData.effectiveDate ||
      priceData.update_date ||
      formatIsoDate(new Date(raw.fetchedAt ?? Date.now())),
    // 兜底解析出来的日期如果已经过去，说明那条文案是旧的，就别显示了
    nextAdjustDate: daysUntil(nextAdjustDate) < 0 ? "" : nextAdjustDate,
    daysRemaining,
    direction,
    changePerTon,
    changePublished: changePerTon !== null,
    grades,
    fetchedAt: raw.fetchedAt ?? Date.now(),
    stale,
  };
}

/** 读取同源的 oil-price.json 原始数据 */
export async function loadRawOilFile(url: string): Promise<RawOilFile | null> {
  try {
    // cache: "no-cache" = 每次都向服务器校验一次（命中就是 304，不传正文）。
    // 这个文件是独立于站点发布单独更新的（定时任务每天替换两次），
    // 不校验的话浏览器会按启发式缓存一直用旧文件，
    // 页面上就会显示上一轮的涨跌幅度。
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-cache",
    });
    if (!res.ok) return null;
    return (await res.json()) as RawOilFile;
  } catch {
    return null;
  }
}

export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return value.toFixed(2);
}

/** 预计调整幅度，如 ↓0.58 / ↑0.31 */
export function formatChange(change: number | null | undefined): string {
  if (change === null || change === undefined || Number.isNaN(change)) return "—";
  if (Math.abs(change) < 0.005) return "±0.00";
  return `${change > 0 ? "↑" : "↓"}${Math.abs(change).toFixed(2)}`;
}

/** 2026-10-29 → 10月29日 */
export function formatAdjustDate(iso: string): string {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!matched) return iso || "—";
  return `${Number(matched[2])}月${Number(matched[3])}日`;
}

/** 距调价生效的倒计时文案 */
export function formatCountdown(days: number): string {
  if (days <= 0) return "今晚";
  if (days === 1) return "明天";
  return `${days}天后`;
}

/** 涨跌配色：涨红跌绿 */
export function changeClass(change: number | null | undefined): string {
  // 涨跌色走主题变量：深色下用浅红/浅绿，浅色下换成深红/深绿才够对比度
  if (change === null || change === undefined || Number.isNaN(change))
    return "text-[color:var(--text-4)]";
  if (change > 0) return "text-[color:var(--rise)]";
  if (change < 0) return "text-[color:var(--fall)]";
  return "text-[color:var(--text-3)]";
}
