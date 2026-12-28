# Mistreed

基于 Coda（Wow-CaiCai，源自 Kumone）的桌面移植版，支持 macOS 和 Windows。

Mistreed 本身不带曲库，需要安装 `.codaplugin` 插件才能使用。插件在隔离的沙箱进程中运行。

## 运行

```sh
npm install
npm run dev      # 开发模式
npm start        # 构建并启动
npm test         # 单元测试
npm run smoke    # 用示例插件和本地测试插件走一遍主要流程
```

## 打包

```sh
npm run dist:mac
npm run dist:win
```

产物在 `release/`。

## 插件开发

插件接口见 `PluginSDK/coda.d.ts`。设置环境变量 `CODA_PLUGIN_DEV_DIR` 指向插件目录，启动时会直接加载该目录。

## 许可

AGPL-3.0-or-later，部分代码为 GPL-3.0-only。详见 `LICENSE`、`COPYING` 和 `ThirdPartyNotices/`。
