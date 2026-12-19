# B30 插件逐版索引

[项目首页](../../README.md) · [交付物与源码下载](../VERSIONS.md) · [验证记录](../VALIDATION.md) · [下一步核验](../ROADMAP.md)

**0.1.0 至 1.18.0，共 125 个有记录的插件版本号。** 按版本号倒序，包含早期原型、并行支线和历史候选，并非 125 次现场部署。同号修订并在同一行；未找到依据的编号不补写，语音引擎和本机服务自身的版本不另计。早期“原记录”链接固定到整理前的文档行，避免后续更新造成错位。

[1.15.0 到 1.18.0](#from-1-15-0)　·　[1.9.8 到 1.14.8](#from-1-9-8)　·　[1.9.0 到 1.9.7](#from-1-9-0)　·　[1.8.0 到 1.8.9](#from-1-8-0)　·　[1.7.0 到 1.7.12](#from-1-7-0)　·　[1.0.0 到 1.6.9](#from-1-0-0)　·　[0.1.0 到 0.9.0](#from-0-1-0)

**近期容易混淆的区别：** 1.17.2 保留未获许可的任务，1.17.3 主要补预警图，1.17.4 才处理获准后的二次断流。1.17.5 改的是轮播，1.17.6 只给符合条件的低温冰冻蓝色预警加双语提示。1.18.0 覆盖 45 类图示，另处理播报交接和诊断导出。公开源码 ZIP 不是安装包。

<a name="from-1-15-0"></a>

## 1.15.0 到 1.18.0 · 主题、低配置运行、分层诊断与多预警

| 插件版本 | 这一版改了什么 | 记录 |
| --- | --- | --- |
| 1.18.0 | 下一辆已备好时合并相邻写入；新增简报，完整诊断包压缩单独计时。区分天气过期与断网，覆盖 45 类预警。 | [详解](1.18.0.md) · [源文件](../../src/1.18.0/) |
| 1.17.6 | 只对符合条件的低温冰冻蓝色预警增加站内双语示意，保留官方文字及原有轮播。 | [详解](1.17.6.md) · [源文件](../../src/1.17.6/) |
| 1.17.5 | 有效预警轮流占主位，旁边保留其他重要条目；同地区同灾种单独更新或解除，跨日仍有效的继续展示。 | [详解](1.17.5.md) · [源文件](../../src/1.17.5/) |
| 1.17.4 | 获准后又断流，须有两份一致的未播证据且原播放器空闲才能重试。区分过期、页数限制和名单不可用。 | [详解](1.17.4.md) · [源文件](../../src/1.17.4/) |
| 1.17.3 | **测试版本**。识别带地名、更新或变更字样的预警标题。原图加载失败时显示备用图形，单独记录图标结果。 | [详解](1.17.3.md) · [源文件](../../src/1.17.3/) |
| 1.17.2 | **中间候选**。首播尚未获准发声时断流，保留原任务。重连后必须有完整名单确认同一趟车仍在原区。 | [详解](1.17.2.md) · [源文件](../../src/1.17.2/) |
| 1.17.1 | 长停顿后在开播前重查许可，阻止过期任务沿用旧授权排音。 | [详解](1.17.1.md) · [源文件](../../src/1.17.1/) |
| 1.17.0 | 推迟语音缓存容量盘点，处理限流退让；天气整点衔接；自检历史分卷、跨卷对账。 | [分版说明](1.15.0-to-1.17.0.md) · [源文件](../../src/1.17.0/) |
| 1.16.3 | 页面和数据帧一起长时间停住时，不把这段停顿算成正常心跳间隔。 | [分版说明](1.15.0-to-1.17.0.md) |
| 1.16.2 | 浏览器漏发网络恢复通知时，活动页面主动重试连接，不再只等通知。 | [分版说明](1.15.0-to-1.17.0.md) |
| 1.16.1 | 离场时撤销已排程但尚未开始的语音，避免车辆离开后响起第一句。 | [分版说明](1.15.0-to-1.17.0.md) |
| 1.16.0 | 加强事件来源、在场名单、同牌再次入场和迟到回执核验，降低长期运行与导出负担。 | [分版说明](1.15.0-to-1.17.0.md) |
| 1.15.2 | 优化节日背景素材大小。这里缩小的是安装包，不代表语音排队缩短。 | [分版说明](1.15.0-to-1.17.0.md) |
| 1.15.1 | 调整首播调度和天气缺项显示，按地下车库候车、行李和穿行车道等场景改写提醒。 | [分版说明](1.15.0-to-1.17.0.md) |
| 1.15.0 | 增加 11 幅节日背景和对应出行提示，除夕与春节分别展示；保留预警优先。 | [分版说明](1.15.0-to-1.17.0.md) |

<a name="from-1-9-8"></a>

## 1.9.8 到 1.14.8 · 授时、缓存、天气与首播

| 插件版本 | 这一版改了什么 | 记录 |
| --- | --- | --- |
| 1.14.8 | 分离首播授权与普通日志写入；积压时优先处理未播车辆，修正跨区后返回的误去重。 | [分版说明](1.9.8-to-1.14.8.md) · [源文件](../../src/1.14.8/) |
| 1.14.7 | 预警图标优先读本地资源，收录 42 类、168 张图；是否生效仍由预警信息决定。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.14.6 | 仅调整预警状态下的图标大小、颜色、文字顺序与日夜底色。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.14.5 | 处理校时后官方 AQI 请求被判时间异常的问题，改善数据恢复与诊断记录。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.14.4 | 复核超时后才到的同车同区缓存，分开判断本地预读和联网故障，优化前后车交接。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.14.3 | 修正安徽省官方空气质量小时报中芜湖数据的识别，不用 PM2.5 替代 AQI。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.14.2 | 处理播报阻塞，按入场趟次对账，区分没入队、没开播、开播后没有结束证据。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.14.1 | 基础天气、空气指标和官方 AQI 分开刷新，先显示有效项，单独记录失败与恢复。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.14.0 | 让车辆列表和底栏对齐；增加天气指标、分级配色和适合昼夜的提示。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.13.0 | 把排队、查缓存、联网生成、开播和结束分段记录，支持本机合并导出诊断。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.12.0 | 调整天气分栏，取消没有车辆的空行横线，扩大本机语音缓存。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.11.0 | 等前车播放时，为下一顺位的首播任务优先查本地音频，未命中再尝试联网备音。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.7 | 移除北京时间与连接状态后的矩形底色和阴影，保留文字和状态提示。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.6 | 从旧包恢复主题原图及校验信息，不再使用前一版二次压缩后的素材。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.5 | 按入场先后排车，新到的放在下方；首屏时间和天气并行加载。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.4 | 一侧车辆正在等重试或复播间隔时，允许另一侧已就绪的车先播，减少空等。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.3 | 增加播报异常留证，记录排队、重试和存储超时阶段；留证本身不等于恢复声音。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.2 | 区分播放许可写入失败和真实离场，避免某轮临时保存失败直接丢掉下一轮。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.1 | 按首次收到有效入场消息时的联网北京时间计时；天气有独立的恢复状态。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.10.0 | 优化新闻轮播，刷新时不重置正在阅读的新闻，保留乘车提示。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.9.9 | 恢复乘客看到的原版到场时间话术，撤下“已接收”“盒子时间”等技术词。 | [分版说明](1.9.8-to-1.14.8.md) |
| 1.9.8 | 处理场站设备时间偏快或偏慢，避免仅因时钟偏差丢弃明确的实时入场事件。 | [分版说明](1.9.8-to-1.14.8.md) |

<a name="from-1-9-0"></a>

## 1.9.0 到 1.9.7 · 恢复、主题与按趟排查

| 插件版本 | 这一版改了什么 | 记录 |
| --- | --- | --- |
| 1.9.7 | 替换失效栏目，保留原新闻筛选规则。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.9.4-to-1.9.7.md?plain=1#L98) |
| 1.9.6 | 内存压力与播报恢复一起处理。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.9.4-to-1.9.7.md?plain=1#L41) |
| 1.9.5 | 把“每次入场”作为诊断对象。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.9.4-to-1.9.7.md?plain=1#L15) |
| 1.9.4 | 先保留现场证据，区分漏播与等待。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.9.4-to-1.9.7.md?plain=1#L7) |
| 1.9.3 | 补齐5套纪念日，扩展至41套。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/README.md?plain=1#L2192) |
| 1.9.2 | 36套年度主题作为独立资源层。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/README.md?plain=1#L2182) |
| 1.9.1 | 展示候选 WIP、C1 与 C2，有不同阶段的验证记录；不是三次独立正式发布。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.9.0-and-candidates.md?plain=1#L123) |
| 1.9.0 | 从首播等待排查转向消息与恢复可靠性（同号修订 R1 合并列示） | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.9.0-and-candidates.md?plain=1#L9) |

<a name="from-1-8-0"></a>

## 1.8.0 到 1.8.9 · SSE 事件、离场和播报次序

| 插件版本 | 这一版改了什么 | 记录 |
| --- | --- | --- |
| 1.8.9 | 取消无任务可播的轮次预留，先选可播分区，再照顾区内首轮。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L253) |
| 1.8.8 | 强化逐遍交替与两行新闻，随后重新面对首播等待。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L221) |
| 1.8.7 | 超过页数先收完整句，真实离场以450毫秒渐出收声。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L197) |
| 1.8.6 | 从两路车辆来源收敛为仅SSE，取消断线DOM回退。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L171) |
| 1.8.5 | 继续补重复播放保护，但不能据此宣布双来源问题已解决。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L151) |
| 1.8.4 | 用现场Excel和多层日志拆解B区兜底，不把所有失败归给网络。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L115) |
| 1.8.3 | 从“设了五遍”走向可核验的分区轮播。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L83) |
| 1.8.2 | 给最近语音记录补上A/B区，减少排查歧义。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L61) |
| 1.8.1 | 把厂家“关闭”、实际离场、合成成功和播放完成分开。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L37) |
| 1.8.0 | 让新车提示、车辆记录与语音用量形成可核对口径。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.8.0-to-1.8.9.md?plain=1#L9) |

<a name="from-1-7-0"></a>

## 1.7.0 到 1.7.12 · 资讯、分页、分区语音与记录

| 插件版本 | 这一版改了什么 | 记录 |
| --- | --- | --- |
| 1.7.12 | 从原始字节修新闻编码，再阻止坏标题进入轮播。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L404) |
| 1.7.11 | 根据现场排查报告归并重复离场，同时保留无法证明的异常。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L368) |
| 1.7.10 | 只改显示分支，并把Excel问题送入可验证的证据链。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L328) |
| 1.7.9 | 把“能生成”推进到“能安装”，同时修复记录整批处理（含 R2） | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L284) |
| 1.7.8 | 新闻尾页按剩余阅读量缩短，避免两个字等十二秒。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L248) |
| 1.7.7 | 沿用当前大屏基线，把B区接回经过验证的R8 Native路线。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L212) |
| 1.7.6 | 高峰停止B区播报，并让自然语音失败暴露真实阶段。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L178) |
| 1.7.5 | 修复HTTP页面的采集初始化兼容问题，并隔离记录故障。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L144) |
| 1.7.4 | 从“现场显示”扩展为可审计的车辆进出记录与每日Excel。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L105) |
| 1.7.3 | 补上B区自然语音，同时把新车提醒重新融入正常列表。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L73) |
| 1.7.2 | 把A、B区播报次数变成可独立调整的现场参数。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L41) |
| 1.7.1 | 先稳住五秒阅读窗口，切断车辆变化对分页的抢占。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-1.7.1-to-1.7.12.md?plain=1#L9) |
| 1.7.0 | 信源保留，重点转向选稿、时效和被打断后的续读。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L733) |

<a name="from-1-0-0"></a>

## 1.0.0 到 1.6.9 · 两区展示和语音服务

| 插件版本 | 这一版改了什么 | 记录 |
| --- | --- | --- |
| 1.6.9 | 屏显车辆已经到场，文案必须推动上车。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L705) |
| 1.6.8 | 以85寸现场阅读校准字号，恢复整条内容进度。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L675) |
| 1.6.7 | 把“没有预警”也做成完整的常态界面。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L653) |
| 1.6.6 | 天气与新闻分层，预警图标必须对应真实灾种。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L629) |
| 1.6.5 | 把皖B范围贯彻到列表、聚焦、离场与语音。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L605) |
| 1.6.4 | 回收无播报空白，而不是继续往空白里填装饰。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L581) |
| 1.6.3 | 选定“播报聚焦”，让可读性与诊断同时落地。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L555) |
| 1.6.2 | 用真实声音决定聚焦时长，更新改走浏览器。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L529) |
| 1.6.1 | 安装卡住不能简单归因于Chrome没关。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L503) |
| 1.6.0 | 纠正容量误读，把增强插件改造成双区公众屏。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L473) |
| 1.5.6 | 保留已有语音基础，修正“未来降雨”的时间口径。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L447) |
| 1.5.5 | 短文案与统一参考时钟，交付增加小型覆盖补丁。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L428) |
| 1.5.4 | 修跨午夜与去重，也修正测试对象和验收措辞。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L404) |
| 1.5.3 | 离场取消必须指向同一辆车、同一区和同一趟。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L384) |
| 1.5.2 | 根目录加载修复与同号R8最终整合。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L368) |
| 1.5.1 | A区五轮与旧重复语音库剔除。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L360) |
| 1.5.0 | 清理重装、PS5.1与完整安装器。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L352) |
| 1.4.3 | Service Worker到Native Host链路根因修复。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L344) |
| 1.4.2 | PowerShell BOM及入口编码修复。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L336) |
| 1.4.1 | Native消息帧与管道修复。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L328) |
| 1.4.0 | Native Messaging与固定扩展身份。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L320) |
| 1.3.2 | 可见语音诊断。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L312) |
| 1.3.1 | 本机回环访问权限修复。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L304) |
| 1.3.0 | 连续整句与A区三轮错峰。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L296) |
| 1.2.0 | 名单外联网语音与缓存。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L288) |
| 1.1.0 | 权威要闻分级。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L280) |
| 1.0.0 | 7,512条本地自然语音。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L256) |

<a name="from-0-1-0"></a>

## 0.1.0 到 0.9.0 · 早期原型与展示支线

| 插件版本 | 这一版改了什么 | 记录 |
| --- | --- | --- |
| 0.9.0 | SSE实时车辆语音原型。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L248) |
| 0.7.3 | 自适应大预警展示（并行支线） | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L272) |
| 0.7.2 | 紧凑预警展示（并行支线） | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L264) |
| 0.7.1 | 天气预警放大。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L240) |
| 0.7.0 | 全屏监控与记录。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L232) |
| 0.6.9 | 自动全屏。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L224) |
| 0.6.8 | 首个Stable直接安装版。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L216) |
| 0.6.7 | 通宵稳定化收口。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L208) |
| 0.6.6 | 数据源/展示迭代。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L200) |
| 0.6.5 | 数据源/展示迭代。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L192) |
| 0.6.4 | 数据源/展示迭代。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L184) |
| 0.6.3 | 数据源/展示迭代。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L176) |
| 0.6.2 | 数据源/展示迭代。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L168) |
| 0.6.1 | 数据源/展示迭代。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L160) |
| 0.6.0 | 数据源/展示稳定化。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L152) |
| 0.5.7 | 0.5系列收口。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L144) |
| 0.5.6 | 直接安装适配。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L136) |
| 0.5.5 | 直接安装适配。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L128) |
| 0.5.4 | 直接安装适配。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L120) |
| 0.5.3 | 预警/资讯迭代；另有Direct包。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L112) |
| 0.5.2 | 预警/资讯迭代。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L104) |
| 0.5.1 | 预警与资讯体系。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L96) |
| 0.4.3 | 新闻适配收口。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L88) |
| 0.4.2 | 新闻适配。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L80) |
| 0.4.1 | 新闻适配。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L72) |
| 0.4.0 | 权威新闻初版。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L64) |
| 0.3.0 | 可编辑、可拖放公告。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L56) |
| 0.1.2 | 原型细节修正。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L48) |
| 0.1.1 | 原型细节修正。原记录未细分本版独有的缺陷和测试。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L40) |
| 0.1.0 | 首个天气叠加。 | [原记录](https://github.com/md270965150-tech/wuhu-station-display/blob/ff627a5f19ed765c9d04a43ec6c487ee2cfa5459/docs/history/detailed-early-to-1.7.0.md?plain=1#L32) |
