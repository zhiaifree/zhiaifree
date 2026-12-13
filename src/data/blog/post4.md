---
title: "Aws"
description: "lambda函数使用过程中发现请求体格式不对"
pubDate: 2026-12-02
category: "后端"
draft: false
---

# 出现的问题

在测试aws提供的lambda函数的过程中，发现写的测试文件通过json.load(event.body["id"])来json格式化body里面的请求信息失败，我的请求消息又是标准的json格式，没感觉有什么问题，然后顺着报错信息修改了请求体，把body里面的属性整个转义后传递过去，发现是可以的，大为震惊，有点颠覆了我的认知，不理解为什么会是这么怪异的格式。

# 解决的办法及原因分析

发现**aws**的**api gatway**把请求的body信息重新包装了，原本的json内的信息直接当做字符串包装进去**event.body**里面，这个只针对**post请求**。
