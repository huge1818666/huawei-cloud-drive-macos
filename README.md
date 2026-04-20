# 华为云盘

一个基于 SwiftUI + Node.js 的 macOS 菜单栏工具，用来把本地目录同步到华为云盘。

这不是华为官方产品，仅为个人/社区项目。

## 开源说明

本项目采用 [MIT License](./LICENSE) 开源。你可以在保留原始版权与许可声明的前提下自由使用、修改、分发和商用。

需要注意的是：

- 本项目按“现状”提供，不附带任何明示或默示担保
- 它依赖华为云盘开放接口的可用性，接口变化可能影响同步能力
- 这是社区项目，不代表华为官方立场，也不提供官方级服务承诺

## 功能

- 菜单栏常驻，支持手动同步和持续监听
- 本地为准的单向同步
- 自动创建远端目录结构
- 文件变更自动上传
- 本地删除会同步删除云端对应文件
- 日志面板、失败提示、错误重试
- 针对华为云接口对 `:` 文件名的兼容处理

## 系统要求

- macOS 14+
- 已安装 Node.js

## 下载使用

1. 在 GitHub Releases 下载最新的 `华为云盘.app` 压缩包
2. 解压后把 `华为云盘.app` 放到“应用程序”
3. 首次打开时如果 macOS 提示来源不明，请右键应用并选择“打开”
4. 在应用内完成华为账号授权
5. 默认同步本地 `~/Desktop` 到云端 `Desktop`

## 同步逻辑

- 当前是“本地为准”
- 本地新增/修改会上传到云端
- 本地删除会同步删除云端
- 重命名会优先尝试在云端执行重命名
- 隐藏文件和忽略名单里的文件不会参与同步

## 开发

```bash
swift test
node --test HuaweiDrive/Resources/scripts/test/*.test.js
./scripts/package_app.sh
```

打包脚本会生成并安装：

- `dist/华为云盘.app`
- `/Applications/华为云盘.app`

## 项目结构

- `HuaweiDrive/Sources`: SwiftUI 桌面应用
- `HuaweiDrive/Resources/scripts`: Node.js 同步引擎
- `scripts/package_app.sh`: 本地打包脚本

## 已知限制

- 当前发布包为 ad-hoc 签名，没有 notarization
- 同步引擎依赖华为云盘开放接口的可用性
- 默认行为是镜像同步，不适合作为“只备份不删除”的云端存档工具

## License

[MIT License](./LICENSE)
