# 设计文档：Git Status Watch（实时 Git 状态监控）

## 概述

本设计为 Git Web RPC 项目引入基于 SSE + chokidar 的实时 git 状态变更监控机制，替代前端现有的 `setInterval` 轮询方案。

核心思路：
1. 服务端通过 chokidar 监听 git 工作目录的文件系统变更
2. 变更事件经防抖/节流处理后，通过现有 `SseChannelManager` 推送 `status-change` 事件
3. 前端通过 `EventSource` 接收事件，触发相关 React hook 的数据刷新
4. git 写操作（add/commit/checkout 等）完成后也主动触发通知

设计决策：
- 复用现有 `SseChannelManager` 而非新建 SSE 基础设施，减少代码重复
- 文件监听防抖 300ms + SSE 推送节流 500ms，平衡实时性与性能
- SSE 连接失败 3 次后回退到轮询，保证功能可用性

## 架构

```mermaid
graph TB
    subgraph 服务端
        FW[FileWatcher<br/>chokidar 文件监听]
        SN[StatusNotifier<br/>SSE 推送控制]
        GR[GitRouter<br/>RPC 路由器]
        SCM[SseChannelManager<br/>SSE 通道管理]
        
        FW -->|防抖 300ms| SN
        GR -->|写操作完成| SN
        SN -->|节流 500ms| SCM
    end
    
    subgraph 客户端
        ES[StatusEventSource<br/>EventSource 客户端]
        HK[React Hooks<br/>useStatusMatrix / useGitLog / useBranch 等]
        
        SCM -->|SSE: status-change| ES
        ES -->|触发 refresh| HK
    end
    
    subgraph 文件系统
        WD[Git 工作目录]
        WD -->|文件变更事件| FW
    end
```

### 数据流

```mermaid
sequenceDiagram
    participant FS as 文件系统
    participant FW as FileWatcher
    participant SN as StatusNotifier
    participant SCM as SseChannelManager
    participant ES as StatusEventSource
    participant HK as React Hooks

    Note over FS,HK: 场景1: 文件系统变更
    FS->>FW: 文件新增/修改/删除
    FW->>FW: 防抖 300ms
    FW->>SN: notifyChange(dir)
    SN->>SN: 节流 500ms
    SN->>SCM: broadcast status-change
    SCM->>ES: SSE event
    ES->>HK: 调用 refresh()

    Note over FS,HK: 场景2: Git 写操作
    HK->>GR: git.add / commit / checkout
    GR->>GR: 执行 git 操作
    GR->>SN: notifyChange(dir)
    SN->>SCM: broadcast status-change
    SCM->>ES: SSE event
    ES->>HK: 调用 refresh()
```

## 组件与接口

### 1. FileWatcher（服务端 · 新增模块）

文件路径：`packages/server/fileWatcher.ts`

```typescript
export interface FileWatcherOptions {
  /** 防抖延迟，默认 300ms */
  debounceMs?: number
  /** 额外忽略的 glob 模式 */
  extraIgnored?: string[]
}

export class FileWatcher {
  constructor(options?: FileWatcherOptions)
  
  /** 注册目录监听，返回取消函数 */
  watch(dir: string, onChange: () => void): () => void
  
  /** 释放所有 watcher 资源 */
  dispose(): void
}
```

职责：
- 使用 chokidar 监听指定 git 工作目录
- 忽略 `.git`（index 文件除外）、`node_modules`、`dist`、`.next`、`.cache` 等目录
- 对文件变更事件进行 300ms 防抖
- chokidar 初始化失败时记录错误日志，不影响其他功能

### 2. StatusNotifier（服务端 · 新增模块）

文件路径：`packages/server/statusNotifier.ts`

```typescript
export interface StatusNotifierOptions {
  /** SSE 推送节流间隔，默认 500ms */
  throttleMs?: number
}

export class StatusNotifier {
  constructor(
    sseManager: SseChannelManager,
    options?: StatusNotifierOptions
  )
  
  /** 注册一个状态变更推送通道，返回取消函数 */
  registerChannel(channelId: string, writer: SseWriter): () => void
  
  /** 通知某个目录发生了状态变更 */
  notifyChange(dir: string): void
  
  /** 释放资源 */
  dispose(): void
}
```

职责：
- 管理专用的 `status-change` SSE 推送通道（复用 `SseChannelManager`）
- 对同一目录的推送进行 500ms 节流
- 合并写操作通知与文件监听通知（短时间内重叠时只推送一次）
- 推送失败时移除对应通道

### 3. GitRouter 扩展（服务端 · 修改现有模块）

文件路径：`packages/server/gitRouter.ts`（修改）

变更内容：
- `buildGitRouter` 接受可选的 `onWriteComplete?: (dir: string) => void` 回调
- 在 `add`、`commit`、`checkout`、`resetIndex`、`remove`、`merge`、`pull`、`clone` 操作成功后调用该回调
- 不修改现有 handler 签名，仅在执行成功后追加通知逻辑

```typescript
// 修改 buildGitRouter 签名
export function buildGitRouter(
  fsImpl: typeof fs = fs,
  options?: { onWriteComplete?: (dir: string) => void }
)
```

### 4. HTTP 适配层扩展（服务端 · 修改现有模块）

文件路径：`packages/server/httpAdapter.ts`（修改）

变更内容：
- 新增 SSE 端点 `GET /api/git/status-events` 用于状态变更推送
- 在 `createNodeHttpAdapter` 中初始化 `FileWatcher` 和 `StatusNotifier`
- 将 `StatusNotifier.notifyChange` 作为 `onWriteComplete` 传入 `buildGitRouter`

### 5. StatusEventSource（客户端 · 新增 hook）

文件路径：`web/src/git/useStatusWatch.ts`

```typescript
export interface StatusWatchOptions {
  /** SSE 端点 URL */
  endpoint?: string
  /** 最大重试次数，默认 3 */
  maxRetries?: number
  /** 回退轮询间隔，默认 3000ms */
  fallbackInterval?: number
}

/** 返回一个 refresh 信号版本号，每次收到 status-change 事件时递增 */
export function useStatusWatch(
  dir: string | null,
  options?: StatusWatchOptions
): { version: number; connected: boolean; mode: 'sse' | 'polling' }
```

### 6. hooks.tsx 修改（客户端 · 修改现有模块）

变更内容：
- `useAsync` hook 增加外部 `refreshSignal` 参数支持
- `useStatusMatrix`、`useGitStatus`、`useGitLog`、`useBranch` 接入 `useStatusWatch` 的 version 信号
- 当 `useStatusWatch` 处于 SSE 模式时，不再使用 `setInterval` 轮询

## 数据模型

### GitStatusChangeEvent（共享类型 · 新增）

文件路径：`packages/shared/types.ts`（修改）

```typescript
/** Git 状态变更 SSE 事件 */
export interface GitStatusChangeEvent {
  /** 事件类型 */
  type: 'status-change'
  /** 发生变更的 git 工作目录路径 */
  dir: string
  /** 事件时间戳 (Unix ms) */
  timestamp: number
  /** 变更来源 */
  source: 'file-watcher' | 'write-operation'
}
```

### GitSseMessage 类型扩展

```typescript
// 修改现有 GitSseMessage，添加 status-change 类型
export interface GitSseMessage {
  type: "progress" | "message" | "done" | "error" | "status-change"
  channelId: string
  payload: GitProgressEvent | string | GitStatusChangeEvent
}
```

### FileWatcher 内部状态

```typescript
// FileWatcher 内部维护的监听状态
interface WatcherEntry {
  /** chokidar FSWatcher 实例 */
  watcher: FSWatcher
  /** 防抖定时器 */
  debounceTimer: NodeJS.Timeout | null
  /** 变更回调 */
  onChange: () => void
}
```

### StatusNotifier 内部状态

```typescript
// StatusNotifier 内部维护的节流状态
interface ThrottleState {
  /** 上次推送时间 */
  lastPushTime: number
  /** 待推送定时器 */
  pendingTimer: NodeJS.Timeout | null
}
```


## 正确性属性（Correctness Properties）

*属性（Property）是指在系统所有合法执行路径中都应成立的特征或行为——本质上是对系统行为的形式化陈述。属性是连接人类可读规格说明与机器可验证正确性保证之间的桥梁。*

### Property 1: 文件路径过滤正确性

*For any* 文件路径，FileWatcher 应当触发 onChange 回调当且仅当该路径不在忽略列表中（`.git` 内部路径（index 除外）、`node_modules`、`dist`、`.next`、`.cache`）。即：对于任意生成的文件路径，`shouldNotify(path)` 的返回值应与路径是否匹配忽略规则一致。

**Validates: Requirements 1.2, 1.3**

### Property 2: 防抖合并

*For any* 在 300ms 窗口内发生的 N 次（N ≥ 1）连续文件变更事件序列，FileWatcher 应当恰好触发一次 onChange 回调。

**Validates: Requirements 1.4, 6.1**

### Property 3: 广播完整性

*For any* 已注册的 K 个 SSE 通道（K ≥ 1）和任意一次 `notifyChange(dir)` 调用，所有 K 个通道都应收到一条包含正确目录路径 `dir` 的 `status-change` 事件。

**Validates: Requirements 2.3, 2.4**

### Property 4: 故障通道隔离

*For any* 一组 SSE 通道，当其中一个通道的 writer 抛出异常时，其余通道仍应正常接收后续的 `status-change` 事件推送。

**Validates: Requirements 2.6**

### Property 5: 写操作触发通知

*For any* 写操作方法（add、commit、checkout、resetIndex、remove、merge、pull、clone），当操作成功完成时，应恰好触发一次 `notifyChange` 调用，且传入的 `dir` 参数与操作的目标目录一致。

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8**

### Property 6: 事件触发全量刷新

*For any* `status-change` 事件，所有已注册的数据 hook（useStatusMatrix、useGitStatus、useGitLog、useBranch）都应被触发刷新（即 refresh 版本号递增）。

**Validates: Requirements 4.2, 4.3, 4.4, 4.5**

### Property 7: 推送节流

*For any* 同一目录在 500ms 窗口内的多次 `notifyChange` 调用，StatusNotifier 应最多向 SSE 通道推送一次 `status-change` 事件。

**Validates: Requirements 6.2, 6.3**

### Property 8: 文件变更触发回调

*For any* 被监听目录中的非忽略文件，当该文件发生新增、修改或删除时，FileWatcher 应触发对应目录的 onChange 回调。

**Validates: Requirements 1.1**

## 错误处理

### 服务端错误处理

| 场景 | 处理策略 |
|------|---------|
| chokidar 初始化失败 | 记录 `console.error` 日志，FileWatcher 进入无监听模式，不抛出异常 |
| chokidar 运行时错误 | 监听 watcher 的 `error` 事件，记录日志，不影响其他目录的监听 |
| SSE writer 抛出异常 | 捕获异常，从通道列表中移除该通道，继续向其他通道推送 |
| 目录不存在 | `watch()` 返回空操作的取消函数，记录警告日志 |

### 客户端错误处理

| 场景 | 处理策略 |
|------|---------|
| EventSource 连接失败 | 自动重试，最多 3 次，指数退避（1s, 2s, 4s） |
| 3 次重试均失败 | 回退到 `setInterval` 轮询模式（间隔 3000ms） |
| SSE 事件解析失败 | 忽略该事件，记录 `console.warn` |
| 组件卸载 | 关闭 EventSource，清除所有定时器 |

## 测试策略

### 测试框架选择

- 单元测试：Jest（项目已配置）
- 属性测试：`fast-check`（JavaScript/TypeScript 生态最成熟的 PBT 库）
- 每个属性测试至少运行 100 次迭代

### 属性测试（Property-Based Tests）

每个正确性属性对应一个属性测试，使用 `fast-check` 实现：

| 属性 | 测试文件 | 生成器策略 |
|------|---------|-----------|
| Property 1: 文件路径过滤 | `__tests__/fileWatcher.property.test.ts` | 生成随机文件路径（包含忽略目录和正常目录的路径） |
| Property 2: 防抖合并 | `__tests__/fileWatcher.property.test.ts` | 生成随机长度的事件序列和随机时间间隔 |
| Property 3: 广播完整性 | `__tests__/statusNotifier.property.test.ts` | 生成随机数量的通道和随机目录路径 |
| Property 4: 故障通道隔离 | `__tests__/statusNotifier.property.test.ts` | 生成随机通道集合，随机选择一个注入故障 |
| Property 5: 写操作触发通知 | `__tests__/gitRouter.property.test.ts` | 从写操作方法列表中随机选择，生成随机目录路径 |
| Property 6: 事件触发全量刷新 | `__tests__/useStatusWatch.property.test.ts` | 生成随机 status-change 事件序列 |
| Property 7: 推送节流 | `__tests__/statusNotifier.property.test.ts` | 生成随机时间间隔的通知序列 |
| Property 8: 文件变更触发回调 | `__tests__/fileWatcher.property.test.ts` | 生成随机的非忽略文件路径和变更类型 |

标签格式：`Feature: git-status-watch, Property {N}: {property_text}`

### 单元测试

| 测试场景 | 测试文件 |
|---------|---------|
| FileWatcher: watch/unwatch 生命周期 | `__tests__/fileWatcher.test.ts` |
| FileWatcher: chokidar 初始化失败回退 | `__tests__/fileWatcher.test.ts` |
| StatusNotifier: 通道注册/注销 | `__tests__/statusNotifier.test.ts` |
| StatusNotifier: 客户端断开清理 | `__tests__/statusNotifier.test.ts` |
| GitRouter: 写操作后通知集成 | `__tests__/gitRouter.test.ts` |
| useStatusWatch: SSE 连接建立 | `__tests__/useStatusWatch.test.ts` |
| useStatusWatch: 3 次重试后回退轮询 | `__tests__/useStatusWatch.test.ts` |
| useStatusWatch: 组件卸载清理 | `__tests__/useStatusWatch.test.ts` |
| GitStatusChangeEvent 序列化/反序列化 | `__tests__/types.test.ts` |

### 测试配置要求

- 属性测试使用 `fast-check` 库，每个测试配置 `numRuns: 100`
- 每个属性测试必须包含注释引用设计文档中的属性编号
- 标签格式：`Feature: git-status-watch, Property {number}: {property_text}`
- 每个正确性属性由单个属性测试实现
- 单元测试聚焦于具体示例、边界情况和错误条件
- 属性测试聚焦于通过随机化输入验证通用属性
