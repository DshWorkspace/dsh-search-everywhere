# 全局搜索插件接入

用 Cordis 的 `ctx.inject(['searchEverywhere'], scope => …)` 作为可选依赖。在该作用域中用 `scope.effect(() => scope.searchEverywhere.register(provider))` 注册。返回值为注销函数。插件缺席时无需导入包或判断加载顺序。

- `id` 在插件间唯一。可分别提供 `actions` 和 `models`，同步返回候选数组或返回 Promise。它们收到当前 `sessionId`、当前或指定的 `workspaceId`、分类 `category` 和取消信号 `signal`。项目子菜单只读项目操作。只在对应分类或输入查询后加载，关键词匹配由面板完成。可选 `subscribe(refresh)` 返回解除订阅函数，用于来源变化时刷新。
- 候选有稳定的 `id`、`label` 和 `run`，可附加 `detail`、`terms` 和 `available`。执行前检查最新权限和操作目标。需要工作区的操作指定 `workspace: true`，`run(workspaceId)` 收到目标 ID。没有明确目标时由用户在面板里选项目。模型操作可自行提交，或返回 `{ sessionId, provider, model }`，由搜索在打开的目标会话的输入栏选择模型。省略 provider 时按目标目录唯一匹配，只有 sessionId 时打开模型分类。
- 聚合页面的目录提供者可声明 `directory`，通过 `sessionSource(id)` 提供会话来源名称。项目按名称和路径检索，不读取 `workspaceSources(id)`。全局搜索使用已有完整会话与项目列表，包含归档及侧栏隐藏的来源。当前来源模型沿用输入栏，贡献者只补充其他来源。页面只能有一个目录提供者。
- 操作、模型和目录提供者不读取输入正文、凭据或未授权目录。注销后不保留旧操作。关闭、切换分类时停止订阅，忽略未完成的查询。

## 右键菜单

已有 DSH 菜单的插件在同一注册 API 上提供可选的 `menus`。按目标类型（`workspace`、`session`）和 DSH 解析后的顶层菜单 ID 声明可搜索的单项或整棵分支。值为接收当前菜单项的函数，返回可选的 `currentLabel`（直接搜索当前对象的文案）和 `terms`（别名）。选中对象后的菜单保留原文。提供者只声明检索信息，不再提供执行回调。

```js
scope.effect(() => scope.searchEverywhere.register({
  id: 'formats',
  menus: { workspace: {
    'formats/export': () => ({ currentLabel: '导出当前项目', terms: ['export'] }),
  } },
}))
```

- 搜索只解析当前或选中的真实目标。保留原生操作与已有会话扩展入口。未声明的项目操作不自动开放，禁用、危险或没有可用子项的分支不列出。
- 回车、→ 或点击进入分支，可逐层搜索。返回时恢复上层查询、选中和滚动位置。按目标和菜单 ID 路径从最新快照读取子项，分支失效时不改投其他操作。叶项交给原生 `select`，关闭或换目标时释放订阅。
- 将同一份目录投影为多棵展示树时，各次调用原生列表都在 `sidebarSource` 属性中保留筛选、排序后且投影前的列表参数。搜索据此读取真实工作区和会话，收起侧栏仍保留筛选。聚合目录继续用现有完整清单。

## 工作区定位

侧栏布局插件可在同一次注册中提供同步的 `prepareWorkspaceReveal(workspaceId)`。只在用户调用「在侧栏定位工作区」时执行。由布局插件展开可见分区和逻辑分组，搜索插件在目录提交后按真实工作区 ID 滚动并高亮原行。

| 返回值 | 当前布局 |
| --- | --- |
| `undefined` | 原生视图。搜索插件按需切出平铺并展开路径 |
| `'workspace'` | 分区内的原生工作区树。搜索插件展开路径，保留原布局的平铺偏好 |
| `'grouped'` | 布局插件已展开原行和逻辑分组，跳过原生树展开 |
| `'hidden'` | 工作区分区已隐藏。保留显隐设置并提示用户 |

## 会话消息查询

外部会话来源可同时提供 `ownsSession(id)` 和 `userInputs({ query, sessions, signal, replies })`。前者只认领属于自己的展示 ID。后者收到去掉首尾空白的查询和当前范围内本来源的 `{ id, archived }` 列表，返回异步可迭代对象，逐批交付 `{ sessionId, snippet }` 数组。返回的 sessionId 必须是原展示 ID。当 `replies === true` 时也可交付 `{ sessionId, reply }`，其中 `reply` 取 `final`（最终回复）或 `commentary`（中途回复），不带正文。旧调用方省略此选项时只返回用户命中。每个会话按用户输入、最终回复、中途回复选取最高优先级，同级保留首次命中。未被认领的 ID 交给 DSH 原生查询，Host 再按目录与权限过滤。

搜索也用 `ownsSession(id)` 区分归档会话的来源。已认领的会话按展示 ID 交给页面的会话导航打开，未认领的归档会话沿用 DSH 的取消归档提示。

只读查询应核实消息角色、当前访问权限和完整查询的连续命中。只返回已发送的用户文本片段，禁止返回角色不明的混合摘要、凭据或工具结果。收到取消信号时停止后续读取。来源失败时保留已到达的结果，并由面板提示未能查完。详见[消息索引](user-input-index.md)。
