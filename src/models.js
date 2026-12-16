/** 使用当前输入栏已适配的模型目录。使用独立配置选项的来源复用 /model 的目录。 */
export function activeModels(ctx, id) {
  if (!id || !ctx.sessions.binding(id)) return
  // 输入栏还会因为失联、访问权限和会话只读而锁定，目录本身不包含这些状态。
  const trigger = document.querySelector('[data-slot="main"] [data-slot="conversation.input.model"] button[aria-haspopup="menu"]')
  if (trigger?.disabled) return
  const picker = ctx.slots.entries('conversation.input.model')[0]?.inject?.(id)
  if (picker?.available === false) return
  if (picker?.directory) return picker
  const directory = ctx.get('modelDirectories')?.directoryFor(id)
  if (directory) return {
    directory: directory.store, load: () => directory.load(), select: value => directory.select(value),
  }
}

/** 保留供应商标识，绝不通过模型名反查或写入其他会话。思考强度由输入栏按原规则继承。 */
export function modelRows(state, select, source) {
  if (state.status === 'selecting') return []
  return state.groups.flatMap(group => group.models.map(model => {
    const value = { provider: group.id, model: model.id }
    const selected = state.current?.provider === group.id && state.current.model === model.id
    return {
      kind: 'model', id: JSON.stringify(value), label: model.name || model.id,
      detail: [source, group.name].filter(Boolean).join(' · '), terms: [model.id, group.id], selected,
      async run() {
        if (selected) return
        const result = await select(value)
        if (result?.ok === false) throw new Error(result.error.message)
      },
    }
  }))
}

/** 跨来源导航已替换原面板。只允许这次操作实际打开且仍处于前台的目标提交模型。 */
export async function applyTargetModel(ctx, target, page, t) {
  const { sessionId, model, provider } = target
  const current = () => sessionId && ctx.uiWorkspace.selection.getSnapshot().sessionId === sessionId
  if (!current()) return
  if (!model) return page.showModels()
  const picker = activeModels(ctx, sessionId)
  if (!picker) throw new Error(t('unavailable'))
  await picker.load()
  if (!current()) return
  const { groups } = picker.directory.getSnapshot()
  const choices = groups.filter(group => (!provider || group.id === provider) && group.models.some(item => item.id === model))
  if (choices.length !== 1) throw new Error(t('unavailable'))
  const result = await picker.select({ provider: choices[0].id, model })
  if (result?.ok === false) throw new Error(result.error.message)
}
