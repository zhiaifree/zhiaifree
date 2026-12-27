/**
 * 判断访客所在省份，用于「今日油价」卡片按省份显示基准油价。
 *
 * 思路：用浏览器的 IP 查一下归属地（api.ip.sb，开放 CORS、免费）。
 * - 在国内 → 换成对应省份，页面显示该省的基准油价
 * - 不在国内 / 查不到 / 服务挂了 → 返回 null，页面回退到默认省（江苏）
 *
 * 调价幅度（涨跌）是全国统一的，各省一样，所以只需要换「基准价」，
 * 预测部分沿用全国口径即可。
 *
 * 隐私：只会把访客的 IP 发给 api.ip.sb 这一家，且结果缓存在本地 24 小时，
 * 不会每次打开都查。查不到就按默认省显示，不会泄露给第三方。
 */

/** ISO 3166-2 中国省代码 → 省名 */
const PROVINCE_CODES: Record<string, string> = {
  BJ: "北京",
  TJ: "天津",
  HE: "河北",
  SX: "山西",
  NM: "内蒙古",
  LN: "辽宁",
  JL: "吉林",
  HL: "黑龙江",
  SH: "上海",
  JS: "江苏",
  ZJ: "浙江",
  AH: "安徽",
  FJ: "福建",
  JX: "江西",
  SD: "山东",
  HA: "河南",
  HB: "湖北",
  HN: "湖南",
  GD: "广东",
  GX: "广西",
  HI: "海南",
  CQ: "重庆",
  SC: "四川",
  GZ: "贵州",
  YN: "云南",
  XZ: "西藏",
  SN: "陕西",
  GS: "甘肃",
  QH: "青海",
  NX: "宁夏",
  XJ: "新疆",
};

/** 英文省名 → 省名（region_code 缺失时的兜底） */
const PROVINCE_NAMES: Record<string, string> = {
  beijing: "北京",
  tianjin: "天津",
  hebei: "河北",
  shanxi: "山西",
  neimenggu: "内蒙古",
  innermongolia: "内蒙古",
  liaoning: "辽宁",
  jilin: "吉林",
  heilongjiang: "黑龙江",
  shanghai: "上海",
  jiangsu: "江苏",
  zhejiang: "浙江",
  anhui: "安徽",
  fujian: "福建",
  jiangxi: "江西",
  shandong: "山东",
  henan: "河南",
  hubei: "湖北",
  hunan: "湖南",
  guangdong: "广东",
  guangxi: "广西",
  hainan: "海南",
  chongqing: "重庆",
  sichuan: "四川",
  guizhou: "贵州",
  yunnan: "云南",
  xizang: "西藏",
  tibet: "西藏",
  shaanxi: "陕西",
  gansu: "甘肃",
  qinghai: "青海",
  ningxia: "宁夏",
  xinjiang: "新疆",
};

const GEO_API = "https://api.ip.sb/geoip";
const CACHE_KEY = "oil-visitor-province";
/** 归属地缓存 24 小时，别每次打开都去问第三方 */
const CACHE_TTL = 24 * 60 * 60 * 1000;
const TIMEOUT = 4000;

interface GeoResult {
  country_code?: string;
  region?: string;
  region_code?: string;
}

/** 读缓存里的省份（同步，首屏就能用上，不用等接口） */
export function cachedProvince(): string | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const { province, at } = JSON.parse(raw) as {
      province: string | null;
      at: number;
    };
    if (!province) return null;
    return Date.now() - at < CACHE_TTL ? province : null;
  } catch {
    return null;
  }
}

function cacheProvince(province: string | null) {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ province, at: Date.now() }),
    );
  } catch {
    /* 隐私模式下 localStorage 可能不可用，忽略 */
  }
}

/** 把接口返回的归属地转成省名 */
function toProvince(data: GeoResult): string | null {
  if (data.country_code !== "CN") return null;

  const byCode = data.region_code
    ? PROVINCE_CODES[data.region_code.toUpperCase()]
    : undefined;
  if (byCode) return byCode;

  if (typeof data.region !== "string") return null;
  // 去掉 "Jiangsu Sheng" / "Guangdong Province" 这类后缀再匹配
  const key = data.region
    .replace(/\s*(Sheng|Province|City|Autonomous Region|Zizhiqu|Xinjiang)\s*$/i, "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return PROVINCE_NAMES[key] ?? null;
}

/**
 * 查访客所在省份。
 * 返回 null 表示「不在国内或查不到」，页面会用默认省。
 */
export async function detectVisitorProvince(): Promise<string | null> {
  const cached = cachedProvince();
  if (cached) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await fetch(GEO_API, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const province = toProvince((await res.json()) as GeoResult);
    cacheProvince(province);
    return province;
  } catch {
    // 查不到就按默认省显示，不影响页面
    return null;
  } finally {
    clearTimeout(timer);
  }
}
