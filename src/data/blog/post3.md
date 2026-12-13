---
title: "Java"
description: "在junit测试中发现部分jar包无效"
pubDate: 2026-12-01
category: "后端"
draft: false
---

# 出现的问题

在进行junit测试过程中，正常写完测试代码，发现无法进行测试，很不解。

# 解决的办法及原因分析

发现项目pom文件依赖了junit4的同时还依赖了junit5，我在测试代码中混用了两者，老项目的坑。要确认junit的版本。<br>
`**junit4: import org.junit.Test;**`<br>
`**junit5: import org.junit.jupiter.api.Test;**`
