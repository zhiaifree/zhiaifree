/**
 * 今日油价（92# / 95# / 98# 汽油）
 *
 * 数据链路：
 *   GitHub Actions 跑 scripts/fetch-oil-price.mjs → public/oil-price.json → 提交回仓库
 *   浏览器读同源 /oil-price.json（不消耗上游配额，也没有跨域问题）
 *
 * 数据分层：
 *   基础价：各省公开发布的零售限价（发改委调价表），脚本不做任何推算，原值搬运。
 *   浮动数据：调价预测接口给的涨跌幅度和下次调价日（全国口径，各省通用）。
 *
 * 「预计调价后价格」= 当前官方价 + 接口给的每升幅度，每次都从当前官方价重算，不叠加。
 */

export const OIL_GRADES = ["92", "95", "98"] as const;

export type OilGrade = (typeof OIL_GRADES)[number];

/** 每吨汽油约合多少升（92# 密度 0.7344、95# 0.7410、98# 0.7435 g/cm³） */
const LITERS_PER_TON: Record<OilGrade, number> = {
  "92": 1361.7,
  "95": 1349.5,
  "98": 1344.9,
};

/** 数据文件里的一条价格 */
export interface RawPriceItem {
  name: string;
  /** gasoline_92 / gasoline_95 / gasoline_98 / diesel_0 … */
  type: string;
  price: number;
  unit: string;
}

/** 一个省的官方价 */
export interface RawProvincePrice {
  province: string;
  /** 官方价的生效日期 YYYY-MM-DD（公开调价表上的发布日） */
  update_date: string | null;
  /** 该省供应的各标号价格；当地不供应的标号不会出现在这里 */
  prices: RawPriceItem[];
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

/**
 * 周期状态（全国口径，各省通用）
 *
 * 「最近一次调价」由抓取脚本推断：预测接口的下次调价日变了，
 * 说明上一次记下的那个日子就是刚发生的那一轮；官方表的日期更晚时以官方为准。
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
  /** 最近一次调价日 YYYY-MM-DD */
  lastAdjustDate?: string | null;
  /** 最近一次调价生效时刻（时间戳） */
  lastAdjustAt?: number;
  /**
   * 官方价还停在调价前 → 页面提示「调价后新价待更新」。
   * 脚本比较的是「公开调价表的日期」和「最近一次调价日」，
   * 不用去猜上游缓存什么时候切换。
   */
  pending?: boolean;
}

/** public/oil-price.json 的结构 */
export interface RawOilFile {
  /** 默认省：访客不在国内、或查不到归属地时显示它 */
  province: string;
  /** 数据文件写入时间 */
  fetchedAt: number;
  /** 基础价来自哪儿（qiyoujiage.cn / oilpulse-cn），排查用 */
  source?: string;
  /** 全国各省的当前官方价 */
  provinces?: Record<string, RawProvincePrice>;
  /** 周期状态（全国口径的涨跌幅度和调价时间） */
  cycle?: RawCycle;
  /** 旧格式：单个省的快照 */
  price?: RawProvincePrice | null;
  /** 全国口径的调价预测，各省通用 */
  forecast: RawForecastPayload | null;
  /** 抓取脚本最后一轮的结果，排查用 */
  lastRun?: {
    at: number;
    source?: string;
    provinceCount?: number;
    /** 是否撞到上游额度 */
    quotaHit?: boolean;
    /** 是否鉴权失败 */
    authFailed?: boolean;
    /** 是否余额不足（要去充值） */
    balanceExceeded?: boolean;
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
   * 由抓取脚本给出（官方调价表的日期比最近一次调价日还早），
   * 这时「当前油价」不能当作新价展示，涨跌推算也要一并停用。
   */
  stale: boolean;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * 时间一律按北京时间口径算。
 *
 * 调价时刻是北京时间（"1月8日24时" = 北京时间 1月9日 0 点），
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

/** 把原始数据整理成卡片需要的结构 */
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

  // 「当前价是不是还停在调价前」由抓取脚本给出：
  // 它比较的是公开调价表的日期和最近一次调价日，不需要在这边猜缓存什么时候切换。
  const stale = Boolean(raw.cycle?.pending);

  // 涨跌幅度：周期状态里的（每天刷新一次）优先，没有就用预测接口的
  const officialPerTon =
    typeof raw.cycle?.changePerTon === "number" ? raw.cycle.changePerTon : null;
  const predictedPerTon =
    typeof prediction?.estimated_change_per_ton === "number"
      ? prediction.estimated_change_per_ton
      : null;

  let changePerTon: number | null = officialPerTon;
  let direction = raw.cycle?.direction ?? "待定";

  if (changePerTon === null && predictedPerTon !== null) {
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
  } else if (changePerTon !== null) {
    direction =
      changePerTon > 0 ? "上涨" : changePerTon < 0 ? "下跌" : "搁浅";
  }

  const grades = OIL_GRADES.map((grade) => {
    const item = priceData.prices?.find((p) => p.type === `gasoline_${grade}`);
    const price = item ? Number(item.price) : NaN;
    const hasPrice = !Number.isNaN(price);
    // 价格还停在调价前时，用它推算「调价后价格」没有意义
    // 每升变化先四舍五入到分：发改委公布的调整幅度就是按分公布的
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
    raw.cycle?.nextAdjustDate || raw.forecast?.next_adjust_date || "";
  // 倒计时自己按调价日算：上游给的 days_remaining 是它抓数据那天的值，
  // 数据文件一天才换一次，跨天后会差一天（今天该显示 12 天后却还写着 13 天后）
  const daysRemaining = nextAdjustDate
    ? daysUntil(nextAdjustDate)
    : typeof raw.forecast?.days_remaining === "number"
      ? raw.forecast.days_remaining
      : 0;

  return {
    province: priceData.province || province || raw.province,
    // 生效日期：公开调价表上的日期（这一轮调价是哪天）
    updateDate:
      priceData.update_date || formatIsoDate(new Date(raw.fetchedAt ?? Date.now())),
    // 兜底解析出来的日期如果已经过去，说明那条数据是旧的，就别显示了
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
