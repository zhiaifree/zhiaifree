# 数据来源与致谢

首页「Time zone」卡片背面的日语单词来自下面这些开源词库。它们都是 **CC BY-SA 4.0**，
再分发与改编需要保留出处，本仓库按同样协议使用这些数据。

## JLPT N2 词汇表（词条与等级）

- **Jonathan Waller's JLPT Resources**（CC BY）
  - 转换后的词表：[stephenmk/yomitan-jlpt-vocab](https://github.com/stephenmk/yomitan-jlpt-vocab)
  - `vendor/jlpt-vocab/term_meta_bank_2.json` 即 N2 词表，共 1856 条
  - 说明：JLPT 官方没有发布「必背词表」，Waller 这份是业界（Jomitan / Anki 生态）通用的事实标准

## 中文释义

- **jmdict-cn**（CC BY-SA 4.0）—— [zzhuxiaojun-glitch/jmdict-cn](https://github.com/zzhuxiaojun-glitch/jmdict-cn)
  - 在 JMdict 的英文释义基础上补了中文释义（LLM 生成 + 人工抽检）
  - 上游：[scriptin/jmdict-simplified](https://github.com/scriptin/jmdict-simplified)（CC BY-SA 4.0）

## 罗马字读音

- **JMdict**（CC BY-SA 4.0）—— [EDRDG](http://www.edrdg.org/jmdict/)
  - 词条读音与罗马字（`r_kana`）

## 重新生成

```bash
node scripts/build-n2-words.mjs <数据目录>
```

脚本会用上面三个源生成 `src/lib/japaneseWords.ts`。生成后请人工抽样核对中文释义。
