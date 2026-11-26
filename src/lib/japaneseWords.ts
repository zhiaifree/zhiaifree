/**
 * 首页「Time zone」卡片背面的每日日语单词。
 *
 * 需求是「每天随机换六个单词」，这里刻意不接外部接口：
 * 上游额度按天计，接接口只会多一个会挂的依赖。
 * 改成用日期当种子在本地词库里抽，同一天内所有人看到的都一样，
 * 过了零点自动换一组。
 */

export interface JapaneseWord {
  /** 写法：汉字或假名 */
  word: string;
  /** 平假名读音 */
  kana: string;
  /** 罗马字读音 */
  romaji: string;
  /** 中文释义 */
  meaning: string;
}

/** 词库：每天从中抽 6 个，条目越多轮换越久 */
export const JAPANESE_WORDS: JapaneseWord[] = [
  // 自然
  { word: "水", kana: "みず", romaji: "mizu", meaning: "水" },
  { word: "火", kana: "ひ", romaji: "hi", meaning: "火" },
  { word: "山", kana: "やま", romaji: "yama", meaning: "山" },
  { word: "川", kana: "かわ", romaji: "kawa", meaning: "河流" },
  { word: "海", kana: "うみ", romaji: "umi", meaning: "大海" },
  { word: "空", kana: "そら", romaji: "sora", meaning: "天空" },
  { word: "風", kana: "かぜ", romaji: "kaze", meaning: "风" },
  { word: "雨", kana: "あめ", romaji: "ame", meaning: "雨" },
  { word: "雪", kana: "ゆき", romaji: "yuki", meaning: "雪" },
  { word: "雲", kana: "くも", romaji: "kumo", meaning: "云" },
  { word: "虹", kana: "にじ", romaji: "niji", meaning: "彩虹" },
  { word: "星", kana: "ほし", romaji: "hoshi", meaning: "星星" },
  { word: "月", kana: "つき", romaji: "tsuki", meaning: "月亮" },
  { word: "太陽", kana: "たいよう", romaji: "taiyou", meaning: "太阳" },
  { word: "花", kana: "はな", romaji: "hana", meaning: "花" },
  { word: "桜", kana: "さくら", romaji: "sakura", meaning: "樱花" },
  { word: "木", kana: "き", romaji: "ki", meaning: "树木" },
  { word: "森", kana: "もり", romaji: "mori", meaning: "森林" },
  { word: "葉", kana: "は", romaji: "ha", meaning: "树叶" },
  { word: "種", kana: "たね", romaji: "tane", meaning: "种子" },
  { word: "空気", kana: "くうき", romaji: "kuuki", meaning: "空气" },

  // 动物
  { word: "犬", kana: "いぬ", romaji: "inu", meaning: "狗" },
  { word: "猫", kana: "ねこ", romaji: "neko", meaning: "猫" },
  { word: "鳥", kana: "とり", romaji: "tori", meaning: "鸟" },
  { word: "魚", kana: "さかな", romaji: "sakana", meaning: "鱼" },
  { word: "虫", kana: "むし", romaji: "mushi", meaning: "昆虫" },
  { word: "象", kana: "ぞう", romaji: "zou", meaning: "大象" },
  { word: "馬", kana: "うま", romaji: "uma", meaning: "马" },
  { word: "牛", kana: "うし", romaji: "ushi", meaning: "牛" },
  { word: "豚", kana: "ぶた", romaji: "buta", meaning: "猪" },
  { word: "羊", kana: "ひつじ", romaji: "hitsuji", meaning: "绵羊" },
  { word: "虎", kana: "とら", romaji: "tora", meaning: "老虎" },
  { word: "熊", kana: "くま", romaji: "kuma", meaning: "熊" },
  { word: "兎", kana: "うさぎ", romaji: "usagi", meaning: "兔子" },
  { word: "蛇", kana: "へび", romaji: "hebi", meaning: "蛇" },
  { word: "蝶", kana: "ちょう", romaji: "chou", meaning: "蝴蝶" },

  // 人
  { word: "家族", kana: "かぞく", romaji: "kazoku", meaning: "家人" },
  { word: "友達", kana: "ともだち", romaji: "tomodachi", meaning: "朋友" },
  { word: "子供", kana: "こども", romaji: "kodomo", meaning: "小孩" },
  { word: "父", kana: "ちち", romaji: "chichi", meaning: "父亲" },
  { word: "母", kana: "はは", romaji: "haha", meaning: "母亲" },
  { word: "名前", kana: "なまえ", romaji: "naime", meaning: "名字" },
  { word: "先生", kana: "せんせい", romaji: "sensei", meaning: "老师" },
  { word: "学生", kana: "がくせい", romaji: "gakusei", meaning: "学生" },
  { word: "写真家", kana: "しゃしんか", romaji: "shashinka", meaning: "摄影师" },
  { word: "心", kana: "こころ", romaji: "kokoro", meaning: "心" },
  { word: "夢", kana: "ゆめ", romaji: "yume", meaning: "梦想" },
  { word: "手", kana: "て", romaji: "te", meaning: "手" },
  { word: "目", kana: "め", romaji: "me", meaning: "眼睛" },

  // 城市与出行
  { word: "学校", kana: "がっこう", romaji: "gakkou", meaning: "学校" },
  { word: "仕事", kana: "しごと", romaji: "shigoto", meaning: "工作" },
  { word: "会社", kana: "かいしゃ", romaji: "kaisha", meaning: "公司" },
  { word: "家", kana: "いえ", romaji: "ie", meaning: "家" },
  { word: "部屋", kana: "へや", romaji: "heya", meaning: "房间" },
  { word: "車", kana: "くるま", romaji: "kuruma", meaning: "汽车" },
  { word: "電車", kana: "でんしゃ", romaji: "densha", meaning: "电车" },
  { word: "駅", kana: "えき", romaji: "eki", meaning: "车站" },
  { word: "自転車", kana: "じてんしゃ", romaji: "jitensha", meaning: "自行车" },
  { word: "飛行機", kana: "ひこうき", romaji: "hikouki", meaning: "飞机" },
  { word: "船", kana: "ふね", romaji: "fune", meaning: "船" },
  { word: "道路", kana: "どうろ", romaji: "doro", meaning: "道路" },
  { word: "病院", kana: "びょういん", romaji: "byouin", meaning: "医院" },
  { word: "銀行", kana: "ぎんこう", romaji: "ginkou", meaning: "银行" },
  { word: "郵便局", kana: "ゆうびんきょく", romaji: "yuubinkyoku", meaning: "邮局" },
  { word: "公園", kana: "こうえん", romaji: "kouen", meaning: "公园" },
  { word: "図書館", kana: "としょかん", romaji: "toshokan", meaning: "图书馆" },
  { word: "美術館", kana: "びじゅつかん", romaji: "bijutsukan", meaning: "美术馆" },
  { word: "コンビニ", kana: "コンビニ", romaji: "konbini", meaning: "便利店" },
  { word: "レストラン", kana: "レストラン", romaji: "resutoran", meaning: "餐厅" },
  { word: "旅行", kana: "りょこう", romaji: "ryokou", meaning: "旅行" },

  // 物品与文化
  { word: "本", kana: "ほん", romaji: "hon", meaning: "书" },
  { word: "新聞", kana: "しんぶん", romaji: "shinbun", meaning: "报纸" },
  { word: "雑誌", kana: "ざっし", romaji: "zasshi", meaning: "杂志" },
  { word: "辞書", kana: "じしょ", romaji: "jisho", meaning: "词典" },
  { word: "音楽", kana: "おんがく", romaji: "ongaku", meaning: "音乐" },
  { word: "音楽会", kana: "おんがくかい", romaji: "ongakukai", meaning: "音乐会" },
  { word: "映画", kana: "えいが", romaji: "eiga", meaning: "电影" },
  { word: "写真", kana: "しゃしん", romaji: "shashin", meaning: "照片" },
  { word: "絵", kana: "え", romaji: "e", meaning: "画" },
  { word: "歌", kana: "うた", romaji: "uta", meaning: "歌" },
  { word: "音", kana: "おと", romaji: "oto", meaning: "声音" },
  { word: "料理", kana: "りょうり", romaji: "ryouri", meaning: "料理" },
  { word: "お茶", kana: "おちゃ", romaji: "ocha", meaning: "茶" },
  { word: "コーヒー", kana: "コーヒー", romaji: "koohii", meaning: "咖啡" },
  { word: "牛乳", kana: "ぎゅうにゅう", romaji: "gyuunyuu", meaning: "牛奶" },
  { word: "パン", kana: "パン", romaji: "pan", meaning: "面包" },
  { word: "果物", kana: "くだもの", romaji: "kudamono", meaning: "水果" },
  { word: "りんご", kana: "りんご", romaji: "ringo", meaning: "苹果" },
  { word: "カメラ", kana: "カメラ", romaji: "kamera", meaning: "相机" },
  { word: "テレビ", kana: "テレビ", romaji: "terebi", meaning: "电视" },
  { word: "パソコン", kana: "パソコン", romaji: "pasokon", meaning: "电脑" },
  { word: "スマートフォン", kana: "スマートフォン", romaji: "suma-tohon", meaning: "智能手机" },
  { word: "窓", kana: "まど", romaji: "mado", meaning: "窗户" },
  { word: "椅子", kana: "いす", romaji: "isu", meaning: "椅子" },
  { word: "机", kana: "つくえ", romaji: "tsukue", meaning: "桌子" },
  { word: "鍵", kana: "かぎ", romaji: "kagi", meaning: "钥匙" },
  { word: "時計", kana: "とけい", romaji: "tokei", meaning: "时钟" },
  { word: "鞄", kana: "かばん", romaji: "kaban", meaning: "皮包" },
  { word: "傘", kana: "かさ", romaji: "kasa", meaning: "雨伞" },
  { word: "帽子", kana: "ぼうし", romaji: "boushi", meaning: "帽子" },
  { word: "靴", kana: "くつ", romaji: "kutsu", meaning: "鞋子" },
  { word: "服", kana: "ふく", romaji: "fuku", meaning: "衣服" },
  { word: "お金", kana: "おかね", romaji: "okane", meaning: "钱" },

  // 时间
  { word: "時間", kana: "じかん", romaji: "jikan", meaning: "时间" },
  { word: "分", kana: "ふん", romaji: "fun", meaning: "分钟" },
  { word: "今日", kana: "きょう", romaji: "kyou", meaning: "今天" },
  { word: "明日", kana: "あした", romaji: "ashita", meaning: "明天" },
  { word: "昨日", kana: "きのう", romaji: "kinou", meaning: "昨天" },
  { word: "朝", kana: "あさ", romaji: "asa", meaning: "早晨" },
  { word: "夜", kana: "よる", romaji: "yoru", meaning: "夜晚" },
  { word: "朝ご飯", kana: "あさごはん", romaji: "asagohan", meaning: "早餐" },
  { word: "晩ご飯", kana: "ばんごはん", romaji: "bangohan", meaning: "晚餐" },
  { word: "毎日", kana: "まいにち", romaji: "mainichi", meaning: "每天" },
  { word: "誕生日", kana: "たんじょうび", romaji: "tanjoubi", meaning: "生日" },
  { word: "世界", kana: "せかい", romaji: "sekai", meaning: "世界" },
  { word: "未来", kana: "みらい", romaji: "mirai", meaning: "未来" },
  { word: "季節", kana: "きせつ", romaji: "kisetsu", meaning: "季节" },
  { word: "春", kana: "はる", romaji: "haru", meaning: "春天" },
  { word: "夏", kana: "なつ", romaji: "natsu", meaning: "夏天" },
  { word: "秋", kana: "あき", romaji: "aki", meaning: "秋天" },
  { word: "冬", kana: "ふゆ", romaji: "fuyu", meaning: "冬天" },
  { word: "日曜日", kana: "にちようび", romaji: "nichiyobi", meaning: "星期日" },
  { word: "月曜日", kana: "げつようび", romaji: "getsuyoubi", meaning: "星期一" },
  { word: "火曜日", kana: "かようび", romaji: "kayoubi", meaning: "星期二" },
  { word: "水曜日", kana: "すいようび", romaji: "suiyoubi", meaning: "星期三" },
  { word: "木曜日", kana: "もくようび", romaji: "mokuyoubi", meaning: "星期四" },
  { word: "金曜日", kana: "きんようび", romaji: "kinyoubi", meaning: "星期五" },
  { word: "土曜日", kana: "どようび", romaji: "doyobi", meaning: "星期六" },

  // 性质
  { word: "白", kana: "しろ", romaji: "shiro", meaning: "白色" },
  { word: "赤", kana: "あか", romaji: "aka", meaning: "红色" },
  { word: "青", kana: "あお", romaji: "ao", meaning: "蓝色" },
  { word: "緑", kana: "みどり", romaji: "midori", meaning: "绿色" },
  { word: "大きい", kana: "おおきい", romaji: "ookii", meaning: "大的" },
  { word: "小さい", kana: "ちいさい", romaji: "chiisai", meaning: "小的" },
  { word: "新しい", kana: "あたらしい", romaji: "atarashii", meaning: "新的" },
  { word: "古い", kana: "ふるい", romaji: "furui", meaning: "旧的" },
  { word: "高い", kana: "たかい", romaji: "takai", meaning: "高的、贵的" },
  { word: "安い", kana: "やすい", romaji: "yasui", meaning: "便宜的" },
  { word: "暑い", kana: "あつい", romaji: "atsui", meaning: "炎热的" },
  { word: "寒い", kana: "さむい", romaji: "samui", meaning: "寒冷的" },
  { word: "忙しい", kana: "いそがしい", romaji: "isogashii", meaning: "忙碌的" },
  { word: "楽しい", kana: "たのしい", romaji: "tanoshii", meaning: "快乐的" },
  { word: "静か", kana: "しずか", romaji: "shizuka", meaning: "安静的" },
  { word: "元気", kana: "げんき", romaji: "genki", meaning: "精神好" },
  { word: "好き", kana: "すき", romaji: "suki", meaning: "喜欢" },
  { word: "嫌い", kana: "きらい", romaji: "kirai", meaning: "讨厌" },
  { word: "美しい", kana: "うつくしい", romaji: "utsukushii", meaning: "美丽的" },
  { word: "便利", kana: "べんり", romaji: "benri", meaning: "方便" },
  { word: "大切", kana: "たいせつ", romaji: "taisetsu", meaning: "重要" },
  { word: "挨拶", kana: "あいさつ", romaji: "aisatsu", meaning: "打招呼" },

  // 常用语
  { word: "おはよう", kana: "おはよう", romaji: "ohayou", meaning: "早上好" },
  { word: "こんにちは", kana: "こんにちは", romaji: "konnichiwa", meaning: "你好" },
  { word: "ありがとう", kana: "ありがとう", romaji: "arigatou", meaning: "谢谢" },
  { word: "さようなら", kana: "さようなら", romaji: "sayounara", meaning: "再见" },
  { word: "おやすみ", kana: "おやすみ", romaji: "oyasumi", meaning: "晚安" },
  { word: "いただきます", kana: "いただきます", romaji: "itadakimasu", meaning: "我开动了" },
  { word: "ごちそうさま", kana: "ごちそうさま", romaji: "gochisousama", meaning: "我吃好了" },
];

/**
 * 取上海时区的日期键（YYYY-MM-DD）。
 * 卡片上的时钟用的也是 Asia/Shanghai，用同一个时区才不会
 * 「页面已经翻篇、时钟还没翻篇」。
 */
export function shanghaiDateKey(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** FNV-1a：把日期键变成一个稳定的种子 */
function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** mulberry32：种子固定就固定的小随机数发生器 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 按日期抽词：同一天内结果固定，跨过零点自动换一组。
 * 用部分 Fisher-Yates：只洗前 count 个位置就够，不用整份洗。
 */
export function pickDailyWords(date: Date, count = 6): JapaneseWord[] {
  const random = createRandom(hashSeed(shanghaiDateKey(date)));
  const pool = [...JAPANESE_WORDS];

  for (let i = 0; i < count && i < pool.length; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  return pool.slice(0, count);
}
