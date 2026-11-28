/**
 * 生成 src/lib/japaneseWords.ts —— JLPT 词汇表（N5～N2 全量）
 *
 * 词源（都在本地生成，不接外部接口）：
 *   - 词表：Jonathan Waller 的 JLPT 词表（Yomitan / Anki 生态通用标准）
 *     来源：stephenmk/yomitan-jlpt-vocab 的 vendor/jlpt-vocab/term_meta_bank_{5,4,3,2}.json
 *     N5=705 / N4=643 / N3=1695 / N2=1856，合计 4899 条
 *   - 中文释义：jmdict-cn（JMdict 中文化版本）
 *     来源：zzhuxiaojun-glitch/jmdict-cn 的 data/jmdict-cn-*.json
 *   - 罗马字：由假名读音按 Hepburn 转写规则生成（见 kanaToRomaji）
 *
 * 为什么是 N5～N2 而不是只有 N2：
 *   JLPT 官方自 2010 年起不再发布词表，「N2 词汇量」有多种口径——
 *   N2 新增词约 1750～2045，但通过 N2 需要的累计词汇约 6000（含 N5～N3）。
 *   备考 N2 的人如果从零开始，基础层（N5/N4/N3）同样要背，所以这里收全量。
 *
 * 用法：
 *   node scripts/build-n2-words.mjs <数据目录>
 *
 * 数据目录需要这些文件：
 *   jmdict-cn/vendor/jlpt-vocab/term_meta_bank_{5,4,3,2}.json
 *   jmdict-cn/data/jmdict-cn-{N5,N4,N3,N2,N1,untagged}.json
 *   final.json / nihongo.json   （可选，补充中文释义）
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("用法：node scripts/build-n2-words.mjs <数据目录>");
  process.exit(1);
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

/** 归一化：去掉空白和间隔号，避免「漢字+读音」对不上 */
const norm = (s) => (s || "").replace(/[\s　]+/g, "").replace(/[・･]/g, "");

/* ------------------------------------------------------------------ *
 * 1. 假名 → 罗马字（Hepburn）
 *
 * JMdict / EDICT 的 XML 里其实不带罗马字，Yomitan 之类工具也是自己转的，
 * 这里按同一套规则实现：拗音合并、促音（っ）把后一个辅音重复一次、
 * ん 在元音/y 前加撇号、长音符（ー）写成连字符。
 * ------------------------------------------------------------------ */

/** 单个假名的读音 */
const KANA_BASE = {
  あ: "a", い: "i", う: "u", え: "e", お: "o",
  か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to",
  だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no",
  は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
  ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
  ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo",
  や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro",
  わ: "wa", ゐ: "wi", ゑ: "we", を: "wo",
  ん: "n", ゔ: "vu",
  ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o",
};

/** 两个假名组成的读音（拗音、外来语专用组合） */
const KANA_PAIR = {
  きゃ: "kya", きゅ: "kyu", きょ: "kyo",
  ぎゃ: "gya", ぎゅ: "gyu", ぎょ: "gyo",
  しゃ: "sha", しゅ: "shu", しょ: "sho",
  じゃ: "ja", じゅ: "ju", じょ: "jo",
  ちゃ: "cha", ちゅ: "chu", ちょ: "cho",
  だゃ: "dya", だゅ: "dyu", だょ: "dyo",
  にゃ: "nya", にゅ: "nyu", にょ: "nyo",
  ひゃ: "hya", ひゅ: "hyu", ひょ: "hyo",
  びゃ: "bya", びゅ: "byu", びょ: "byo",
  ぴゃ: "pya", ぴゅ: "pyu", ぴょ: "pyo",
  みゃ: "mya", みゅ: "myu", みょ: "myo",
  りゃ: "rya", りゅ: "ryu", りょ: "ryo",
  ふぁ: "fa", ふぃ: "fi", ふぇ: "fe", ふぉ: "fo",
  うぃ: "wi", うぇ: "we", うぉ: "wo",
  ゔぁ: "va", ゔぃ: "vi", ゔぇ: "ve", ゔぉ: "vo",
  つぁ: "tsa", つぃ: "tsi", つぇ: "tse", つぉ: "tso",
  てぃ: "ti", でぃ: "di",
  とぉ: "to", とぅ: "tu", どぅ: "du",
  ちぇ: "che", しぇ: "she", じぇ: "je",
  ちぃ: "chi", しぃ: "shi", じぃ: "ji",
};

/** 可以被促音重复的辅音（ん 除外，っん 不重复） */
const DOUBLABLE = /[bcdfghjklmpqrstvwxyz]/;

function kanaToRomaji(kana) {
  // 片假名先转成平假名，后面统一按平假名表处理
  const hira = kana.replace(/[\u30a1-\u30f6]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0x60)
  );

  // 先切成「读音单元」
  const units = [];
  let i = 0;
  while (i < hira.length) {
    const pair = hira.slice(i, i + 2);
    if (KANA_PAIR[pair]) {
      units.push({ r: KANA_PAIR[pair] });
      i += 2;
      continue;
    }
    const one = hira[i];
    if (one === "っ") units.push({ sokuon: true });
    else if (one === "ん") units.push({ hatsuon: true });
    else if (one === "ー") units.push({ r: "-" });
    else if (KANA_BASE[one] !== undefined) units.push({ r: KANA_BASE[one] });
    else units.push({ r: one }); // 生僻字符原样留着，别静悄悄丢掉
    i += 1;
  }

  // 促音：把后一个单元的首辅音重复一次
  for (let k = 0; k < units.length; k++) {
    if (!units[k].sokuon) continue;
    const next = units[k + 1];
    if (next && next.r) {
      units[k].r = DOUBLABLE.test(next.r[0]) ? next.r[0] : "";
    }
  }

  // ん：后接元音或 y 时加撇号（かんい → kan'i）
  for (let k = 0; k < units.length; k++) {
    if (!units[k].hatsuon) continue;
    units[k].r = "n";
    const next = units[k + 1];
    if (next && next.r && /[aiueoy]/.test(next.r[0])) units[k].r = "n'";
  }

  return units.map((u) => u.r || "").join("");
}

/* ------------------------------------------------------------------ *
 * 2. 中文释义：jmdict-cn 全量 + 两个补充词库
 * ------------------------------------------------------------------ */

/**
 * 从 jmdict-cn 的 senses_zh 里取中文释义。
 *
 * 只取第一条义项（就是最常用的那个意思），但第一条太短时把第二条也带上。
 * 不限长度的话，「ジャーナリスト」会变成「记者；编辑；通讯员」，在卡片窄列里
 * 能撑到三行，把六个词挤出卡片，所以这里给个长度上限。
 */
const MEANING_MAX_CHARS = 6;

/**
 * 释义太长时按义项截断，尽量保留完整的义项而不是从中间砍断。
 * 第一义项（最常用的那个意思）永远完整保留。
 */
function capMeaning(text) {
  const parts = text.split("；");
  let out = parts[0];
  if (out.length > MEANING_MAX_CHARS) return out;
  for (const part of parts.slice(1)) {
    if (`${out}；${part}`.length > MEANING_MAX_CHARS) break;
    out = `${out}；${part}`;
  }
  return out;
}

function pickZhGloss(sensesZh) {
  if (!Array.isArray(sensesZh) || !sensesZh.length) return null;
  const glosses = (sensesZh[0].glosses || []).filter(Boolean);
  if (!glosses.length) return null;
  return capMeaning(glosses.join("；"));
}

function buildChineseIndex(cnDir, fallbackDir) {
  const byKR = new Map();
  const byK = new Map();
  const byR = new Map();

  for (const lv of ["N5", "N4", "N3", "N2", "N1", "untagged"]) {
    let entries;
    try {
      entries = readJson(join(cnDir, `data/jmdict-cn-${lv}.json`));
    } catch {
      continue;
    }

    for (const e of entries) {
      if (!e) continue;
      const zh = pickZhGloss(e.senses_zh);
      if (!zh) continue;

      const kanji = (e.kanji || []).map((k) => k.text).find((t) => /[\u4e00-\u9fff]/.test(t));
      const kana = (e.kana || []).map((k) => k.text).find((t) => /[\u3040-\u30ff]/.test(t));
      if (!kana) continue;

      if (kanji) {
        const key = `${norm(kanji)}|${norm(kana)}`;
        if (!byKR.has(key)) byKR.set(key, zh);
        if (!byK.has(norm(kanji))) byK.set(norm(kanji), zh);
      }
      if (!byR.has(norm(kana))) byR.set(norm(kana), zh);
    }
  }

  // 补充词库（lxl66566/Japanese-Chinese-thesaurus）：
  // 它的释义长这样 —— 「(あう) 动1 遭遇，碰上」「⓪【副·ナ形】不凑巧，遗憾」，
  // 读音括号、词性标记、义项序号都要洗掉，只留中文。
  const POS =
    "名词|动词|副词|形容词|形容动词|惯用语|连词|数词|代词|介词|感叹词|助词|前缀|后缀|接尾词|接头词|补助动词|补助词|前接|后接|名|动|副|形|感|数|自|他|连|前|后|语|叹|归|接";

  const clean = (raw) => {
    if (typeof raw !== "string") return null;
    let s = raw.trim();
    s = s.replace(/^[(（][^)）]*[)）]\s*/, ""); // 去掉开头的读音括号
    s = s.replace(new RegExp(`^(?:${POS})\\d?\\s+`), ""); // 去掉词性标记
    s = s.replace(/【[^】]*】\s*/g, ""); // 去掉词性块
    s = s.replace(/[⓪①②③④⑤]\s*/g, ""); // 去掉义项序号
    s = s.replace(/．/g, "；"); // 那个词库用全角句点分隔义项
    s = s.replace(/，/g, "；"); // 逗号也统一成「；」，卡片上几条词标点才一致
    s = s.trim();
    // 还剩假名说明这条释义没解析干净，当作没有
    if (!s || /[\u3040-\u30ff]/.test(s)) return null;
    return capMeaning(s);
  };

  for (const [file, map] of [
    ["final.json", byK],
    ["nihongo.json", byR],
  ]) {
    try {
      const obj = readJson(join(fallbackDir, file));
      for (const [k, v] of Object.entries(obj)) {
        const zh = clean(v);
        if (!zh) continue;
        const key = norm(k);
        if (!map.has(key)) map.set(key, zh);
      }
    } catch {
      /* 没这个文件就跳过 */
    }
  }

  return { byKR, byK, byR };
}

/* ------------------------------------------------------------------ *
 * 3. 人工兜底：几个源里没翻到的词
 * ------------------------------------------------------------------ */

const MANUAL_MEANINGS = {
  アイディア: "创意；构想",
  あくまで: "终究；完全",
  あちらこちら: "各处；到处",
  あぶる: "烤；烧",
  あおや: "青芽；嫩叶",
  いってまいります: "我去上班了（敬语）",
  羨む: "羡慕",
  うんと: "更加；非常",
  オーバーコート: "大衣",
  おおよそ: "大约；大致",
  お掛け下さい: "请挂电话",
  元気でね: "要保重哦",
  御手洗: "厕所",
  叔母さん: "婶母；小姑",
  お待ちどおさま: "让您久等了",
  齧る: "啃；咬",
  加速度: "加速度",
  形容動詞: "形容动词",
  激増: "激增；剧增",
  こうして: "这样；如此一来",
  こちらこそ: "我才要（谢谢您）",
  言付ける: "叮嘱；拜托",
  此間: "最近；前些日子",
  堪える: "忍受；忍耐",
  逆さま: "颠倒；相反",
  一昨昨日: "前天",
  仕上がる: "完成；做好",
  しゃぶる: "含在嘴里吸",
  順々: "接连不断；一个接一个",
  すれ違う: "擦肩而过",
  先々月: "上上个月",
  先々週: "上上周",
  そうっと: "轻轻地；悄悄",
  その頃: "那时；当时",
  その為: "因此；所以",
  存ずる: "知道；认为",
  茶色い: "茶色的",
  直流: "直流",
  通ずる: "通过；通行",
  繋げる: "连接；接上",
  同格: "同格",
  どうぞ宜しく: "请多关照",
  通りかかる: "路过；顺便",
  どきどき: "心怦怦跳；忐忑",
  なだらか: "流畅；和缓",
  何々: "某某；某事",
  にこにこ: "笑眯眯；和颜悦色",
  捩る: "拧；扭",
  バイバイ: "再见；拜拜",
  はきはき: "爽快；干脆",
  話し中: "谈话中",
  ぴかぴか: "亮晶晶；闪闪发亮",
  ぴたり: "恰到好处；正合",
  ひっくり返す: "翻过来；打翻",
  無沙汰: "久违；别来无恙",
  坊や: "小鬼；小伙计",
  襤褸: "破衣烂衫",
  店屋: "店铺",
  面倒臭い: "麻烦；费事",
  やっ付ける: "狠狠干；拼命做",
  破く: "弄破；撕开",
  洋品店: "百货商店",
  養分: "养分",
  レクリェーション: "娱乐；消遣",
  炙る: "烤；炙",
  焙る: "焙；烘烤",
  言いつける: "吩咐；命令",
  囓る: "啃；咬",
  噛る: "咬；嚼",
  嚙る: "咬；嚼",
  一昨々日: "前天",
  其の為: "因此；所以",
  其のため: "因此；所以",
  お待ち遠様: "让您久等了",
  お気毒に: "谢谢您的关心",
  おかけ下さい: "请挂电话",
  お目出度い: "可喜；恭喜",
  通り掛かる: "路过；顺便",
  話中: "谈话中",
  ｘ: "叉；错号",

  // ↓ N5～N3 扩充时新出现的缺口：敬语、俗语、片假名外来语为主
  伯父さん: "叔叔；舅舅",
  叔父さん: "叔叔；舅舅",
  小父さん: "叔叔；舅舅",
  伯母さん: "婶母；小姑",
  じゃ: "是（断定语气）",
  ラジオカセット: "盒式录音机",
  アッ: "啊（突然发出的声音）",
  お出でになる: "出来；出席（敬语）",
  お見舞い: "探望；慰问",
  降り出す: "开始下雨；下起（雪）",
  リポート: "报告；报道",
  泳ぎ方: "游泳的方法；泳姿",
  お互い: "彼此；互相",
  お目に掛かる: "有幸拜见；被看到",
  御免なさい: "对不起；不好意思",
  ご免なさい: "对不起；不好意思",
  其れと: "而且；再说",
  ド: "鸣响（警报声）",
  はあ: "是（应答声）",
};

/* ------------------------------------------------------------------ *
 * 4. 组装
 * ------------------------------------------------------------------ */

const cnDir = join(dataDir, "jmdict-cn");

console.log("解析中文释义…");
const zhIdx = buildChineseIndex(cnDir, dataDir);
console.log(
  `  中文索引：KR ${zhIdx.byKR.size} / K ${zhIdx.byK.size} / R ${zhIdx.byR.size}`
);

/**
 * 官方词表：N5～N2 四级全量。
 *
 * 顺序按难度从低到高（N5 → N2），这样生成出来的文件本身也是从简单到难排列的。
 * 去重按「词|读音」而不是只按词：像 開く（あく/ひらく）、今日（きょう/こんにち）
 * 这种同形不同读音的词必须都留着——读音辨析本身就是 N2 的考点。
 */
const BANK_FILES = [
  ["N5", "term_meta_bank_5.json"],
  ["N4", "term_meta_bank_4.json"],
  ["N3", "term_meta_bank_3.json"],
  ["N2", "term_meta_bank_2.json"],
];

const all = [];
const seenKeys = new Set();
for (const [level, file] of BANK_FILES) {
  const bank = readJson(join(cnDir, "vendor/jlpt-vocab", file));
  const items = bank.map(([word, , info]) => ({ word, reading: info.reading }));
  const before = all.length;
  for (const item of items) {
    const key = `${norm(item.word)}|${norm(item.reading)}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    all.push({ ...item, level });
  }
  console.log(`${level} 词条：${items.length}（去重后新增 ${all.length - before}）`);
}
console.log(`合计词条：${all.length}`);

const rows = [];
const missing = [];

for (const item of all) {
  const word = item.word.trim();
  const kana = item.reading.trim();
  const kw = norm(word);
  const kr = norm(kana);

  const meaning =
    zhIdx.byKR.get(`${kw}|${kr}`) ||
    zhIdx.byK.get(kw) ||
    zhIdx.byR.get(kr) ||
    MANUAL_MEANINGS[word] ||
    MANUAL_MEANINGS[kana] ||
    null;

  if (!meaning) missing.push(`${word}[${kana}](${item.level})`);

  rows.push({
    word,
    kana,
    romaji: kanaToRomaji(kana),
    meaning,
    level: item.level,
  });
}

console.log(`缺中文：${missing.length}`);
if (missing.length) console.log(missing.join(" "));

// 罗马字自检：结果里不该还剩假名
const badRomaji = rows.filter((r) => /[\u3040-\u30ff]/.test(r.romaji));
console.log(`罗马字残留假名：${badRomaji.length}`);
if (badRomaji.length) {
  console.log(badRomaji.map((r) => `${r.word}[${r.kana}]→${r.romaji}`).join(" "));
}

/* ------------------------------------------------------------------ *
 * 5. 写出 src/lib/japaneseWords.ts
 * ------------------------------------------------------------------ */

const usable = rows.filter((r) => r.meaning && r.romaji);
console.log(`可用词条：${usable.length} / ${rows.length}`);

if (!usable.length) {
  console.error("没有可用词条，不写文件（数据源可能没准备好）");
  process.exit(1);
}

const body = usable
  .map((r) => {
    const meaning = r.meaning.replace(/[|\n\r]/g, " ").trim();
    return `${r.word}|${r.kana}|${r.romaji}|${meaning}|${r.level}`;
  })
  .join("\n");

const levelCounts = usable.reduce((acc, r) => {
  acc[r.level] = (acc[r.level] || 0) + 1;
  return acc;
}, {});
const levelSummary = ["N5", "N4", "N3", "N2"]
  .map((l) => `${l}=${levelCounts[l] || 0}`)
  .join(" / ");

const out = `/**
 * JLPT 词汇表（N5～N2 全量，${usable.length} 条）。
 *
 * 分级：${levelSummary}
 *
 * 词源：
 *   - 词表：Jonathan Waller 的 JLPT 词表（Yomitan / Anki 生态通用标准）
 *   - 中文释义：jmdict-cn（JMdict 中文化版本）
 *   - 罗马字：由假名按 Hepburn 规则转写
 *
 * 为什么收 N5～N2 全量：
 *   JLPT 官方自 2010 年起不再发布词表。N2 新增词约 1750～2045 条，
 *   但通过 N2 需要累计约 6000 词（含 N5～N3 的基础层）。
 *   从零备考的话基础层同样要背，所以四级全收。
 *
 * 这份数据由 scripts/build-n2-words.mjs 生成，不要手改。
 * 数据源均为 CC BY-SA 4.0，使用与再分发请保留出处：
 *   - https://github.com/stephenmk/yomitan-jlpt-vocab
 *   - https://github.com/zzhuxiaojun-glitch/jmdict-cn
 *   - http://www.edrdg.org/jmdict/
 *
 * 词库放在本地，不接外部接口：上游额度按天计，接接口只会多一个会挂的依赖。
 * 卡片每次翻到背面就重新抽一组，所以这组词是「随翻随变」的。
 */

export type JlptLevel = "N5" | "N4" | "N3" | "N2";

export interface JapaneseWord {
  /** 写法：汉字或假名 */
  word: string;
  /** 平假名读音 */
  kana: string;
  /** 罗马字读音 */
  romaji: string;
  /** 中文释义 */
  meaning: string;
  /** 该词所属的 JLPT 等级 */
  level: JlptLevel;
}

// 一行一条，字段用 | 分隔，比对象字面量省一大半体积
const RAW = \`
${body}
\`.trim();

/** 词库：每次从中抽 6 个，条目越多轮换越久 */
export const JAPANESE_WORDS: JapaneseWord[] = RAW.split("\\n").map((line) => {
  const [word, kana, romaji, meaning, level] = line.split("|");
  return { word, kana, romaji, meaning, level: level as JlptLevel };
});

/**
 * 随机抽 count 个词：每次调用结果都不一样。
 * 卡片每次翻到背面就重新抽一组，所以这组词是「随翻随变」的。
 *
 * 用部分 Fisher-Yates：只洗前 count 个位置就够，不用整份洗。
 */
export function pickRandomWords(count = 6): JapaneseWord[] {
  const pool = [...JAPANESE_WORDS];

  for (let i = 0; i < count && i < pool.length; i++) {
    const j = i + Math.floor(Math.random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  return pool.slice(0, count);
}
`;

const outPath = join(process.cwd(), "src/lib/japaneseWords.ts");
writeFileSync(outPath, out, "utf8");
console.log(`已写出 ${outPath}`);

// 抽样打印，方便人工核对
console.log("\n---- 抽样 30 条 ----");
for (const r of usable.filter(() => Math.random() < 0.02).slice(0, 30)) {
  console.log(`${r.word}  ${r.kana}  ${r.romaji}  ${r.meaning}`);
}
