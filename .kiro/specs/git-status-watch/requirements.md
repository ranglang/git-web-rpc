# 需求文档

## 简介

本功能为 Git Web RPC 项目实现 git status 变更的实时监控机制。当前前端通过 `setInterval` 轮询方式刷新 git 状态，存在延迟高、资源浪费等问题。本功能采用 SSE（Server-Sent Events）+ chokidar 文件系统监听方案，实现服务端主动推送 git 状态变更通知，前端实时响应更新。

## 术语表

- **FileWatcher**: 基于 chokidar 的服务端文件系统监听模块，负责监听 git 工作目录中的文件变更事件
- **StatusNotifier**: 服务端 SSE 推送模块，负责将 git 状态变更通知发送给已连接的客户端
- **StatusEventSource**: 前端 EventSource 客户端模块，负责接收服务端推送的 git 状态变更事件
- **GitRouter**: 现有的 RPC 路由器，处理所有 git 操作请求
- **SseChannelManager**: 现有的 SSE 通道管理器，管理 SSE 连接的注册、发送和清理
- **StatusMatrix**: isomorphic-git 的状态矩阵，表示工作目录中所有文件的 HEAD/工作区/暂存区状态

## 需求

### 需求 1: 文件系统变更监听

**用户故事:** 作为服务端系统，我希望监听 git 工作目录的文件变更，以便在文件发生变化时触发状态更新通知。

#### 验收标准

1. WHEN 一个 git 工作目录被注册监听时, THE FileWatcher SHALL 使用 chokidar 监听该目录下的文件新增、修改和删除事件
2. THE FileWatcher SHALL 忽略 `.git` 目录内部的变更（index 文件除外）
3. THE FileWatcher SHALL 忽略 `node_modules`、`dist`、`.next`、`.cache` 等常见构建产物目录的变更
4. WHEN 文件变更事件触发时, THE FileWatcher SHALL 对变更通知进行防抖处理，在 300ms 内的连续变更合并为一次通知
5. WHEN 一个 git 工作目录被取消监听时, THE FileWatcher SHALL 释放该目录对应的 chokidar watcher 资源
6. IF chokidar 初始化失败, THEN THE FileWatcher SHALL 记录错误日志并回退到无监听模式，不影响其他功能正常运行

### 需求 2: SSE 状态变更推送通道

**用户故事:** 作为前端客户端，我希望通过 SSE 长连接接收 git 状态变更通知，以便实时更新 UI 而无需轮询。

#### 验收标准

1. WHEN 客户端发起 SSE 连接请求时, THE StatusNotifier SHALL 注册一个专用的状态变更推送通道
2. THE StatusNotifier SHALL 通过现有的 SseChannelManager 管理状态变更推送通道的生命周期
3. WHEN 文件系统变更被检测到时, THE StatusNotifier SHALL 向所有已连接的客户端推送 `status-change` 类型的 SSE 事件
4. THE StatusNotifier SHALL 在 SSE 事件中包含变更的目录路径信息，以便客户端判断是否需要刷新
5. WHEN 客户端断开 SSE 连接时, THE StatusNotifier SHALL 清理对应的推送通道资源
6. IF SSE 推送失败, THEN THE StatusNotifier SHALL 移除失败的通道，不影响其他通道的正常推送

### 需求 3: 写操作后主动通知

**用户故事:** 作为前端客户端，我希望在 git 写操作（如 add、commit、checkout 等）完成后立即收到状态变更通知，以便 UI 能即时反映操作结果。

#### 验收标准

1. WHEN `add` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知
2. WHEN `commit` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知
3. WHEN `checkout` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知
4. WHEN `resetIndex` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知
5. WHEN `remove` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知
6. WHEN `merge` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知
7. WHEN `pull` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知
8. WHEN `clone` 操作成功完成时, THE GitRouter SHALL 触发一次状态变更通知

### 需求 4: 前端 SSE 事件监听与状态刷新

**用户故事:** 作为前端开发者，我希望有一个 React hook 能自动监听 SSE 状态变更事件并触发相关 hook 的数据刷新，以便替代现有的轮询机制。

#### 验收标准

1. THE StatusEventSource SHALL 通过 EventSource API 建立与服务端的 SSE 长连接
2. WHEN 收到 `status-change` 事件时, THE StatusEventSource SHALL 触发 `useStatusMatrix` hook 的数据刷新
3. WHEN 收到 `status-change` 事件时, THE StatusEventSource SHALL 触发 `useGitStatus` hook 的数据刷新
4. WHEN 收到 `status-change` 事件时, THE StatusEventSource SHALL 触发 `useGitLog` hook 的数据刷新
5. WHEN 收到 `status-change` 事件时, THE StatusEventSource SHALL 触发 `useBranch` hook 的数据刷新
6. WHEN SSE 连接断开时, THE StatusEventSource SHALL 自动尝试重新连接
7. IF SSE 连接在 3 次重试后仍然失败, THEN THE StatusEventSource SHALL 回退到轮询模式以保证功能可用
8. WHEN React 组件卸载时, THE StatusEventSource SHALL 关闭 EventSource 连接并清理资源

### 需求 5: SSE 事件类型定义

**用户故事:** 作为开发者，我希望 git 状态变更的 SSE 事件有明确的类型定义，以便客户端和服务端保持类型安全的通信。

#### 验收标准

1. THE 共享类型模块 SHALL 定义 `GitStatusChangeEvent` 接口，包含事件类型、变更目录路径和时间戳字段
2. THE 共享类型模块 SHALL 将 `status-change` 添加到 `GitSseMessage` 的 `type` 联合类型中
3. THE 共享类型模块 SHALL 确保服务端推送和客户端解析使用相同的类型定义

### 需求 6: 防抖与性能保护

**用户故事:** 作为系统运维人员，我希望文件监听和 SSE 推送有合理的防抖和限流机制，以避免在大量文件快速变更时（如 git checkout 切换分支）造成性能问题。

#### 验收标准

1. THE FileWatcher SHALL 将 300ms 内的连续文件变更事件合并为一次通知
2. THE StatusNotifier SHALL 对 SSE 推送进行节流处理，同一目录在 500ms 内最多推送一次状态变更通知
3. WHEN 写操作触发的通知与文件监听触发的通知在短时间内重叠时, THE StatusNotifier SHALL 合并为一次推送，避免重复刷新
