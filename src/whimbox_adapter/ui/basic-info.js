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
      const draftPanel = {
        ...panel,
        // 保留声明式分组由宿主底部的保存按钮统一提交的行为。
        saveConfig: changes => panel.saveConfig(changes, 'draft'),
        groups: computed(() =>
          panel.groups.value.map(group => {
            if (group.name !== 'Info') return group
            return {
              ...group,
              // 宿主在通知前独立渲染脚本钩子，旧版声明式表单无需重复展示。
              hints: group.hints.filter(hint => {
                if (hint.field === 'IfQuickConfig' && panel.values.value.Info?.Base !== 'native') {
                  return false
                }
                return supportsBasicInfo ? sourceFields.has(hint.field) : !scriptHooks.has(hint.field)
              }),
            }
          })
        ),
      }
      const renderGroups = groups => h(blocks.DeclarativeGroup, { panel: draftPanel, groups })
      if (!supportsBasicInfo) return () => renderGroups(['Info', 'OneDragon'])
      const extraFields = computed(() => [
        { field: 'Tag', type: 'tag', hint: panel.t('Info.Tag.tip'), grid: { md: 8 } },
      ])

      return () =>
        h('div', { class: 'whimbox-basic-info' }, [
          h(
            blocks.BasicInfoBlock,
            { panel, extraFields: extraFields.value },
            {
              default: () =>
                h('div', { class: 'whimbox-basic-info-source' }, [renderGroups(['Info'])]),
            }
          ),
          renderGroups(['OneDragon']),
        ])
    },
  })
})()
