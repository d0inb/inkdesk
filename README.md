# InkDesk · 笔迹排版台

把自己的笔迹做成可复用的单线字库，在 A4 页面上排版，再导出 SVG。可以直接输入文字，也可以沿用 PDF 或 DOCX 的分页与文字位置。首次打开时字库和文稿为空，采字、排版和导出都可以在本机完成。

![InkDesk 空白字库版界面，左侧调整书写风格，右侧预览 A4 页面](docs/preview.png)

## 从一行字开始

1. 点「采集笔迹」，用鼠标或触控笔写几个字，也可以从手写照片中逐字框选。一个字可以保留多种写法。
2. 在「自由排版」里输入刚收录的字。橙色标记表示字库还缺这个字，点它就能补录。
3. 用「单行试笔」检查字形和线宽，再调整字高、间距、页边距和随机变化范围。点「选字」可单独移动或缩放字符。
4. 点「导出 SVG」保存矢量路径。需要分段书写时，选择「行间分段」，程序会在行与行之间找一条贯穿纸面的空隙。

若要录入整篇文章，可以先导入文档，再按缺字生成 A4 采字纸。每页最多 120 格。按原尺寸打印，写好后拍下完整纸面，保留四角黑色定位块，再按编号导入照片并逐格核对。详见[使用指南](docs/guide.txt)。

## 构建 Windows 桌面版

需要 Windows x64、64 位 PowerShell 7、.NET Framework 4.8、Node.js 22.13 或更新版本及 npm。运行桌面程序和自检还需要 [Microsoft Edge WebView2 常青版运行时](https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/#download)。

在仓库根目录打开 PowerShell，运行一条命令即可构建并自检。

```powershell
.\Build.ps1 -SelfTest
```

首次构建会从 npm 安装锁定版本的 PDF.js，从 NuGet 获取 WebView2 SDK，并校验 SDK 包哈希和 DLL 签名。脚本调用系统自带的 x64 C# 编译器，检查嵌入程序的页面与前端构建结果一致。只需构建时可省略 `-SelfTest`，也可以运行 `npm run build`。

运行 `dist\InkDesk.exe`，请保留同目录的 DLL、使用指南和许可文件。要在另一台电脑使用，请复制整个 `dist` 文件夹。构建缓存和自检资料位于 `build`，无需分发。

### 只开发前端

```sh
npm ci --omit=optional --ignore-scripts
npm test
npm run build:web
```

用较新版本的 Edge 或 Chrome 打开 `build/index.html` 可以试用采字、排版和 SVG 导出。浏览器与桌面程序使用不同的本地存储，迁移时请导出备份。直接读取 DOCX、设备配对和局域网传卡需要 Windows 桌面版。

## 支持的输入与输出

| 功能 | 用法和边界 |
| --- | --- |
| 自由排版 | 输入、粘贴或导入 TXT。保留正文、字库、随机编号和排版参数，就能复现同一组笔迹。 |
| 按页排版 | 导入有文字层的 PDF，单个文件最多 100 MB、300 页。扫描件请先做文字识别。默认只输出文字笔迹，图片和表格线不随笔迹导出。 |
| Word 文档 | 桌面版通过本机安装的 Microsoft Word 转换 DOCX，单个文件最多 24 MB。使用其他编辑器时，可先导出带文字层的 PDF。 |
| 字库 | 「只导入笔迹」可以从字库、文稿备份或带 `glyphs` 的单线 JSON 合并写法，跳过重复轨迹并保留当前正文。导入上限为 32 MB。 |
| 备份 | 「保存备份」同时保留文稿、排版和自建笔迹。「打开文稿备份」会替换当前内容。只想迁移启用的笔迹时，使用「采字 → 导出字库」。 |

外部单线 JSON 可以按下例组织。每个字符对应若干笔画，每一笔至少有两个不同的坐标点。导入预览里可以调整字框单位和 Y 轴方向。

```json
{
  "unitsPerEm": 1000,
  "glyphs": {
    "+": [
      [[250, 500], [750, 500]],
      [[500, 250], [500, 750]]
    ]
  }
}
```

## 本地数据与可选设备

- 桌面版按 Windows 用户自动保存到 `%LOCALAPPDATA%\InkDeskBlank`。同一用户运行的多份桌面版共享这个目录。换电脑或清理应用数据前，请先导出备份。
- 字库保存的是单线坐标，不包含采字照片。备份包含文稿和个人笔迹，请妥善保管，分享问题报告时避免附带原始资料。
- 「A1 写字」可导出书写文件。局域网上传需要手动配对拓竹 A1、核对设备证书并通过连接检查。配对资料使用当前 Windows 用户的凭据加密，单独保存。只有主动选择使用 Bambu Studio 的访问码时，才会读取该设备对应的本机配置。
- 上传只把文件写入存储卡并回读核验。运行前请按实际笔架校准落笔和抬笔高度，核对行程、夹具间隙及上下段对位，再在设备端手动启动。

## 源码与验证

| 路径 | 内容 |
| --- | --- |
| [src/index.html](src/index.html) 和 [src/bundle.json](src/bundle.json) | 页面模板和资源加载顺序 |
| [src/editor](src/editor)、[src/layout](src/layout)、[src/lib](src/lib) | 编辑器、排版算法、轨迹提取和 ZIP 导出 |
| [src/pdf](src/pdf) | 离线 PDF 解析、预览和资源打包 |
| [src/a1](src/a1) 和 [native](native) | 分段轨迹校验、设备交互、Windows 宿主和 Word 文档转换 |
| [test/core.test.cjs](test/core.test.cjs) | 使用几何图形检查空白初始状态、字库合并、分页、SVG 分段和导出 |

`-SelfTest` 会先运行 Node.js 测试，再用隔离的 WebView2 资料目录检查启动、空白字库、未配对状态及 TXT 导入、编辑和清空。自检禁用设备通信和文件下载，不会调用 Word 或运行真实书写任务。

## 许可

InkDesk 原创源码采用 [MIT 许可证](LICENSE)。构建时使用 [PDF.js 5.6.205](https://github.com/mozilla/pdf.js/releases/tag/v5.6.205) 和 [Microsoft.Web.WebView2 1.0.4370.26](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4370.26)。PDF.js 的离线修改、字符映射、字体和相关组件许可见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。Windows 构建会将 WebView2 SDK 自带的 `LICENSE.txt` 和 `NOTICE.txt` 一并复制到 `dist`，项目自身的许可文件在该目录中命名为 `INKDESK-LICENSE.txt`。
