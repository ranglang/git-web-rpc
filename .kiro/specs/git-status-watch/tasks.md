# 实现计划：Git Status Watch（实时 Git 状态监控）

## 概述

基于 SSE + chokidar 实现 git 状态变更的实时监控，替代前端轮询机制。按照「共享类型 → 服务端核心模块 → 路由集成 → HTTP 适配 → 客户端 hook → 联调」的顺序递增实现，每一步都在前一步基础上构建。

## Tasks

- [x] 1. 定义共享类型与 SSE 事件结构
  - [x] 1.1 在 `packages/shared/types.ts` 中新增 `GitStatusChangeEvent` 接口（含 `type`、`dir`、`timestamp`、`source` 字段）
    - 将 `status-change` 添加到 `GitSseMessage` 的 `type` 联合类型中
    - 扩展 `GitSseMessage.payload` 以支持 `GitStatusChangeEvent`
    - _Requirements: 5.1, 5.2, 5.3_

- [x] 2. 实现 FileWatcher 模块
  - [x] 2.1 创建 `packages/server/fileWatcher.ts`，实现 `FileWatcher` 类
    - 使用 chokidar 监听指定目录的文件新增、修改、删除事件
    - 实现 `watch(dir, onChange)` 方法，返回取消监听函数
    - 实现 `dispose()` 方法释放所有 watcher 资源
    - 忽略 `.git`（index 文件除外）、`node_modules`、`dist`、`.next`、`.cache` 目录
    - 对文件变更事件进行 300ms 防抖处理
    - chokidar 初始化失败时记录错误日志，进入无监听模式
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 6.1_

  - [x] 2.2 编写属性测试：文件路径过滤正确性
    - **Property 1: 文件路径过滤正确性**
    - **Validates: Requirements 1.2, 1.3**
    - 测试文件：`__tests__/fileWatcher.property.test.ts`
    - 使用 fast-check 生成随机文件路径，验证 shouldNotify 逻辑与忽略规则一致

  - [x] 2.3 编写属性测试：防抖合并
    - **Property 2: 防抖合并**
    - **Validates: Requirements 1.4, 6.1**
    - 测试文件：`__tests__/fileWatcher.property.test.ts`
    - 使用 fast-check 生成随机事件序列，验证 300ms 窗口内 N 次变更只触发一次回调

  - [x] 2.4 编写属性测试：文件变更触发回调
    - **Property 8: 文件变更触发回调**
    - **Validates: Requirements 1.1**
    - 测试文件：`__tests__/fileWatcher.property.test.ts`
    - 使用 fast-check 生成随机非忽略文件路径和变更类型，验证 onChange 被触发

  - [x] 2.5 编写 FileWatcher 单元测试
    - 测试文件：`__tests__/fileWatcher.test.ts`
    - 测试 watch/unwatch 生命周期
    - 测试 chokidar 初始化失败时的回退行为
    - 测试 dispose 释放资源
    - _Requirements: 1.5, 1.6_

- [x] 3. 实现 StatusNotifier 模块
  - [x] 3.1 创建 `packages/server/statusNotifier.ts`，实现 `StatusNotifier` 类
    - 构造函数接收 `SseChannelManager` 实例
    - 实现 `registerChannel(channelId, writer)` 方法，返回取消函数
    - 实现 `notifyChange(dir)` 方法，向所有通道广播 `status-change` 事件
    - 对同一目录的推送进行 500ms 节流
    - 合并写操作通知与文件监听通知（短时间内重叠时只推送一次）
    - 推送失败时移除对应通道，不影响其他通道
    - 实现 `dispose()` 方法释放资源
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 6.2, 6.3_

  - [x] 3.2 编写属性测试：广播完整性
    - **Property 3: 广播完整性**
    - **Validates: Requirements 2.3, 2.4**
    - 测试文件：`__tests__/statusNotifier.property.test.ts`
    - 使用 fast-check 生成随机数量的通道和目录路径，验证所有通道都收到正确事件

  - [x] 3.3 编写属性测试：故障通道隔离
    - **Property 4: 故障通道隔离**
    - **Validates: Requirements 2.6**
    - 测试文件：`__tests__/statusNotifier.property.test.ts`
    - 使用 fast-check 生成随机通道集合，注入一个故障通道，验证其余通道正常接收

  - [x] 3.4 编写属性测试：推送节流
    - **Property 7: 推送节流**
    - **Validates: Requirements 6.2, 6.3**
    - 测试文件：`__tests__/statusNotifier.property.test.ts`
    - 使用 fast-check 生成随机时间间隔的通知序列，验证 500ms 窗口内最多推送一次

  - [x] 3.5 编写 StatusNotifier 单元测试
    - 测试文件：`__tests__/statusNotifier.test.ts`
    - 测试通道注册/注销
    - 测试客户端断开后的清理
    - _Requirements: 2.5_

- [x] 4. Checkpoint - 确保服务端核心模块测试通过
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. 扩展 GitRouter 支持写操作通知
  - [x] 5.1 修改 `packages/server/gitRouter.ts`，`buildGitRouter` 接受可选 `onWriteComplete` 回调
    - 在 `add`、`commit`、`checkout`、`resetIndex`、`remove`、`merge`、`pull`、`clone` 操作成功后调用回调
    - 回调参数为操作的目标目录 `dir`
    - 不修改现有 handler 签名，仅在执行成功后追加通知逻辑
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_

  - [x] 5.2 编写属性测试：写操作触发通知
    - **Property 5: 写操作触发通知**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8**
    - 测试文件：`__tests__/gitRouter.property.test.ts`
    - 使用 fast-check 从写操作方法列表中随机选择，验证成功后恰好触发一次 notifyChange

- [x] 6. 扩展 HTTP 适配层
  - [x] 6.1 修改 `packages/server/httpAdapter.ts`，集成 FileWatcher 和 StatusNotifier
    - 在 `createNodeHttpAdapter` 中初始化 `FileWatcher` 和 `StatusNotifier`
    - 新增 SSE 端点 `GET /api/git/status-events` 用于状态变更推送
    - 将 `StatusNotifier.notifyChange` 作为 `onWriteComplete` 传入 `buildGitRouter`
    - 连接 FileWatcher 的 onChange 到 StatusNotifier.notifyChange
    - _Requirements: 2.1, 2.2, 1.1_

- [x] 7. Checkpoint - 确保服务端集成测试通过
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. 实现客户端 useStatusWatch hook
  - [x] 8.1 创建 `web/src/git/useStatusWatch.ts`，实现 `useStatusWatch` hook
    - 通过 EventSource API 建立 SSE 长连接到 `/api/git/status-events`
    - 监听 `status-change` 事件，每次收到事件时递增 version
    - 连接断开时自动重试，最多 3 次，指数退避（1s, 2s, 4s）
    - 3 次重试失败后回退到轮询模式（间隔 3000ms）
    - 组件卸载时关闭 EventSource 并清理资源
    - 返回 `{ version, connected, mode }` 状态
    - _Requirements: 4.1, 4.6, 4.7, 4.8_

  - [x] 8.2 编写属性测试：事件触发全量刷新
    - **Property 6: 事件触发全量刷新**
    - **Validates: Requirements 4.2, 4.3, 4.4, 4.5**
    - 测试文件：`__tests__/useStatusWatch.property.test.ts`
    - 使用 fast-check 生成随机 status-change 事件序列，验证所有 hook 都被触发刷新

  - [x] 8.3 编写 useStatusWatch 单元测试
    - 测试文件：`__tests__/useStatusWatch.test.ts`
    - 测试 SSE 连接建立
    - 测试 3 次重试后回退轮询
    - 测试组件卸载清理
    - _Requirements: 4.6, 4.7, 4.8_

- [x] 9. 集成 useStatusWatch 到现有 hooks
  - [x] 9.1 修改 `web/src/git/hooks.tsx`，接入 useStatusWatch
    - `useAsync` hook 增加外部 `refreshSignal` 参数支持
    - `useStatusMatrix`、`useGitStatus`、`useGitLog`、`useBranch` 接入 `useStatusWatch` 的 version 信号
    - 当 `useStatusWatch` 处于 SSE 模式时，禁用 `setInterval` 轮询
    - _Requirements: 4.2, 4.3, 4.4, 4.5_

- [ ] 10. Final checkpoint - 确保所有测试通过
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- 标记 `*` 的子任务为可选，可跳过以加速 MVP 交付
- 每个任务引用了具体的需求编号，确保可追溯性
- 属性测试使用 `fast-check` 库，每个测试配置 `numRuns: 100`
- 属性测试标签格式：`Feature: git-status-watch, Property {N}: {property_text}`
- Checkpoint 任务用于阶段性验证，确保增量正确性
