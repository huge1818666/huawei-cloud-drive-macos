# 华为云盘

当前版本：`1.2.8`

一个基于 SwiftUI + Node.js 的 macOS 菜单栏工具，用来把本地目录同步到华为云盘。

这不是华为官方产品，仅为个人/社区项目。

底层华为云盘同步逻辑参考/改造自开源项目：

- Gitee: https://gitee.com/sunshinewithmoonlight/huaweicloud
- GitHub 上游同源项目: https://github.com/ccdarkness/huaweicloud

## 开源说明

本项目采用 [MIT License](./LICENSE) 开源。你可以在保留原始版权与许可声明的前提下自由使用、修改、分发和商用。

需要注意的是：

- 本项目按“现状”提供，不附带任何明示或默示担保
- 它依赖华为云盘开放接口的可用性，接口变化可能影响同步能力
- 这是社区项目，不代表华为官方立场，也不提供官方级服务承诺

## 功能

- 菜单栏常驻，支持手动同步和持续监听
- 支持登录时自动打开应用
- 本地为准的单向同步
- 支持配置多个本地目录分别上传到不同云盘目录
- 自动创建远端目录结构
- 文件变更自动上传
- 应用内完成华为账号授权，不需要打开终端
- 默认安全模式下，本地删除不会删除云端文件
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
5. 默认同步本地 `~/Desktop` 到云端 `Desktop`，可在设置里添加更多同步目录

## 同步逻辑

- 当前是“本地为准”
- 本地新增/修改会上传到云端
- 每个同步目录可设置自己的云盘目标目录
- 默认开启“安全模式”：本地删除不会删除云端文件
- 关闭安全模式后，本地删除会同步删除云端
- 重命名会优先尝试在云端执行重命名
- 隐藏文件和忽略名单里的文件不会参与同步

## 开发

```bash
./scripts/bump_version.sh 1.2.1
swift test
node --test HuaweiDrive/Resources/scripts/test/*.test.js
./scripts/package_app.sh
```

OAuth `clientSecret` 不提交到源码。运行授权前请二选一配置：

- 设置环境变量 `HUAWEI_DRIVE_CLIENT_SECRET`
- 在应用运行目录创建 `credentials.json`，例如 `~/Library/Application Support/HuaweiDrive/credentials.json`

```json
{
  "clientSecret": "your-client-secret"
}
```

同步引擎的本地状态存储使用纯 JS JSON 文件，不需要 `node-gyp`、Xcode Command Line Tools 或 native SQLite 编译。

命令行也支持维护多个同步目录：

```bash
node hw-drive.js config --add-root ~/Documents Documents
node hw-drive.js config --remove-root 2
```

打包脚本会生成并安装：

- `dist/华为云盘.app`
- `/Applications/华为云盘.app`

## 项目结构

- `HuaweiDrive/Sources`: SwiftUI 桌面应用
- `HuaweiDrive/Resources/scripts`: Node.js 同步引擎
- `VERSION`: 仓库版本号
- `CHANGELOG.md`: 版本变更记录
- `docs/RELEASE.md`: 发布、打 tag、GitHub 发布和回退说明
- `scripts/package_app.sh`: 本地打包脚本
- `scripts/bump_version.sh`: 统一更新版本号

## 版本管理

- 仓库采用语义化版本：`MAJOR.MINOR.PATCH`
- 每次正式发布前都要同步更新：
  - `VERSION`
  - `Info.plist`
  - `HuaweiDrive/Resources/scripts/package.json`
  - `HuaweiDrive/Resources/scripts/package-lock.json`
  - `CHANGELOG.md`
- 每个正式版本都建议创建 Git tag，例如 `v1.2.0`

## Git 仓库约定

- 不提交 `.build`、`dist`、`.cache`、本地数据库和 token
- 构建产物只在本地存在，不参与版本回退
- 回退以 Git commit / tag 为准，应用包通过重新打包生成

## 已知限制

- 当前发布包为 ad-hoc 签名，没有 notarization
- 同步引擎依赖华为云盘开放接口的可用性
- 关闭安全模式后是镜像同步，不适合作为“只备份不删除”的云端存档工具

## License

MIT
