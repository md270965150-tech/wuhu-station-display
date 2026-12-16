# 芜湖站 B30 · 1.17.0 公开源文件

这里有 **73 个原始源文件**。每个文件均从同一份 1.17.0 交付包中逐字节提取，保留原编码、换行和目录结构。另附 README 和 SHA-256 校验清单。**不是完整工程，不是 Chrome 安装包。**

- 语音：[请求与限流](native-voice-transport.js) · [首播与复播调度](voice-manager.js) · [时序证据](voice-evidence-export.js)
- 自检：[写入与淘汰](diagnostic-store.js) · [历史分卷](diagnostic-history.js) · [跨卷对账](diagnostic-review.js) · [导出界面](diagnostics-ui.js)
- 画面：[整点显示](screen-display.js) · [天气刷新](weather-refresh-engine.js) · [车辆事件](sse-reader.js)
- [逐版说明与验证边界](https://github.com/md270965150-tech/wuhu-station-display/blob/main/docs/history/1.15.0-to-1.17.0.md) · [公开项目首页](https://github.com/md270965150-tech/wuhu-station-display)

可在本目录用 shasum -a 256 -c SHA256SUMS.txt 核对原始文件。Windows 或其他环境也可按清单逐个核对 SHA-256。若检出时自动转换了换行，请用仓库提供的专用源码 ZIP 核验。

本目录遵循白名单，只选取适合公开的完整文件，不用伪造配置代替缺失项。现场配置、包含鉴权信息的播放器与语音桥接实现、含配置的诊断文件、私有模板、二进制程序、音频、字体、主题及预警素材均不在此范围。未附现场日志、车牌记录、缓存和测试截图。源码公开范围不改变原有权利归属。
