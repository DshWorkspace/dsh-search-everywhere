# <img src="assets/search-everywhere-icon.svg" width="30" height="30" alt=""> DSH Search Everywhere

在 DeepSeek Harness Web 里双击 **Shift**，直接搜索项目、会话、操作、设置和模型。首页先显示最近项和常用操作，输入关键词即可搜索全部条目。支持中文、拼音首字母和英文。按 ↑ ↓ 选中，回车执行，→ 查看项目或会话的更多操作。长列表支持连续滚动，按 PageUp 或 PageDown 从当前位置翻一屏。

直接搜 `rename`、置顶、归档或复制 ID，可操作当前会话或项目。要操作其他目标，选中后按 → 再搜操作名。项目置顶需要 `dsh-ws-manager`，归档只影响单个会话。

也可以直接粘贴 Session ID 或输入其中连续的一段查找会话，结果不额外显示 ID。

忘了标题时，可以搜自己说过的话，也可以搜助手的回复。用户输入命中会展示原话片段，助手最终回复和中途回复命中会以紧凑的单行会话显示。原生 DSH 使用后台索引，Codex 与 ACP 需要搭配新版 `dsh-for-codex`。用户与助手消息文本会明文缓存在当前 Profile，详见[缓存与清理](manual/安装指南.md#会话消息缓存)。

点击工作区标题栏的准星，或输入「定位当前会话」或 `Select In` 搜索该操作，即可在侧栏展开并滚到当前会话。可在 DSH 设置中为它绑定快捷键。

搜索「外观」「性能与用量」可直接调整，按 → 也能到原设置页查看。安装 Codex 插件后还能搜索默认模型、默认思考强度、后台预读和标题设置。

支持独立安装，也能与 `dsh-for-codex` 和 `dsh-ws-manager` 共用。已在 DSH Web `0.3.0-rc.2` 的 Chromium 和 Firefox 环境验证。

[安装与使用](manual/安装指南.md)

在新版 Codex 插件的聚合页，可搜索全部来源的项目与会话、按来源新建和跨来源选择模型。其他 Web 插件可通过[注册 API](docs/providers.md)提供操作和模型。
