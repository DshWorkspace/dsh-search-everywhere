# 全局搜索插件接入

用 Cordis 的 `ctx.inject(['searchEverywhere'], scope => …)` 作为可选依赖。在该作用域中用 `scope.effect(() => scope.searchEverywhere.register(provider))` 注册。返回值为注销函数。插件缺席时无需导入包或判断加载顺序。

- `id` 在插件间唯一。可分别提供 `actions` 和 `models`，同步返回候选数组或返回 Promise。它们收到当前 `sessionId`、当前或指定的 `workspaceId`、分类 `category` 和取消信号 `signal`。项目子菜单只读项目操作。只在对应分类或输入查询后加载，关键词匹配由面板完成。可选 `subscribe(refresh)` 返回解除订阅函数，用于来源变化时刷新。
- 候选有稳定的 `id`、`label` 和 `run`，可附加 `detail`、`terms` 和 `available`。执行前检查最新权限和操作目标。需要工作区的操作指定 `workspace: true`，`run(workspaceId)` 收到目标 ID。没有明确目标时由用户在面板里选项目。模型操作可自行提交，或返回 `{ sessionId, provider, model }`，由搜索在打开的目标会话的输入栏选择模型。省略 provider 时按目标目录唯一匹配，只有 sessionId 时打开模型分类。
- 聚合页面的目录提供者可声明 `directory`，通过 `sessionSource(id)` 和 `workspaceSources(id)` 提供来源名称。此时全局搜索使用已有完整会话与项目列表，包含归档及侧栏隐藏的来源。当前来源模型沿用输入栏，贡献者只补充其他来源。页面只能有一个目录提供者。
- 不读取输入正文、凭据或未授权目录。注销后不保留旧操作。关闭、切换分类时停止订阅，忽略未完成的查询。
