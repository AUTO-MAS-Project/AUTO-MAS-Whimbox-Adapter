var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const { vue, blocks } = globalThis.__AUTO_MAS_HOST__
  const blockProps = blocks?.BasicInfoBlock?.props
  // 账号标题和只读标签一同加入宿主的基本信息块。
  const supportsBasicInfo = Array.isArray(blockProps)
    ? blockProps.includes('heading')
    : Object.hasOwn(blockProps ?? {}, 'heading')
  if (!blocks?.DeclarativeGroup) return null

  const { computed, defineComponent, h } = vue
  const sourceFields = new Set(['Base', 'IfQuickConfig'])
  const scriptHooks = new Set([
    'IfScriptBeforeTask',
    'ScriptBeforeTask',
    'IfScriptAfterTask',
    'ScriptAfterTask',
  ])

  return defineComponent({
    name: 'WhimboxBasicInfoPanel',
    props: { panel: { type: Object, required: true } },
    setup({ panel }) {
      const infoPanel = {
        ...panel,
        groups: computed(() =>
          panel.groups.value
            .filter(group => group.name === 'Info')
            .map(group => ({
              ...group,
              // 宿主在通知前独立渲染脚本钩子，旧版声明式表单无需重复展示。
              hints: group.hints.filter(hint =>
                supportsBasicInfo ? sourceFields.has(hint.field) : !scriptHooks.has(hint.field)
              ),
            }))
        ),
      }
      const renderInfo = () => h(blocks.DeclarativeGroup, { panel: infoPanel, groups: ['Info'] })
      if (!supportsBasicInfo) return renderInfo
      const extraFields = computed(() => [
        { field: 'Tag', type: 'tag', hint: panel.t('Info.Tag.tip'), grid: { md: 8 } },
      ])

      return () =>
        h(
          blocks.BasicInfoBlock,
          { panel, extraFields: extraFields.value },
          {
            default: () => h('div', { class: 'whimbox-basic-info-source' }, [renderInfo()]),
          }
        )
    },
  })
})()
