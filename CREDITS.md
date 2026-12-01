# 数据来源与致谢

## 首页猫头（Mona）

首页 IntroCard 里那只跟随鼠标转头的猫，是 **GitHub 官方那只 Mona**：

- 模型 `public/mona/mona-smile.glb`、兜底图 `public/mona/fallback-monahead.webp`
  取自 [github.githubassets.com](https://github.githubassets.com/) 的公开资源，
  版权归 GitHub, Inc. 所有；这里仅作个人博客的展示用途。
- 自定义着色器（次表面散射、脸颊渐变、触手弯曲等）见 `src/lib/mona/shaders.ts`，
  是从 GitHub 首页打包产物 `landing-pages-*.js` 的模板字面量里原样抽取的，
  其中的 2D simplex noise 来自 [Ashima Arts](https://github.com/stegu/webgl-noise)（MIT License）。
- 交互逻辑（指针偏移 → 偏航/俯仰、作用半径、指数阻尼）同样是照 GitHub 的
  `MonaCanvas`（face 模式）移植的，取景方式为了适配卡片做了改动。

## 日语单词数据

首页「Time zone」卡片背面的日语单词来自下面这些开源词库。它们都是 **CC BY-SA 4.0**，
再分发与改编需要保留出处，本仓库按同样协议使用这些数据。

## JLPT 词汇表（词条与等级）

- **Jonathan Waller's JLPT Resources**（CC BY）
  - 转换后的词表：[stephenmk/yomitan-jlpt-vocab](https://github.com/stephenmk/yomitan-jlpt-vocab)
  - `vendor/jlpt-vocab/term_meta_bank_{5,4,3,2}.json` 即 N5～N2 词表：

    | 等级 | 文件 | 条数 |
    |------|------|------|
    | N5 | `term_meta_bank_5.json` | 705 |
    | N4 | `term_meta_bank_4.json` | 643 |
    | N3 | `term_meta_bank_3.json` | 1695 |
    | N2 | `term_meta_bank_2.json` | 1856 |
    | **合计** | | **4899** |

  - 说明：JLPT 官方自 2010 年起不再发布「必背词表」，Waller 这份是业界（Yomitan / Anki 生态）通用的事实标准

### 为什么收 N5～N2 全量

社区对「N2 词汇量」有两种口径：

- **N2 新增词**（N3→N2 的增量）：约 1750～2045 条
- **通过 N2 需要的累计词汇**（含 N5～N3 基础层）：约 6000 条

从零备考的话基础层同样要背，所以这里收四级全量 4899 条，每条都带 `level` 字段标明难度，
卡片上会把这个等级标在词条右上角。

去重按「词|读音」而不是只按词：`開く`（あく/ひらく）、`今日`（きょう/こんにち）这类
**同形不同读音**的词全部保留——读音辨析本身就是 N2 的考点。

## 中文释义

- **jmdict-cn**（CC BY-SA 4.0）—— [zzhuxiaojun-glitch/jmdict-cn](https://github.com/zzhuxiaojun-glitch/jmdict-cn)
  - 在 JMdict 的英文释义基础上补了中文释义（LLM 生成 + 人工抽检）
  - 上游：[scriptin/jmdict-simplified](https://github.com/scriptin/jmdict-simplified)（CC BY-SA 4.0）
- **Japanese-Chinese Thesaurus**（CC BY-SA 4.0）—— [lxl66566/Japanese-Chinese-thesaurus](https://github.com/lxl66566/Japanese-Chinese-thesaurus)
  - 作为补充源：`final.json`（按汉字查）、`nihongo.json`（按读音查）
  - 格式是「(あう) 动1 遭遇，碰上」，读音括号和词性标记需要清洗

## 罗马字读音

- **JMdict**（CC BY-SA 4.0）—— [EDRDG](http://www.edrdg.org/jmdict/)
  - 词条读音与罗马字（`r_kana`）

## 重新生成

```bash
node scripts/build-n2-words.mjs <数据目录>
```

脚本会用上面几个源生成 `src/lib/japaneseWords.ts`。生成后请人工抽样核对中文释义。

数据目录需要这些文件：

```
jmdict-cn/vendor/jlpt-vocab/term_meta_bank_{5,4,3,2}.json
jmdict-cn/data/jmdict-cn-{N5,N4,N3,N2,N1,untagged}.json
final.json
nihongo.json
```

## 手工兜底

少数词（敬语、俗语、片假名外来语）在几个源里都查不到中文释义，脚本里用
`MANUAL_MEANINGS` 手工补了一百多条。扩充词库时如果出现新的缺口，
补在这个表里，不要手改生成产物。
